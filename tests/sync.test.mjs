import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../js/store.js";
import { createSyncEngine, diffEntityMaps, buildEntityMap } from "../js/sync.js";
import { SCHEMA_VERSION } from "../js/schema.js";
import { createSeedState } from "../js/seed.js";

function memoryPersistence(initial = createSeedState()) {
  let stored = initial ? structuredClone(initial) : null;
  return {
    loadState: async () => (stored ? structuredClone(stored) : null),
    saveState: async (state) => {
      stored = structuredClone(state);
      return true;
    },
    backupState: async () => true,
    saveEmergency: () => {},
  };
}

function memoryOutbox() {
  const records = new Map();
  return {
    list: async () => [...records.values()].map((record) => structuredClone(record)),
    put: async (operation) => {
      records.set(operation.key, structuredClone(operation));
      return true;
    },
    delete: async (key) => {
      records.delete(key);
      return true;
    },
    clear: async () => records.clear(),
    records,
  };
}

async function setup() {
  const store = createStore({ persistence: memoryPersistence() });
  await store.init();
  const outbox = memoryOutbox();
  const sync = createSyncEngine({ store, outbox });
  await sync.init();
  return { store, outbox, sync };
}

test("el motor arranca en modo local sin cambios pendientes", async () => {
  const { sync } = await setup();
  const status = sync.getStatus();
  assert.equal(status.mode, "local");
  assert.equal(status.connected, false);
  assert.equal(status.pending, 0);
  assert.equal(status.schemaVersion, SCHEMA_VERSION);
  assert.match(status.deviceId, /^device_/);
});

test("encola upserts y los coalesce por entidad", async () => {
  const { store, outbox, sync } = await setup();
  const board = store.getActiveBoard();
  const cardId = store.addCard(board.id, board.columns[0].id, {
    title: "Tarjeta sync",
  });
  await sync.flush();

  // Insertar arriba reordena las tarjetas existentes de la columna.
  const pendingAfterAdd = sync.getStatus().pending;
  assert.ok(pendingAfterAdd >= 1);
  const record = outbox.records.get(`card:${cardId}`);
  assert.equal(record.outboxVersion, 2);
  assert.match(record.opId, /^op_/);
  assert.equal(record.workspaceId, board.workspaceId);
  assert.equal(record.clientId, store.getState().sync.deviceId);
  assert.equal(record.baseVersion, 0);
  assert.equal(record.action, "upsert");
  assert.equal(record.data.title, "Tarjeta sync");

  store.updateCard(cardId, { title: "Tarjeta editada" });
  await sync.flush();
  assert.equal(sync.getStatus().pending, pendingAfterAdd);
  assert.equal(outbox.records.get(`card:${cardId}`).data.title, "Tarjeta editada");
});

test("encola deletes y limpia con acknowledge", async () => {
  const { store, outbox, sync } = await setup();
  const board = store.getActiveBoard();
  const cardId = store.addCard(board.id, board.columns[0].id, {
    title: "Para borrar",
  });
  await sync.flush();
  store.deleteCard(cardId);
  await sync.flush();

  const record = outbox.records.get(`card:${cardId}`);
  assert.equal(record.action, "delete");
  assert.ok(record.deletedAt);
  assert.equal(record.workspaceId, board.workspaceId);
  assert.equal(record.baseVersion, 0);
  // La baja deja un tombstone y no reordena las tarjetas restantes.
  assert.equal(sync.getStatus().pending, 1);

  await sync.acknowledge([...outbox.records.keys()]);
  assert.equal(sync.getStatus().pending, 0);
  assert.equal(outbox.records.has(`card:${cardId}`), false);
});

test("encola miembros y etiquetas", async () => {
  const { store, sync } = await setup();
  const memberId = store.addMember({ name: "Sync Member", color: "#ec4899" });
  const tagId = store.addTag({
    label: "Sync Tag",
    color: "#16a34a",
    bg: "#dcfce7",
  });
  await sync.flush();
  assert.equal(sync.getStatus().pending, 2);

  store.deleteMember(memberId);
  store.deleteTag(tagId);
  await sync.flush();
  assert.equal(sync.getStatus().pending, 2);
});

test("migra registros del outbox v1 a v2", async () => {
  const store = createStore({ persistence: memoryPersistence() });
  await store.init();
  const outbox = memoryOutbox();
  outbox.records.set("card:legacy", {
    key: "card:legacy",
    type: "card",
    id: "legacy",
    action: "upsert",
    data: { id: "legacy", title: "Viejo" },
    deviceId: "device_old",
    at: "2026-01-01T00:00:00.000Z",
  });
  const sync = createSyncEngine({ store, outbox });
  await sync.init();

  const upgraded = outbox.records.get("card:legacy");
  assert.equal(upgraded.outboxVersion, 2);
  assert.match(upgraded.opId, /^op_/);
  assert.equal(upgraded.workspaceId, store.getState().activeWorkspaceId);
  assert.equal(upgraded.clientId, "device_old");
  assert.equal(upgraded.baseVersion, 0);
  assert.equal(upgraded.createdAt, "2026-01-01T00:00:00.000Z");
  assert.equal(sync.getStatus().pending, 1);
});

