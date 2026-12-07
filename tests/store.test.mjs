import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../js/store.js";
import { SCHEMA_VERSION } from "../js/schema.js";
import { createSeedState } from "../js/seed.js";
import { createEmptyState } from "../js/initial-state.js";

function memoryPersistence(initial = createSeedState()) {
  let stored = initial ? structuredClone(initial) : null;
  const backups = [];
  return {
    loadState: async () => (stored ? structuredClone(stored) : null),
    saveState: async (state) => {
      stored = structuredClone(state);
      return true;
    },
    backupState: async (state, reason = "auto") => {
      backups.push({ reason, data: structuredClone(state) });
      return true;
    },
    saveEmergency: () => {},
    getStored: () => stored,
    getBackups: () => backups,
  };
}

const cardCount = (store) =>
  store
    .getActiveBoard()
    .columns.reduce((sum, column) => sum + column.cards.length, 0);

test("el fixture demo sigue siendo válido y guarda el esquema actual", async () => {
  const persistence = memoryPersistence();
  const store = createStore({ persistence });
  const state = await store.init();

  assert.equal(state.schemaVersion, SCHEMA_VERSION);
  assert.equal(state.boards.length, 3);
  assert.equal(cardCount(store), 9);
  assert.equal(persistence.getStored().schemaVersion, SCHEMA_VERSION);
});

test("un usuario nuevo sin estado previo arranca vacío, sin seed", async () => {
  const persistence = memoryPersistence(null);
  const store = createStore({ persistence });
  const state = await store.init();

  assert.equal(state.schemaVersion, SCHEMA_VERSION);
  assert.equal(state.boards.length, 0);
  assert.equal(state.members.length, 0);
  assert.equal(state.tags.length, 0);
  assert.equal(state.activeBoardId, null);
  assert.equal(store.getActiveBoard(), null);
  assert.equal(state.workspace.name, "Mi espacio");
});

test("un estado existente con datos reales se conserva sin inyectar demo", async () => {
  const existing = createEmptyState();
  existing.workspace.name = "Espacio real";
  existing.workspaces[0].name = "Espacio real";
  existing.members = [{ id: "m_real", name: "Persona real", role: "Owner" }];
  existing.tags = [{ id: "t_real", label: "Real" }];
  existing.boards = [
    {
      id: "b_real",
      name: "Tablero real",
      columns: [
        {
          id: "c_real",
          name: "Backlog",
          cards: [{ id: "k_real", title: "Tarjeta real" }],
        },
      ],
    },
  ];
  existing.activeBoardId = "b_real";
  const persistence = memoryPersistence(existing);
  const store = createStore({ persistence });
  const state = await store.init();

  assert.equal(state.boards.length, 1);
  assert.equal(state.boards[0].name, "Tablero real");
  assert.equal(state.boards[0].columns[0].cards[0].title, "Tarjeta real");
  assert.equal(state.members.length, 1);
  assert.equal(state.members[0].id, "m_real");
  assert.equal(state.tags.length, 1);
  assert.equal(state.tags[0].id, "t_real");
  assert.equal(state.boards.some((board) => board.id === "b_marketing"), false);
});

test("aborta la migración si el backup previo falla y conserva el estado original", async () => {
  const v3 = {
    schemaVersion: 3,
    workspace: { id: "ws_old", name: "V3" },
    members: [{ id: "m_old", name: "Ana" }],
    tags: [{ id: "t_old", label: "Tag" }],
    boards: [
      {
        id: "b_old",
        name: "Board V3",
        columns: [
          {
            id: "c_old",
            name: "Backlog",
            cards: [{ id: "k_old", title: "Card V3" }],
          },
        ],
      },
    ],
    activeBoardId: "b_old",
    sync: { deviceId: "device_old", mode: "local", lastSyncAt: null },
  };
  const persistence = memoryPersistence(v3);
  let saveCalls = 0;
  const realSave = persistence.saveState;
  persistence.saveState = async (state) => {
    saveCalls += 1;
    return realSave(state);
  };
  persistence.backupState = async () => false;

  const store = createStore({ persistence });
  await assert.rejects(() => store.init(), /backup de seguridad/i);
  assert.equal(saveCalls, 0);
  assert.equal(persistence.getStored().schemaVersion, 3);
  assert.equal(store.getState(), null);

  persistence.backupState = async (state, reason = "auto") => {
    persistence.getBackups().push({ reason, data: structuredClone(state) });
    return true;
  };
  const retry = createStore({ persistence });
  await retry.init();
  assert.equal(retry.getState().schemaVersion, SCHEMA_VERSION);
  assert.equal(persistence.getStored().schemaVersion, SCHEMA_VERSION);
  assert.ok(
    persistence
      .getBackups()
      .some((backup) => backup.reason === "pre-migration-v3"),
  );
});

