import { createEmptyState } from "./initial-state.js";
import { clone, initials, safeColor, uid } from "./utils.js";

export const SCHEMA_VERSION = 4;

const PRIORITIES = ["low", "medium", "high", "urgent"];
const COLUMN_COLORS = [
  "#6d5efc",
  "#ec4899",
  "#0ea5e9",
  "#f59e0b",
  "#16a34a",
  "#8b5cf6",
];
const TOMBSTONE_TYPES = new Set(["board", "column", "card", "member", "tag"]);

function stamp() {
  return new Date().toISOString();
}

export function safeId(value, prefix) {
  const text = String(value ?? "").trim();
  return /^[A-Za-z0-9._:-]{1,100}$/.test(text) ? text : uid(prefix);
}

export function schemaVersionOf(value) {
  const raw = Number(value?.schemaVersion ?? value?.version ?? 0);
  return Number.isFinite(raw) ? raw : 0;
}

function normalizeCard(card, index, workspaceId) {
  const now = stamp();
  return {
    id: safeId(card.id, "card"),
    workspaceId,
    order: Number.isFinite(Number(card.order)) ? Number(card.order) : index,
    key: String(card.key || "KAN-000").slice(0, 40),
    title: String(card.title || "Sin título"),
    description: String(card.description || ""),
    tags: Array.isArray(card.tags) ? card.tags.filter(Boolean).map(String) : [],
    assignees: Array.isArray(card.assignees)
      ? card.assignees.filter(Boolean).map(String)
      : [],
    dueDate: card.dueDate || null,
    priority: PRIORITIES.includes(card.priority) ? card.priority : "medium",
    progress: Number.isFinite(Number(card.progress)) ? Number(card.progress) : 0,
    tasks: Array.isArray(card.tasks)
      ? card.tasks.map((task) => ({
          id: safeId(task.id, "task"),
          text: String(task.text || ""),
          done: Boolean(task.done),
        }))
      : [],
    comments: Array.isArray(card.comments)
      ? card.comments.map((comment) => ({
          id: safeId(comment.id, "comment"),
          authorId: comment.authorId ? safeId(comment.authorId, "member") : null,
          text: String(comment.text || ""),
          createdAt: comment.createdAt || now,
        }))
      : [],
    version: Number.isFinite(Number(card.version)) ? Number(card.version) : 0,
    createdAt: card.createdAt || now,
    updatedAt: card.updatedAt || card.createdAt || now,
    deletedAt: card.deletedAt || null,
  };
}

function normalizeColumn(column, index, workspaceId) {
  const now = stamp();
  const cards = Array.isArray(column.cards)
    ? column.cards.map((card, cardIndex) =>
        normalizeCard(card, cardIndex, workspaceId),
      )
    : [];
  cards.sort((a, b) => a.order - b.order);
  return {
    id: safeId(column.id, "col"),
    workspaceId,
    order: Number.isFinite(Number(column.order)) ? Number(column.order) : index,
    name: String(column.name || `Columna ${index + 1}`),
    color: safeColor(column.color, COLUMN_COLORS[index % COLUMN_COLORS.length]),
    cards,
    version: Number.isFinite(Number(column.version)) ? Number(column.version) : 0,
    createdAt: column.createdAt || now,
    updatedAt: column.updatedAt || column.createdAt || now,
    deletedAt: column.deletedAt || null,
  };
}

function normalizeBoard(board, index, defaultWorkspaceId) {
  const now = stamp();
  const workspaceId = safeId(board.workspaceId || defaultWorkspaceId, "workspace");
  const columns =
    Array.isArray(board.columns) && board.columns.length > 0
      ? board.columns.map((column, columnIndex) =>
          normalizeColumn(column, columnIndex, workspaceId),
        )
      : [
          { id: uid("col"), name: "Backlog", color: COLUMN_COLORS[0], cards: [] },
          { id: uid("col"), name: "En progreso", color: COLUMN_COLORS[2], cards: [] },
          { id: uid("col"), name: "Hecho", color: COLUMN_COLORS[4], cards: [] },
        ].map((column, columnIndex) =>
          normalizeColumn(column, columnIndex, workspaceId),
        );
  columns.sort((a, b) => a.order - b.order);
  return {
    id: safeId(board.id, "board"),
    workspaceId,
    name: String(board.name || `Tablero ${index + 1}`),
    emoji: String(board.emoji || "🗂️").slice(0, 8),
    color: safeColor(board.color, COLUMN_COLORS[index % COLUMN_COLORS.length]),
    description: String(board.description || ""),
    starred: Boolean(board.starred),
    columns,
    version: Number.isFinite(Number(board.version)) ? Number(board.version) : 0,
    createdAt: board.createdAt || now,
    updatedAt: board.updatedAt || board.createdAt || now,
    deletedAt: board.deletedAt || null,
  };
}

