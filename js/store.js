import { accountKey, createAccountPersistence } from "./db.js";
import { SCHEMA_VERSION, migrateState, schemaVersionOf } from "./schema.js";
import { createEmptyState } from "./initial-state.js";
import { clone, initials, safeColor, uid } from "./utils.js";

function orderForIndex(items, index) {
  const before = items[index - 1]?.order;
  const after = items[index]?.order;
  if (Number.isFinite(before) && Number.isFinite(after)) return (before + after) / 2;
  if (Number.isFinite(before)) return before + 1;
  if (Number.isFinite(after)) return after - 1;
  return 0;
}

export function createStore({ persistence, accountId = "anonymous" } = {}) {
  const activeAccountId = accountKey(accountId);
  const activePersistence = persistence || createAccountPersistence(activeAccountId);
  const {
    loadState: load,
    saveState: save,
    backupState: backup,
    saveEmergency: emergency,
  } = activePersistence;
  let state = null;
  let ready = false;
  let saveTimer = null;
  let lastBackupAt = 0;
  let status = "saved";
  const listeners = new Set();
  const statusListeners = new Set();
  const undoStack = [];
  const redoStack = [];
  const MAX_UNDO = 40;

  function emit() {
    for (const listener of listeners) listener(state);
  }

  function emitStatus() {
    for (const listener of statusListeners) listener(status);
  }

  function setStatus(next) {
    if (status === next) return;
    status = next;
    emitStatus();
  }

  function scheduleSave() {
    setStatus("saving");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void persist();
    }, 280);
  }

  async function persist() {
    if (!state) return false;
    try {
      const ok = await save(state);
      setStatus(ok ? "saved" : "error");
      if (ok && Date.now() - lastBackupAt > 30 * 60 * 1000) {
        await backup(state, "auto");
        lastBackupAt = Date.now();
      }
      return ok;
    } catch (error) {
      console.error("Kanso: error al guardar.", error);
      setStatus("error");
      return false;
    }
  }

  function pushUndo(label) {
    undoStack.push({ state: clone(state), label });
    if (undoStack.length > MAX_UNDO) undoStack.shift();
    redoStack.length = 0;
  }

  function commit(mutator, { undoable = true, label = "Cambio" } = {}) {
    if (!ready || !state) return;
    if (undoable) pushUndo(label);
    mutator(state);
    state.updatedAt = new Date().toISOString();
    emit();
    scheduleSave();
  }

  function activeWorkspaceId() {
    return state?.activeWorkspaceId || null;
  }

  function belongsToActiveWorkspace(entity) {
    return Boolean(
      entity && entity.workspaceId && entity.workspaceId === activeWorkspaceId(),
    );
  }

  function boardsForWorkspace(source) {
    return (source?.boards || []).filter(
      (board) => board.workspaceId === source?.activeWorkspaceId,
    );
  }

  function activeBoards() {
    return boardsForWorkspace(state);
  }

  function activeMembers() {
    return (state?.members || []).filter((member) =>
      belongsToActiveWorkspace(member),
    );
  }

  function activeTags() {
    return (state?.tags || []).filter((tag) => belongsToActiveWorkspace(tag));
  }

  function viewState() {
    const boards = activeBoards();
    return {
      ...state,
      boards,
      members: activeMembers(),
      tags: activeTags(),
      tombstones: (state?.tombstones || []).filter(
        (tombstone) => tombstone.workspaceId === activeWorkspaceId(),
      ),
      activeBoardId: boards.some((board) => board.id === state.activeBoardId)
        ? state.activeBoardId
        : boards[0]?.id || null,
    };
  }

  function findBoard(boardId) {
    return (
      activeBoards().find((board) => board.id === boardId) || null
    );
  }

  function findCard(cardId) {
    for (const board of activeBoards()) {
      for (const column of board.columns) {
        const card = column.cards.find((item) => item.id === cardId);
        if (card) return { board, column, card };
      }
    }
    return null;
  }

  function addTombstone(draft, entityType, entity, parentId = null) {
    if (!entity?.id) return;
    const at = new Date().toISOString();
    entity.deletedAt = at;
    entity.updatedAt = at;
    draft.tombstones = (draft.tombstones || []).filter(
      (item) => !(item.entityType === entityType && item.id === entity.id),
    );
    draft.tombstones.push({
      entityType,
      id: entity.id,
      workspaceId: entity.workspaceId || draft.activeWorkspaceId,
      parentId: parentId || null,
      deletedAt: at,
      version: Number.isFinite(Number(entity.version)) ? Number(entity.version) : 0,
    });
  }

  function stampAccount(target) {
    target.account = {
      id: activeAccountId,
      label:
        target.account?.label ||
        (activeAccountId === "anonymous" ? "Local" : "Cuenta local"),
    };
    return target;
  }

  function nextKey() {
    let max = 100;
    for (const board of state.boards) {
      for (const column of board.columns) {
        for (const card of column.cards) {
          const match = String(card.key || "").match(/(\d+)$/);
          if (match) max = Math.max(max, Number(match[1]));
        }
      }
    }
    return `KAN-${max + 1}`;
  }

  const store = {
    async init() {
      const loaded = await load();
      const fromVersion = loaded ? schemaVersionOf(loaded) : SCHEMA_VERSION;
      if (loaded && fromVersion < SCHEMA_VERSION) {
        let backupOk = false;
        try {
          backupOk = await backup(loaded, `pre-migration-v${fromVersion}`);
        } catch (error) {
          console.error("Kanso: excepción al crear el backup previo.", error);
          backupOk = false;
        }
        if (backupOk !== true) {
          const error = new Error(
            "No se pudo crear el backup de seguridad antes de migrar. " +
              "Kanso no modificó tus datos. Libera espacio y vuelve a intentarlo.",
          );
          error.code = "KANSO_BACKUP_FAILED";
          error.fromVersion = fromVersion;
          throw error;
        }
      }
      state = stampAccount(migrateState(loaded || createEmptyState()));
      ready = true;
      const ok = await save(state);
      setStatus(ok ? "saved" : "error");
      await backup(state, "session-start");
      lastBackupAt = Date.now();
      emit();
      return state;
    },

    getState() {
      return state;
    },

    getAccountId() {
      return activeAccountId;
    },

    getViewState() {
      return state ? viewState() : null;
    },

    getWorkspaces() {
      return state?.workspaces || [];
    },

    getActiveWorkspace() {
      return (
        state?.workspaces.find(
          (workspace) => workspace.id === activeWorkspaceId(),
        ) || null
      );
    },

    getActiveBoard() {
      if (!state) return null;
      return findBoard(state.activeBoardId) || activeBoards()[0] || null;
    },

    getBoard(boardId) {
      return state ? findBoard(boardId) : null;
    },

    getCard(cardId) {
      return state ? findCard(cardId) : null;
    },

    getMember(memberId) {
      return activeMembers().find((member) => member.id === memberId) || null;
    },

    getTag(tagId) {
      return activeTags().find((tag) => tag.id === tagId) || null;
    },

    subscribe(listener) {
      listeners.add(listener);
      if (state) listener(state);
      return () => listeners.delete(listener);
    },

    onStatus(listener) {
      statusListeners.add(listener);
      listener(status);
      return () => statusListeners.delete(listener);
    },

    selectBoard(boardId) {
      if (!state || !findBoard(boardId)) return;
      commit(
        (draft) => {
          draft.activeBoardId = boardId;
        },
        { undoable: false, label: "Cambiar tablero" },
      );
    },

    setActiveWorkspace(workspaceId) {
      if (!state) return false;
      const workspace = state.workspaces.find((item) => item.id === workspaceId);
      if (!workspace) return false;
      undoStack.length = 0;
      redoStack.length = 0;
      commit(
        (draft) => {
          draft.activeWorkspaceId = workspace.id;
          draft.workspace = {
            id: workspace.id,
            name: workspace.name,
            plan: workspace.plan,
            createdAt: workspace.createdAt,
            updatedAt: workspace.updatedAt,
          };
          const boards = draft.boards.filter(
            (board) => board.workspaceId === workspace.id,
          );
          draft.activeBoardId = boards.some(
            (board) => board.id === draft.activeBoardId,
          )
            ? draft.activeBoardId
            : boards[0]?.id || null;
        },
        { undoable: false, label: "Cambiar workspace" },
      );
      return true;
    },

    addWorkspace(name = "Nuevo workspace") {
      const clean = String(name || "").trim().slice(0, 80);
      if (!state || !clean) return null;
      const id = uid("workspace");
      const now = new Date().toISOString();
      undoStack.length = 0;
      redoStack.length = 0;
      commit(
        (draft) => {
          draft.workspaces.push({
            id,
            name: clean,
            plan: "Espacio local",
            role: "owner",
            createdAt: now,
            updatedAt: now,
          });
          draft.activeWorkspaceId = id;
          draft.workspace = {
            id,
            name: clean,
            plan: "Espacio local",
            createdAt: now,
            updatedAt: now,
          };
          draft.activeBoardId = null;
        },
        { undoable: false, label: "Crear workspace" },
      );
      return id;
    },

    setTheme(theme) {
      commit(
        (draft) => {
          draft.theme = theme === "dark" ? "dark" : "light";
        },
        { undoable: false, label: "Tema" },
      );
    },

    setLanguage(language) {
      commit(
        (draft) => {
          draft.language = language === "en" ? "en" : "es";
        },
        { undoable: false, label: "Idioma" },
      );
    },

    addTag({ label, color = "#6d5efc", bg = "#eef2ff" }) {
      const clean = String(label || "").trim().slice(0, 40);
      if (!clean) return null;
      const id = uid("tag");
      const now = new Date().toISOString();
      commit(
        (draft) => {
          draft.tags.push({
            id,
            workspaceId: draft.activeWorkspaceId,
            label: clean,
            color: safeColor(color),
            bg: safeColor(bg, "#eef2ff"),
            version: 0,
            createdAt: now,
            updatedAt: now,
            deletedAt: null,
          });
        },
        { label: "Crear etiqueta" },
      );
      return id;
    },

    updateTag(tagId, patch) {
      commit(
        (draft) => {
          const tag = draft.tags.find(
            (item) =>
              item.id === tagId && item.workspaceId === draft.activeWorkspaceId,
          );
          if (!tag) return;
          if (patch.label != null) tag.label = String(patch.label).trim().slice(0, 40);
          if (patch.color != null) tag.color = safeColor(patch.color);
          if (patch.bg != null) tag.bg = safeColor(patch.bg, "#eef2ff");
          tag.updatedAt = new Date().toISOString();
        },
        { label: "Editar etiqueta" },
      );
    },

    deleteTag(tagId) {
      commit(
        (draft) => {
          const tag = draft.tags.find(
            (item) =>
              item.id === tagId && item.workspaceId === draft.activeWorkspaceId,
          );
          if (!tag) return;
          addTombstone(draft, "tag", tag, null);
          draft.tags = draft.tags.filter((item) => item.id !== tagId);
          for (const board of draft.boards.filter(
            (item) => item.workspaceId === draft.activeWorkspaceId,
          )) {
            for (const column of board.columns) {
              for (const card of column.cards) {
                if (!card.tags.includes(tagId)) continue;
                card.tags = card.tags.filter((id) => id !== tagId);
                card.updatedAt = new Date().toISOString();
              }
            }
          }
        },
        { label: "Eliminar etiqueta" },
      );
    },

    addMember({ name, color = "#6d5efc", role = "Miembro" }) {
      const clean = String(name || "").trim().slice(0, 80);
      if (!clean) return null;
      const id = uid("member");
      commit(
        (draft) => {
          draft.members.push({
            id,
            workspaceId: draft.activeWorkspaceId,
            name: clean,
            initials: initials(clean),
            color: safeColor(color),
            role: String(role || "Miembro").slice(0, 40),
            version: 0,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            deletedAt: null,
          });
        },
        { label: "Añadir miembro" },
      );
      return id;
    },

    updateMember(memberId, patch) {
      commit(
        (draft) => {
          const member = draft.members.find(
            (item) =>
              item.id === memberId &&
              item.workspaceId === draft.activeWorkspaceId,
          );
          if (!member) return;
          Object.assign(member, patch, { updatedAt: new Date().toISOString() });
          if (patch.name) member.initials = initials(patch.name);
        },
        { label: "Editar miembro" },
      );
    },

    deleteMember(memberId) {
      if (!state || activeMembers().length <= 1) return false;
      commit(
        (draft) => {
          const member = draft.members.find(
            (item) =>
              item.id === memberId &&
              item.workspaceId === draft.activeWorkspaceId,
          );
          if (!member) return;
          addTombstone(draft, "member", member, null);
          draft.members = draft.members.filter((item) => item.id !== memberId);
          for (const board of draft.boards.filter(
            (item) => item.workspaceId === draft.activeWorkspaceId,
          )) {
            for (const column of board.columns) {
              for (const card of column.cards) {
                if (!card.assignees.includes(memberId)) continue;
                card.assignees = card.assignees.filter((id) => id !== memberId);
                card.updatedAt = new Date().toISOString();
              }
            }
          }
        },
        { label: "Eliminar miembro" },
      );
      return true;
    },

    addBoard({ name, emoji = "🗂️", color = "#6d5efc" }) {
      const id = uid("board");
      commit(
        (draft) => {
          const now = new Date().toISOString();
          draft.boards.push({
            id,
            workspaceId: draft.activeWorkspaceId,
            name: name.trim() || "Tablero sin título",
            emoji,
            color,
            description: "",
            starred: false,
            version: 0,
            createdAt: now,
            updatedAt: now,
            deletedAt: null,
            columns: [
              {
                id: uid("col"),
                workspaceId: draft.activeWorkspaceId,
                order: 0,
                version: 0,
                name: "Backlog",
                color: "#6d5efc",
                cards: [],
                createdAt: now,
                updatedAt: now,
                deletedAt: null,
              },
              {
                id: uid("col"),
                workspaceId: draft.activeWorkspaceId,
                order: 1,
                version: 0,
                name: "En progreso",
                color: "#0ea5e9",
                cards: [],
                createdAt: now,
                updatedAt: now,
                deletedAt: null,
              },
              {
                id: uid("col"),
                workspaceId: draft.activeWorkspaceId,
                order: 2,
                version: 0,
                name: "Hecho",
                color: "#16a34a",
                cards: [],
                createdAt: now,
                updatedAt: now,
                deletedAt: null,
              },
            ],
          });
          draft.activeBoardId = id;
        },
        { label: "Crear tablero" },
      );
      return id;
    },

    updateBoard(boardId, patch) {
      commit(
        (draft) => {
          const board = draft.boards.find(
            (item) =>
              item.id === boardId &&
              item.workspaceId === draft.activeWorkspaceId,
          );
          if (board) {
            Object.assign(board, patch, { updatedAt: new Date().toISOString() });
          }
        },
        { label: "Editar tablero" },
      );
    },

    deleteBoard(boardId) {
      if (!state || activeBoards().length <= 1) return false;
      const board = findBoard(boardId);
      if (!board) return false;
      commit(
        (draft) => {
          const target = draft.boards.find(
            (item) =>
              item.id === boardId &&
              item.workspaceId === draft.activeWorkspaceId,
          );
          if (!target) return;
          for (const column of target.columns) {
            for (const card of column.cards) {
              addTombstone(draft, "card", card, column.id);
            }
            addTombstone(draft, "column", column, target.id);
          }
          addTombstone(draft, "board", target, null);
          draft.boards = draft.boards.filter((item) => item.id !== boardId);
          if (draft.activeBoardId === boardId) {
            draft.activeBoardId =
              draft.boards.find(
                (item) => item.workspaceId === draft.activeWorkspaceId,
              )?.id || null;
          }
        },
        { label: "Eliminar tablero" },
      );
      return true;
    },

    addColumn(boardId, name = "Nueva columna") {
      const id = uid("col");
      commit(
        (draft) => {
          const board = draft.boards.find(
            (item) =>
              item.id === boardId &&
              item.workspaceId === draft.activeWorkspaceId,
          );
          if (!board) return;
          const now = new Date().toISOString();
          board.columns.push({
            id,
            workspaceId: board.workspaceId,
            order: (board.columns.at(-1)?.order ?? -1) + 1,
            version: 0,
            name,
            color: COLUMN_COLORS[board.columns.length % COLUMN_COLORS.length],
            cards: [],
            createdAt: now,
            updatedAt: now,
            deletedAt: null,
          });
        },
        { label: "Crear columna" },
      );
      return id;
    },

    updateColumn(boardId, columnId, patch) {
      commit(
        (draft) => {
          const board = draft.boards.find(
            (item) =>
              item.id === boardId &&
              item.workspaceId === draft.activeWorkspaceId,
          );
          const column = board?.columns.find((item) => item.id === columnId);
          if (column) {
            Object.assign(column, patch, { updatedAt: new Date().toISOString() });
          }
        },
        { label: "Editar columna" },
      );
    },

    deleteColumn(boardId, columnId) {
      commit(
        (draft) => {
          const board = draft.boards.find(
            (item) =>
              item.id === boardId &&
              item.workspaceId === draft.activeWorkspaceId,
          );
          if (!board || board.columns.length <= 1) return;
          const column = board.columns.find((item) => item.id === columnId);
          if (!column) return;
          for (const card of column.cards) {
            addTombstone(draft, "card", card, column.id);
          }
          addTombstone(draft, "column", column, board.id);
          board.columns = board.columns.filter((item) => item.id !== columnId);
        },
        { label: "Eliminar columna" },
      );
    },

    moveColumn(boardId, columnId, direction) {
      commit(
        (draft) => {
          const board = draft.boards.find(
            (item) =>
              item.id === boardId &&
              item.workspaceId === draft.activeWorkspaceId,
          );
          if (!board) return;
          const index = board.columns.findIndex((column) => column.id === columnId);
          const target = index + direction;
          if (index < 0 || target < 0 || target >= board.columns.length) return;
          const [column] = board.columns.splice(index, 1);
          const insertAt = Math.max(0, Math.min(target, board.columns.length));
          column.order = orderForIndex(board.columns, insertAt);
          column.updatedAt = new Date().toISOString();
          board.columns.splice(insertAt, 0, column);
        },
        { label: "Mover columna" },
      );
    },

    addCard(boardId, columnId, data = {}) {
      const id = uid("card");
      commit(
        (draft) => {
          const board = draft.boards.find(
            (item) =>
              item.id === boardId &&
              item.workspaceId === draft.activeWorkspaceId,
          );
          const column = board?.columns.find((item) => item.id === columnId);
          if (!column) return;
          const stamp = new Date().toISOString();
          const defaultAssignee = draft.members.find(
            (member) => member.workspaceId === draft.activeWorkspaceId,
          )?.id;
          column.cards.unshift({
            id,
            workspaceId: board.workspaceId,
            order: (column.cards[0]?.order ?? 0) - 1,
            version: 0,
            key: nextKey(),
            title: String(data.title || "Nueva tarjeta").trim() || "Nueva tarjeta",
            description: "",
            tags: [],
            assignees: data.assignees || (defaultAssignee ? [defaultAssignee] : []),
            dueDate: data.dueDate || null,
            priority: "medium",
            progress: 0,
            tasks: [],
            comments: [],
            createdAt: stamp,
            updatedAt: stamp,
            deletedAt: null,
          });
        },
        { label: "Crear tarjeta" },
      );
      return id;
    },

    updateCard(cardId, patch) {
      commit(
        (draft) => {
          for (const board of boardsForWorkspace(draft)) {
            for (const column of board.columns) {
              const card = column.cards.find((item) => item.id === cardId);
              if (card) {
                Object.assign(card, patch, { updatedAt: new Date().toISOString() });
                return;
              }
            }
          }
        },
        { label: "Editar tarjeta" },
      );
    },

    deleteCard(cardId) {
      commit(
        (draft) => {
          for (const board of boardsForWorkspace(draft)) {
            for (const column of board.columns) {
              const index = column.cards.findIndex((card) => card.id === cardId);
              if (index !== -1) {
                addTombstone(draft, "card", column.cards[index], column.id);
                column.cards.splice(index, 1);
                return;
              }
            }
          }
        },
        { label: "Eliminar tarjeta" },
      );
    },

    updateCardAndMove(cardId, patch, toColumnId = null) {
      commit(
        (draft) => {
          let sourceColumn = null;
          let card = null;
          let board = null;
          for (const candidate of boardsForWorkspace(draft)) {
            for (const column of candidate.columns) {
              const found = column.cards.find((item) => item.id === cardId);
              if (found) {
                sourceColumn = column;
                card = found;
                board = candidate;
                break;
              }
            }
            if (card) break;
          }
          if (!card) return;
          Object.assign(card, patch, { updatedAt: new Date().toISOString() });
          if (toColumnId && sourceColumn.id !== toColumnId) {
            const target = board.columns.find((column) => column.id === toColumnId);
            if (target) {
              sourceColumn.cards = sourceColumn.cards.filter(
                (item) => item.id !== cardId,
              );
              card.order = (target.cards.at(-1)?.order ?? -1) + 1;
              target.cards.push(card);
            }
          }
        },
        { label: "Editar tarjeta" },
      );
    },

    moveCard(cardId, toBoardId, toColumnId, index = null) {
      commit(
        (draft) => {
          let sourceColumn = null;
          let card = null;
          for (const board of boardsForWorkspace(draft)) {
            for (const column of board.columns) {
              const found = column.cards.find((item) => item.id === cardId);
              if (found) {
                sourceColumn = column;
                card = found;
                break;
              }
            }
            if (card) break;
          }
          if (!card) return;
          const targetBoard = draft.boards.find(
            (board) =>
              board.id === toBoardId &&
              board.workspaceId === draft.activeWorkspaceId,
          );
          const targetColumn = targetBoard?.columns.find(
            (column) => column.id === toColumnId,
          );
          if (!targetColumn) return;
          card.workspaceId = targetBoard.workspaceId || card.workspaceId;
          sourceColumn.cards = sourceColumn.cards.filter((item) => item.id !== cardId);
          const insertAt =
            index === null || Number.isNaN(index)
              ? targetColumn.cards.length
              : Math.max(0, Math.min(index, targetColumn.cards.length));
          card.order = orderForIndex(targetColumn.cards, insertAt);
          targetColumn.cards.splice(insertAt, 0, card);
          card.updatedAt = new Date().toISOString();
        },
        { label: "Mover tarjeta" },
      );
    },

    toggleCardTag(cardId, tagId) {
      commit(
        (draft) => {
          const tag = draft.tags.find(
            (item) =>
              item.id === tagId &&
              item.workspaceId === draft.activeWorkspaceId,
          );
          if (!tag) return;
          for (const board of boardsForWorkspace(draft)) {
            for (const column of board.columns) {
              const card = column.cards.find((item) => item.id === cardId);
              if (!card) continue;
              card.tags = card.tags.includes(tagId)
                ? card.tags.filter((id) => id !== tagId)
                : [...card.tags, tagId];
              card.updatedAt = new Date().toISOString();
              return;
            }
          }
        },
        { label: "Etiquetas" },
      );
    },

    toggleCardAssignee(cardId, memberId) {
      commit(
        (draft) => {
          const member = draft.members.find(
            (item) =>
              item.id === memberId &&
              item.workspaceId === draft.activeWorkspaceId,
          );
          if (!member) return;
          for (const board of boardsForWorkspace(draft)) {
            for (const column of board.columns) {
              const card = column.cards.find((item) => item.id === cardId);
              if (!card) continue;
              card.assignees = card.assignees.includes(memberId)
                ? card.assignees.filter((id) => id !== memberId)
                : [...card.assignees, memberId];
              card.updatedAt = new Date().toISOString();
              return;
            }
          }
        },
        { label: "Responsables" },
      );
    },

    addTask(cardId, text) {
      const clean = String(text || "").trim();
      if (!clean) return;
      commit(
        (draft) => {
          for (const board of boardsForWorkspace(draft)) {
            for (const column of board.columns) {
              const card = column.cards.find((item) => item.id === cardId);
              if (!card) continue;
              card.tasks.push({ id: uid("task"), text: clean, done: false });
              card.updatedAt = new Date().toISOString();
              return;
            }
          }
        },
        { label: "Añadir subtarea" },
      );
    },

    toggleTask(cardId, taskId) {
      commit(
        (draft) => {
          for (const board of boardsForWorkspace(draft)) {
            for (const column of board.columns) {
              const card = column.cards.find((item) => item.id === cardId);
              if (!card) continue;
              const task = card.tasks.find((item) => item.id === taskId);
              if (task) task.done = !task.done;
              card.updatedAt = new Date().toISOString();
              return;
            }
          }
        },
        { label: "Completar subtarea" },
      );
    },

    deleteTask(cardId, taskId) {
      commit(
        (draft) => {
          for (const board of boardsForWorkspace(draft)) {
            for (const column of board.columns) {
              const card = column.cards.find((item) => item.id === cardId);
              if (!card) continue;
              card.tasks = card.tasks.filter((item) => item.id !== taskId);
              card.updatedAt = new Date().toISOString();
              return;
            }
          }
        },
        { label: "Eliminar subtarea" },
      );
    },

    addComment(cardId, authorId, text) {
      const clean = String(text || "").trim();
      if (!clean) return;
      commit(
        (draft) => {
          const author = draft.members.find(
            (member) =>
              member.id === authorId &&
              member.workspaceId === draft.activeWorkspaceId,
          );
          if (!author) return;
          for (const board of boardsForWorkspace(draft)) {
            for (const column of board.columns) {
              const card = column.cards.find((item) => item.id === cardId);
              if (!card) continue;
              card.comments.push({
                id: uid("comment"),
                authorId,
                text: clean,
                createdAt: new Date().toISOString(),
              });
              card.updatedAt = new Date().toISOString();
              return;
            }
          }
        },
        { label: "Comentario" },
      );
    },

    replaceState(nextState) {
      const normalized = stampAccount(migrateState(nextState));
      backup(state, "before-import").catch(() => {});
      state = normalized;
      undoStack.length = 0;
      redoStack.length = 0;
      emit();
      void persist();
      return state;
    },

    exportJSON() {
      return JSON.stringify(
        {
          app: "Kanso",
          schemaVersion: SCHEMA_VERSION,
          exportedAt: new Date().toISOString(),
          ...state,
        },
        null,
        2,
      );
    },

    parseImport(text) {
      const parsed = JSON.parse(text);
      if (!parsed || !Array.isArray(parsed.boards) || parsed.boards.length === 0) {
        throw new Error("El archivo no contiene tableros de Kanso.");
      }
      return stampAccount(migrateState(parsed));
    },

    undo() {
      if (undoStack.length === 0) return false;
      const previous = undoStack.pop();
      redoStack.push({ state: clone(state), label: previous.label });
      state = previous.state;
      emit();
      scheduleSave();
      return previous.label;
    },

    redo() {
      if (redoStack.length === 0) return false;
      const next = redoStack.pop();
      undoStack.push({ state: clone(state), label: next.label });
      state = next.state;
      emit();
      scheduleSave();
      return next.label;
    },

    canUndo() {
      return undoStack.length > 0;
    },

    createBackup(reason = "manual") {
      return backup(state, reason);
    },

    retrySave() {
      return persist();
    },

    async flush() {
      if (!state) return false;
      emergency(state);
      clearTimeout(saveTimer);
      saveTimer = null;
      return persist();
    },
  };

  return store;
}