test("crear, mover, deshacer y rehacer tarjetas", async () => {
  const store = createStore({ persistence: memoryPersistence() });
  await store.init();
  const board = store.getActiveBoard();
  const firstColumn = board.columns[0];
  const secondColumn = board.columns[1];

  const cardId = store.addCard(board.id, firstColumn.id, { title: "Nueva tarjeta" });
  await store.flush();
  assert.equal(cardCount(store), 10);
  assert.equal(store.getCard(cardId).card.title, "Nueva tarjeta");

  store.moveCard(cardId, board.id, secondColumn.id, 0);
  await store.flush();
  assert.equal(store.getCard(cardId).column.id, secondColumn.id);

  store.undo();
  await store.flush();
  assert.equal(store.getCard(cardId).column.id, firstColumn.id);

  store.redo();
  await store.flush();
  assert.equal(store.getCard(cardId).column.id, secondColumn.id);
});

test("un estado con cero tableros, miembros y etiquetas sigue siendo válido", async () => {
  const empty = {
    schemaVersion: 4,
    workspace: { id: "ws_empty", name: "Vacío" },
    workspaces: [{ id: "ws_empty", name: "Vacío" }],
    activeWorkspaceId: "ws_empty",
    members: [],
    tags: [],
    boards: [],
    activeBoardId: null,
    tombstones: [],
    sync: { deviceId: "device_empty" },
  };
  const store = createStore({ persistence: memoryPersistence(empty) });
  await store.init();
  assert.equal(store.getViewState().boards.length, 0);
  assert.equal(store.getViewState().members.length, 0);
  assert.equal(store.getViewState().tags.length, 0);
  assert.equal(store.getActiveBoard(), null);

  const boardId = store.addBoard({ name: "Primer tablero" });
  assert.ok(boardId);
  assert.equal(store.getActiveBoard().name, "Primer tablero");
});

test("borrar todas las etiquetas se conserva tras recargar", async () => {
  const persistence = memoryPersistence();
  const store = createStore({ persistence });
  await store.init();
  for (const tag of [...store.getState().tags]) {
    store.deleteTag(tag.id);
  }
  await store.flush();
  assert.equal(store.getState().tags.length, 0);

  const reloaded = createStore({ persistence });
  await reloaded.init();
  assert.equal(reloaded.getState().tags.length, 0);
  assert.equal(reloaded.getState().tombstones.length, 9);
  assert.equal(
    reloaded.getState().boards.every((board) =>
      board.columns.every((column) =>
        column.cards.every((card) => card.tags.length === 0),
      ),
    ),
    true,
  );
});

test("borrado lógico, tombstones y restauración con undo/redo", async () => {
  const store = createStore({ persistence: memoryPersistence() });
  await store.init();
  const board = store.getActiveBoard();
  const cardId = board.columns[0].cards[0].id;

  store.deleteCard(cardId);
  await store.flush();
  assert.equal(store.getCard(cardId), null);
  const tombstone = store
    .getState()
    .tombstones.find((item) => item.entityType === "card" && item.id === cardId);
  assert.ok(tombstone);
  assert.ok(tombstone.deletedAt);

  store.undo();
  await store.flush();
  assert.ok(store.getCard(cardId));
  assert.equal(
    store.getState().tombstones.some((item) => item.id === cardId),
    false,
  );

  store.redo();
  await store.flush();
  assert.equal(store.getCard(cardId), null);
  assert.ok(
    store.getState().tombstones.some((item) => item.id === cardId),
  );
});

test("borrar un tablero deja tombstones en cascada y undo lo restaura", async () => {
  const store = createStore({ persistence: memoryPersistence() });
  await store.init();
  const board = store.getActiveBoard();
  const expected =
    1 +
    board.columns.length +
    board.columns.reduce((total, column) => total + column.cards.length, 0);

  store.deleteBoard(board.id);
  await store.flush();
  assert.equal(store.getState().boards.length, 2);
  assert.equal(store.getState().tombstones.length, expected);
  assert.ok(
    store.getState().tombstones.some(
      (item) => item.entityType === "board" && item.id === board.id,
    ),
  );

  store.undo();
  await store.flush();
  assert.equal(store.getState().boards.length, 3);
  assert.equal(store.getState().tombstones.length, 0);
});