function normalizeTombstone(tombstone, workspaceId, fallbackAt) {
  const rawId = tombstone?.id || tombstone?.entityId;
  if (!rawId) return null;
  const type = TOMBSTONE_TYPES.has(tombstone.entityType)
    ? tombstone.entityType
    : "card";
  return {
    entityType: type,
    id: safeId(rawId, type),
    workspaceId: safeId(tombstone.workspaceId || workspaceId, "workspace"),
    parentId: tombstone.parentId ? String(tombstone.parentId) : null,
    deletedAt: tombstone.deletedAt || fallbackAt,
    version: Number.isFinite(Number(tombstone.version))
      ? Number(tombstone.version)
      : 0,
  };
}

export function normalizeState(input, { accountId = "anonymous" } = {}) {
  const fallback = createEmptyState();
  const state = input && typeof input === "object" ? clone(input) : fallback;

  state.schemaVersion = SCHEMA_VERSION;
  delete state.version;
  state.createdAt = state.createdAt || stamp();
  state.updatedAt = state.updatedAt || stamp();

  const legacyWorkspace = state.workspace || {};
  const legacyWorkspaceId = safeId(
    state.activeWorkspaceId || legacyWorkspace.id || "ws_local",
    "workspace",
  );
  const workspaceSource =
    Array.isArray(state.workspaces) && state.workspaces.length > 0
      ? state.workspaces
      : [
          {
            id: legacyWorkspaceId,
            name: legacyWorkspace.name || "Mi espacio",
            plan: legacyWorkspace.plan || "Espacio local",
            role: "owner",
          },
        ];
  const seenWorkspaces = new Set();
  state.workspaces = workspaceSource.map((workspace, index) => {
    let id = safeId(workspace.id || (index === 0 ? legacyWorkspaceId : null), "workspace");
    while (seenWorkspaces.has(id)) id = uid("workspace");
    seenWorkspaces.add(id);
    return {
      id,
      name: String(workspace.name || `Espacio ${index + 1}`).slice(0, 80),
      plan: String(workspace.plan || "Espacio local").slice(0, 60),
      role: String(workspace.role || "owner").slice(0, 30),
      createdAt: workspace.createdAt || state.createdAt,
      updatedAt: workspace.updatedAt || state.updatedAt,
    };
  });
  state.activeWorkspaceId = state.workspaces.some(
    (workspace) => workspace.id === state.activeWorkspaceId,
  )
    ? state.activeWorkspaceId
    : state.workspaces[0].id;
  const activeWorkspace =
    state.workspaces.find((workspace) => workspace.id === state.activeWorkspaceId) ||
    state.workspaces[0];
  const workspaceId = activeWorkspace.id;
  state.workspace = {
    id: workspaceId,
    name: activeWorkspace.name,
    plan: activeWorkspace.plan,
    createdAt: activeWorkspace.createdAt,
    updatedAt: activeWorkspace.updatedAt,
  };

  state.account = {
    id: safeId(state.account?.id || accountId, "account"),
    label: String(
      state.account?.label ||
        (state.account?.id === "anonymous" || accountId === "anonymous"
          ? "Local"
          : "Cuenta local"),
    ).slice(0, 80),
  };

  const memberSource = Array.isArray(state.members)
    ? state.members
    : fallback.members;
  const seenMembers = new Set();
  state.members = memberSource.map((member, index) => {
    let id = safeId(member.id, "member");
    while (seenMembers.has(id)) id = uid("member");
    seenMembers.add(id);
    const name = String(member.name || `Miembro ${index + 1}`).slice(0, 80);
    return {
      id,
      workspaceId: safeId(member.workspaceId || workspaceId, "workspace"),
      name,
      initials: String(member.initials || initials(name)).slice(0, 3),
      color: safeColor(member.color, COLUMN_COLORS[index % COLUMN_COLORS.length]),
      role: String(member.role || "Miembro").slice(0, 40),
      version: Number.isFinite(Number(member.version)) ? Number(member.version) : 0,
      createdAt: member.createdAt || state.createdAt,
      updatedAt: member.updatedAt || state.updatedAt,
      deletedAt: member.deletedAt || null,
    };
  });

  const tagSource = Array.isArray(state.tags) ? state.tags : fallback.tags;
  const seenTags = new Set();
  state.tags = tagSource.map((tag, index) => {
    let id = safeId(tag.id, "tag");
    while (seenTags.has(id)) id = uid("tag");
    seenTags.add(id);
    return {
      id,
      workspaceId: safeId(tag.workspaceId || workspaceId, "workspace"),
      label: String(tag.label || tag.text || `Etiqueta ${index + 1}`).slice(0, 40),
      color: safeColor(tag.color, COLUMN_COLORS[index % COLUMN_COLORS.length]),
      bg: safeColor(tag.bg, "#eef2ff"),
      version: Number.isFinite(Number(tag.version)) ? Number(tag.version) : 0,
      createdAt: tag.createdAt || state.createdAt,
      updatedAt: tag.updatedAt || state.updatedAt,
      deletedAt: tag.deletedAt || null,
    };
  });

  state.boards = Array.isArray(state.boards)
    ? state.boards.map((board, index) =>
        normalizeBoard(board, index, workspaceId),
      )
    : fallback.boards.map((board, index) =>
        normalizeBoard(board, index, workspaceId),
      );

  // IDs duplicados rompen el CRUD y el drag; se corrigen una sola vez.
  const seenBoards = new Set();
  const seenColumns = new Set();
  const seenCards = new Set();
  for (const board of state.boards) {
    while (seenBoards.has(board.id)) board.id = uid("board");
    seenBoards.add(board.id);
    for (const column of board.columns) {
      while (seenColumns.has(column.id)) column.id = uid("col");
      seenColumns.add(column.id);
      for (const card of column.cards) {
        while (seenCards.has(card.id)) card.id = uid("card");
        seenCards.add(card.id);
        card.tags = [...new Set(card.tags)].filter((id) => seenTags.has(id));
        card.assignees = [...new Set(card.assignees)].filter((id) =>
          seenMembers.has(id),
        );
        for (const comment of card.comments) {
          if (!seenMembers.has(comment.authorId)) {
            comment.authorId = state.members[0]?.id || null;
          }
        }
      }
    }
  }

  const seenTombstones = new Set();
  state.tombstones = Array.isArray(state.tombstones)
    ? state.tombstones
        .map((tombstone) =>
          normalizeTombstone(tombstone, workspaceId, state.updatedAt),
        )
        .filter(Boolean)
        .filter((tombstone) => {
          const key = `${tombstone.entityType}:${tombstone.id}`;
          if (seenTombstones.has(key)) return false;
          seenTombstones.add(key);
          return true;
        })
    : [];

  state.activeBoardId = state.boards.some((board) => board.id === state.activeBoardId)
    ? state.activeBoardId
    : state.boards[0]?.id || null;
  state.theme = state.theme === "dark" ? "dark" : "light";
  state.language = state.language === "en" ? "en" : "es";
  state.sync = {
    deviceId: safeId(state.sync?.deviceId || uid("device"), "device"),
    mode: "local",
    lastSyncAt: state.sync?.lastSyncAt || null,
  };
  return state;
}

/**
 * Migra un estado antiguo al esquema actual. La normalización es idempotente,
 * así que también sirve como reparación de datos.
 */
export function migrateState(input, options = {}) {
  return normalizeState(input, options);
}
