import test from "node:test";
import assert from "node:assert/strict";
import {
  SCHEMA_VERSION,
  migrateState,
  normalizeState,
  schemaVersionOf,
} from "../js/schema.js";
import { createSeedState } from "../js/seed.js";
import { createEmptyState } from "../js/initial-state.js";

test("el estado inicial vacío no contiene datos demo", () => {
  const state = createEmptyState();
  assert.equal(state.boards.length, 0);
  assert.equal(state.members.length, 0);
  assert.equal(state.tags.length, 0);
  assert.equal(state.activeBoardId, null);
  assert.equal(state.workspace.name, "Mi espacio");
  assert.equal(state.workspaces.length, 1);
});

test("normalizar un estado sin colecciones no introduce el seed", () => {
  const state = normalizeState({ schemaVersion: 4 });
  assert.equal(state.boards.length, 0);
  assert.equal(state.members.length, 0);
  assert.equal(state.tags.length, 0);
  assert.equal(state.activeBoardId, null);
});

test("un comentario sin miembro válido no crea m_marce", () => {
  const state = normalizeState({
    schemaVersion: 4,
    members: [],
    tags: [],
    boards: [
      {
        id: "b_comment",
        name: "Tablero",
        columns: [
          {
            id: "c_comment",
            name: "Columna",
            cards: [
              {
                id: "k_comment",
                title: "Tarjeta",
                comments: [{ id: "comment_orphan", authorId: "m_marce", text: "Hola" }],
              },
            ],
          },
        ],
      },
    ],
  });
  assert.equal(state.boards[0].columns[0].cards[0].comments[0].authorId, null);
  assert.equal(state.members.length, 0);
});

test("el estado demo ya está en el esquema actual", () => {
  const state = normalizeState(createSeedState());
  assert.equal(schemaVersionOf(state), SCHEMA_VERSION);
  assert.equal(state.schemaVersion, SCHEMA_VERSION);
  assert.equal(state.version, undefined);
  assert.equal(state.boards.length, 3);
  assert.equal(state.members.length, 4);
  assert.equal(state.workspaces.length, 1);
  assert.equal(state.workspace.id, state.workspaces[0].id);
  assert.equal(state.boards[0].workspaceId, state.workspace.id);
  assert.equal(state.boards[0].version, 0);
  assert.deepEqual(state.tombstones, []);
});

test("conserva colecciones vacías explícitas y no reinyecta el seed", () => {
  const state = normalizeState({
    schemaVersion: 4,
    workspace: { id: "ws_empty", name: "Vacío" },
    workspaces: [{ id: "ws_empty", name: "Vacío" }],
    activeWorkspaceId: "ws_empty",
    members: [],
    tags: [],
    boards: [],
    activeBoardId: null,
    sync: { deviceId: "device_empty" },
  });
  assert.equal(state.members.length, 0);
  assert.equal(state.tags.length, 0);
  assert.equal(state.boards.length, 0);
  assert.equal(state.activeBoardId, null);
});

test("migra un estado v1 y repara IDs/timestamps", () => {
  const legacy = {
    version: 1,
    workspace: { name: "Viejo workspace" },
    members: [{ id: "m 1", name: "Ana Torres" }],
    tags: [{ id: "t 1", label: "Importante", color: "#b45309" }],
    boards: [
      {
        id: "b 1",
        name: "Legacy",
        columns: [
          {
            id: "c 1",
            name: "Backlog",
            cards: [
              {
                id: "k 1",
                key: "KAN-1",
                title: "Tarjeta antigua",
                tags: ["t 1"],
                assignees: ["m 1"],
              },
            ],
          },
        ],
      },
    ],
    activeBoardId: "b 1",
  };

  const state = migrateState(legacy);
  assert.equal(state.schemaVersion, SCHEMA_VERSION);
  assert.equal(state.version, undefined);
  assert.equal(state.language, "es");
  assert.equal(state.theme, "light");
  assert.ok(state.workspace.createdAt);
  assert.ok(state.boards[0].createdAt);
  assert.ok(state.boards[0].updatedAt);
  assert.ok(state.boards[0].columns[0].createdAt);
  assert.ok(state.boards[0].columns[0].cards[0].updatedAt);
  assert.match(state.members[0].id, /^member_/);
  assert.match(state.boards[0].id, /^board_/);
  assert.match(state.boards[0].columns[0].id, /^col_/);
  assert.match(state.boards[0].columns[0].cards[0].id, /^card_/);
  assert.equal(state.boards[0].columns[0].cards[0].title, "Tarjeta antigua");
});

test("migra v3 → v4 y añade workspaceId, versión y tombstones", () => {
  const v3 = {
    schemaVersion: 3,
    workspace: { id: "ws_old", name: "Workspace v3", plan: "Local" },
    members: [{ id: "m_old", name: "Ana" }],
    tags: [{ id: "t_old", label: "Tag" }],
    boards: [
      {
        id: "b_old",
        name: "Board v3",
        columns: [
          {
            id: "c_old",
            name: "Backlog",
            cards: [{ id: "k_old", title: "Card v3" }],
          },
        ],
      },
    ],
    activeBoardId: "b_old",
    sync: { deviceId: "device_old", mode: "local", lastSyncAt: null },
  };

  const state = migrateState(v3);
  assert.equal(state.schemaVersion, SCHEMA_VERSION);
  assert.equal(state.workspace.id, "ws_old");
  assert.equal(state.workspaces[0].id, "ws_old");
  assert.equal(state.boards[0].workspaceId, "ws_old");
  assert.equal(state.boards[0].columns[0].workspaceId, "ws_old");
  assert.equal(state.boards[0].columns[0].cards[0].workspaceId, "ws_old");
  assert.equal(state.members[0].workspaceId, "ws_old");
  assert.equal(state.tags[0].workspaceId, "ws_old");
  assert.equal(state.boards[0].version, 0);
  assert.equal(state.sync.deviceId, "device_old");
  assert.deepEqual(state.tombstones, []);
});

test("la migración es idempotente", () => {
  const once = migrateState(createSeedState());
  const twice = migrateState(once);
  assert.equal(twice.schemaVersion, SCHEMA_VERSION);
  assert.deepEqual(
    twice.boards.map((board) => board.name),
    once.boards.map((board) => board.name),
  );
  assert.equal(twice.boards.length, once.boards.length);
  assert.equal(twice.members.length, once.members.length);
});

test("repara IDs duplicados y referencias huérfanas", () => {
  const state = normalizeState({
    schemaVersion: 2,
    members: [{ id: "m1", name: "Uno" }],
    tags: [{ id: "t1", label: "Tag" }],
    boards: [
      {
        id: "b1",
        name: "Board",
        columns: [
          {
            id: "c1",
            name: "Col",
            cards: [
              { id: "dup", title: "A", assignees: ["m1"], tags: ["t1"] },
              { id: "dup", title: "B", assignees: ["no-existe"], tags: ["no-tag"] },
            ],
          },
        ],
      },
    ],
    activeBoardId: "no-existe",
  });

  const cards = state.boards[0].columns[0].cards;
  assert.notEqual(cards[0].id, cards[1].id);
  assert.deepEqual(cards[1].assignees, []);
  assert.deepEqual(cards[1].tags, []);
  assert.equal(state.activeBoardId, "b1");
});