test("los reintentos del outbox son idempotentes por clave", async () => {
  const { store, outbox, sync } = await setup();
  const board = store.getActiveBoard();
  const cardId = store.addCard(board.id, board.columns[0].id, {
    title: "Reintento",
  });
  await sync.flush();
  const record = outbox.records.get(`card:${cardId}`);
  const firstOpId = record.opId;

  await outbox.put(record);
  await outbox.put(record);
  assert.equal(outbox.records.size, 1);
  assert.equal(outbox.records.get(`card:${cardId}`).opId, firstOpId);
  assert.equal(sync.getStatus().pending, 1);
});

test("simula un conflicto entre dos dispositivos", async () => {
  const persistenceA = memoryPersistence();
  const storeA = createStore({ persistence: persistenceA });
  await storeA.init();
  const stateA = structuredClone(storeA.getState());
  const stateB = structuredClone(stateA);
  stateB.sync.deviceId = "device_b";

  const storeB = createStore({ persistence: memoryPersistence(stateB) });
  await storeB.init();
  const outboxA = memoryOutbox();
  const outboxB = memoryOutbox();
  const syncA = createSyncEngine({ store: storeA, outbox: outboxA });
  const syncB = createSyncEngine({ store: storeB, outbox: outboxB });
  await syncA.init();
  await syncB.init();

  const cardId = stateA.boards[0].columns[0].cards[0].id;
  storeA.updateCard(cardId, { title: "Edición A" });
  storeB.updateCard(cardId, { title: "Edición B" });
  await syncA.flush();
  await syncB.flush();

  const recordA = outboxA.records.get(`card:${cardId}`);
  const recordB = outboxB.records.get(`card:${cardId}`);
  assert.equal(recordA.baseVersion, recordB.baseVersion);
  assert.notEqual(recordA.clientId, recordB.clientId);
  assert.notEqual(recordA.opId, recordB.opId);
  assert.equal(recordA.data.title, "Edición A");
  assert.equal(recordB.data.title, "Edición B");
});

test("flush espera una escritura lenta del outbox", async () => {
  const store = createStore({ persistence: memoryPersistence() });
  await store.init();
  const records = new Map();
  const slow = {
    list: async () => [...records.values()],
    put: async (operation) => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      records.set(operation.key, structuredClone(operation));
      return true;
    },
    delete: async (key) => {
      records.delete(key);
      return true;
    },
    clear: async () => records.clear(),
  };
  const sync = createSyncEngine({ store, outbox: slow });
  await sync.init();
  const board = store.getActiveBoard();
  store.addCard(board.id, board.columns[0].id, { title: "Cierre" });
  assert.equal(records.size, 0);
  await sync.flush();
  assert.equal(records.size, 1);
});

test("sincroniza el orden de tarjetas y columnas", async () => {
  const { store, outbox, sync } = await setup();
  const board = store.getActiveBoard();
  const firstColumn = board.columns[0];
  const secondColumn = board.columns[1];
  const cardId = store.addCard(board.id, firstColumn.id, { title: "Orden" });
  store.moveCard(cardId, board.id, secondColumn.id, 1);
  await sync.flush();

  const cardRecord = outbox.records.get(`card:${cardId}`);
  assert.equal(cardRecord.data.columnId, secondColumn.id);
  assert.equal(cardRecord.data.order, 0.5);

  store.moveColumn(board.id, firstColumn.id, 1);
  await sync.flush();
  const columnRecord = outbox.records.get(`column:${firstColumn.id}`);
  assert.equal(columnRecord.data.order, 1.5);
});

test("diffEntityMaps es determinista", () => {
  const before = new Map([
    ["card:a", { type: "card", id: "a", data: { title: "A" } }],
  ]);
  const after = new Map([
    ["card:a", { type: "card", id: "a", data: { title: "B" } }],
    ["card:b", { type: "card", id: "b", data: { title: "Nueva" } }],
  ]);
  const ops = diffEntityMaps(before, after);
  assert.equal(ops.length, 2);
  assert.equal(ops.find((op) => op.id === "a").action, "upsert");
  assert.equal(ops.find((op) => op.id === "b").action, "upsert");

  const removed = diffEntityMaps(after, new Map());
  assert.equal(removed.length, 2);
  assert.equal(removed.every((op) => op.action === "delete"), true);
});

test("buildEntityMap incluye relaciones de tablero y columna", async () => {
  const { store } = await setup();
  const state = store.getState();
  const map = buildEntityMap(state);
  const card = [...map.values()].find((entity) => entity.type === "card");
  assert.ok(card);
  assert.ok(card.data.boardId);
  assert.ok(card.data.columnId);
  assert.ok(map.has(`board:${card.data.boardId}`));
  assert.ok(map.has(`column:${card.data.columnId}`));
});