test("eliminar un miembro deja tombstone y limpia asignaciones", async () => {
  const store = createStore({ persistence: memoryPersistence() });
  await store.init();
  const board = store.getActiveBoard();
  const card = board.columns[0].cards.find((item) =>
    item.assignees.includes("m_ana"),
  );
  assert.ok(card);

  store.deleteMember("m_ana");
  await store.flush();
  assert.equal(store.getState().members.some((member) => member.id === "m_ana"), false);
  assert.equal(
    store.getCard(card.id).card.assignees.includes("m_ana"),
    false,
  );
  assert.ok(
    store
      .getState()
      .tombstones.some((item) => item.entityType === "member" && item.id === "m_ana"),
  );

  store.undo();
  await store.flush();
  assert.ok(store.getState().members.some((member) => member.id === "m_ana"));
  assert.ok(store.getCard(card.id).card.assignees.includes("m_ana"));
});

test("aísla tableros, miembros, etiquetas y acciones por workspace", async () => {
  const store = createStore({ persistence: memoryPersistence() });
  await store.init();
  const wsA = store.getState().activeWorkspaceId;
  const boardA = store.getActiveBoard();

  const wsB = store.addWorkspace("Workspace B");
  const boardB = store.addBoard({ name: "Board B" });
  const memberB = store.addMember({ name: "Miembro B" });
  const tagB = store.addTag({ label: "Tag B" });
  const columnB = store.getBoard(boardB).columns[0];
  const cardB = store.addCard(boardB, columnB.id, { title: "Card B" });

  store.setActiveWorkspace(wsA);
  assert.equal(store.canUndo(), false);
  const viewA = store.getViewState();
  assert.equal(viewA.boards.some((board) => board.id === boardB), false);
  assert.equal(viewA.boards.some((board) => board.id === boardA.id), true);
  assert.equal(viewA.members.some((member) => member.id === memberB), false);
  assert.equal(viewA.tags.some((tag) => tag.id === tagB), false);
  assert.equal(store.getBoard(boardB), null);
  assert.equal(store.getCard(cardB), null);
  assert.equal(store.getMember(memberB), null);
  assert.equal(store.getTag(tagB), null);

  const beforeHack = store.getState().boards.find((board) => board.id === boardB);
  const beforeName = beforeHack.name;
  store.updateBoard(boardB, { name: "Hackeado" });
  store.deleteBoard(boardB);
  store.addCard(boardB, columnB.id, { title: "No debería existir" });
  assert.equal(
    store.getState().boards.find((board) => board.id === boardB).name,
    beforeName,
  );

  store.setActiveWorkspace(wsB);
  const viewB = store.getViewState();
  assert.equal(viewB.boards.some((board) => board.id === boardB), true);
  assert.equal(viewB.boards.some((board) => board.id === boardA.id), false);
  assert.equal(viewB.members.some((member) => member.id === memberB), true);
  assert.equal(viewB.tags.some((tag) => tag.id === tagB), true);
  assert.equal(store.getCard(cardB)?.card.title, "Card B");
});

test("gestión de miembros y limpieza de asignaciones", async () => {
  const store = createStore({ persistence: memoryPersistence() });
  await store.init();
  const board = store.getActiveBoard();
  const cardId = board.columns[0].cards[0].id;

  const memberId = store.addMember({ name: "Carla Soto", color: "#ec4899" });
  assert.ok(memberId);
  store.updateCard(cardId, { assignees: [memberId] });
  assert.deepEqual(store.getCard(cardId).card.assignees, [memberId]);

  store.updateMember(memberId, { name: "Carla Rojas", role: "Editor" });
  assert.equal(store.getState().members.at(-1).name, "Carla Rojas");
  assert.equal(store.getState().members.at(-1).initials, "CR");

  store.deleteMember(memberId);
  await store.flush();
  assert.equal(store.getState().members.some((member) => member.id === memberId), false);
  assert.deepEqual(store.getCard(cardId).card.assignees, []);
});

test("gestión de etiquetas y limpieza en tarjetas", async () => {
  const store = createStore({ persistence: memoryPersistence() });
  await store.init();
  const board = store.getActiveBoard();
  const cardId = board.columns[0].cards[0].id;

  const tagId = store.addTag({
    label: "Nueva etiqueta",
    color: "#16a34a",
    bg: "#dcfce7",
  });
  assert.ok(tagId);
  store.updateCard(cardId, { tags: [tagId] });
  store.updateTag(tagId, { label: "Renombrada", color: "#2563eb", bg: "#dbeafe" });

  const tag = store.getState().tags.find((item) => item.id === tagId);
  assert.equal(tag.label, "Renombrada");
  assert.equal(tag.color, "#2563eb");
  assert.deepEqual(store.getCard(cardId).card.tags, [tagId]);

  store.deleteTag(tagId);
  await store.flush();
  assert.equal(store.getState().tags.some((item) => item.id === tagId), false);
  assert.deepEqual(store.getCard(cardId).card.tags, []);
});

test("exportar e importar conserva el estado y el idioma", async () => {
  const persistence = memoryPersistence();
  const store = createStore({ persistence });
  await store.init();
  const board = store.getActiveBoard();
  const deletedCardId = board.columns[0].cards[0].id;
  store.deleteCard(deletedCardId);
  store.setLanguage("en");
  await store.flush();

  const exported = store.exportJSON();
  const parsed = store.parseImport(exported);
  assert.equal(parsed.schemaVersion, SCHEMA_VERSION);
  assert.equal(parsed.language, "en");
  assert.equal(parsed.boards.length, 3);
  assert.ok(
    parsed.tombstones.some((item) => item.entityType === "card" && item.id === deletedCardId),
  );

  store.replaceState(parsed);
  await store.flush();
  assert.equal(store.getState().language, "en");
  assert.equal(store.getState().schemaVersion, SCHEMA_VERSION);

  const reloaded = createStore({ persistence });
  await reloaded.init();
  assert.equal(reloaded.getState().language, "en");
  assert.equal(reloaded.getState().boards.length, 3);
});

test("expone el error de guardado y permite reintentar", async () => {
  const persistence = memoryPersistence();
  let fail = true;
  const realSave = persistence.saveState;
  persistence.saveState = async (state) => {
    if (fail) return false;
    return realSave(state);
  };

  const store = createStore({ persistence });
  const statuses = [];
  store.onStatus((status) => statuses.push(status));
  await store.init();
  assert.ok(statuses.includes("error"));

  fail = false;
  const ok = await store.retrySave();
  assert.equal(ok, true);
  assert.equal(statuses.at(-1), "saved");
});

test("recupera una migración interrumpida sin perder el estado original", async () => {
  const v3 = {
    schemaVersion: 3,
    workspace: { id: "ws_old", name: "V3" },
    members: [{ id: "m_old", name: "Ana" }],
    tags: [{ id: "t_old", label: "Tag" }],
    boards: [
      {
        id: "b_old",
        name: "Board V3",
        columns: [
          {
            id: "c_old",
            name: "Backlog",
            cards: [{ id: "k_old", title: "Card V3" }],
          },
        ],
      },
    ],
    activeBoardId: "b_old",
    sync: { deviceId: "device_old", mode: "local", lastSyncAt: null },
  };
  const persistence = memoryPersistence(v3);
  const realSave = persistence.saveState;
  let fail = true;
  persistence.saveState = async (state) => {
    if (fail) return false;
    return realSave(state);
  };

  const store = createStore({ persistence });
  const statuses = [];
  store.onStatus((status) => statuses.push(status));
  await store.init();
  assert.equal(store.getState().schemaVersion, SCHEMA_VERSION);
  assert.equal(store.getActiveBoard().name, "Board V3");
  assert.ok(statuses.includes("error"));
  assert.equal(persistence.getStored().schemaVersion, 3);

  fail = false;
  const retry = createStore({ persistence });
  await retry.init();
  assert.equal(retry.getState().schemaVersion, SCHEMA_VERSION);
  assert.equal(retry.getActiveBoard().name, "Board V3");
  assert.equal(persistence.getStored().schemaVersion, SCHEMA_VERSION);
  assert.ok(
    persistence
      .getBackups()
      .some((backup) => backup.reason === "pre-migration-v3"),
  );
});

test("migra datos v1 y crea un backup antes de migrar", async () => {
  const legacy = {
    version: 1,
    workspace: { name: "Antiguo" },
    members: [{ id: "m_old", name: "Ana" }],
    tags: [{ id: "t_old", label: "Vieja" }],
    boards: [
      {
        id: "b_old",
        name: "Antiguo",
        columns: [
          {
            id: "c_old",
            name: "Backlog",
            cards: [{ id: "k_old", title: "Vieja tarjeta" }],
          },
        ],
      },
    ],
    activeBoardId: "b_old",
  };
  const persistence = memoryPersistence(legacy);
  const store = createStore({ persistence });
  const state = await store.init();

  assert.equal(state.schemaVersion, SCHEMA_VERSION);
  assert.equal(state.boards.length, 1);
  assert.equal(state.boards[0].columns[0].cards[0].title, "Vieja tarjeta");
  assert.ok(
    persistence.getBackups().some((backup) => backup.reason === "pre-migration-v1"),
  );
  assert.ok(persistence.getBackups().some((backup) => backup.reason === "session-start"));
});
