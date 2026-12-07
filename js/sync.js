import {
  clearOutbox,
  deleteOutbox,
  listOutbox,
  putOutbox,
} from "./db.js";
import { uid } from "./utils.js";

function makeDefaultOutbox(accountId = "anonymous") {
  return {
    list: () => listOutbox(accountId),
    put: (op) => putOutbox(op, accountId),
    delete: (key) => deleteOutbox(key, accountId),
    clear: () => clearOutbox(accountId),
  };
}

function baseEntity(type, id, data) {
  return { type, id, data };
}

export function buildEntityMap(state) {
  const entities = new Map();
  if (!state) return entities;

  for (const board of state.boards || []) {
    entities.set(
      `board:${board.id}`,
      baseEntity("board", board.id, {
        id: board.id,
        workspaceId: board.workspaceId,
        version: board.version,
        name: board.name,
        emoji: board.emoji,
        color: board.color,
        description: board.description,
        starred: board.starred,
        createdAt: board.createdAt,
        updatedAt: board.updatedAt,
        deletedAt: board.deletedAt || null,
      }),
    );

    for (const column of board.columns || []) {
      entities.set(
        `column:${column.id}`,
        baseEntity("column", column.id, {
          id: column.id,
          workspaceId: column.workspaceId || board.workspaceId,
          boardId: board.id,
          version: column.version,
          order: column.order,
          name: column.name,
          color: column.color,
          createdAt: column.createdAt,
          updatedAt: column.updatedAt,
          deletedAt: column.deletedAt || null,
        }),
      );

      for (const card of column.cards || []) {
        entities.set(
          `card:${card.id}`,
          baseEntity("card", card.id, {
            id: card.id,
            workspaceId: card.workspaceId || board.workspaceId,
            boardId: board.id,
            columnId: column.id,
            version: card.version,
            order: card.order,
            key: card.key,
            title: card.title,
            description: card.description,
            tags: card.tags,
            assignees: card.assignees,
            dueDate: card.dueDate,
            priority: card.priority,
            progress: card.progress,
            tasks: card.tasks,
            comments: card.comments,
            createdAt: card.createdAt,
            updatedAt: card.updatedAt,
            deletedAt: card.deletedAt || null,
          }),
        );
      }
    }
  }

  for (const member of state.members || []) {
    entities.set(
      `member:${member.id}`,
      baseEntity("member", member.id, {
        id: member.id,
        workspaceId: member.workspaceId,
        version: member.version,
        name: member.name,
        initials: member.initials,
        color: member.color,
        role: member.role,
        createdAt: member.createdAt,
        updatedAt: member.updatedAt,
        deletedAt: member.deletedAt || null,
      }),
    );
  }

  for (const tag of state.tags || []) {
    entities.set(
      `tag:${tag.id}`,
      baseEntity("tag", tag.id, {
        id: tag.id,
        workspaceId: tag.workspaceId,
        version: tag.version,
        label: tag.label,
        color: tag.color,
        bg: tag.bg,
        createdAt: tag.createdAt,
        updatedAt: tag.updatedAt,
        deletedAt: tag.deletedAt || null,
      }),
    );
  }

  return entities;
}

export function diffEntityMaps(previous, next) {
  const operations = [];
  for (const [key, entity] of next) {
    const before = previous.get(key);
    if (!before || JSON.stringify(before.data) !== JSON.stringify(entity.data)) {
      operations.push({
        key,
        type: entity.type,
        id: entity.id,
        action: "upsert",
        data: entity.data,
        baseVersion: Number.isFinite(Number(entity.data.version))
          ? Number(entity.data.version)
          : 0,
        deletedAt: entity.data.deletedAt || null,
      });
    }
  }
  for (const [key, entity] of previous) {
    if (!next.has(key)) {
      operations.push({
        key,
        type: entity.type,
        id: entity.id,
        action: "delete",
        data: null,
        baseVersion: Number.isFinite(Number(entity.data.version))
          ? Number(entity.data.version)
          : 0,
        deletedAt: entity.data.deletedAt || null,
      });
    }
  }
  return operations;
}

export function createSyncEngine({ store, outbox, accountId } = {}) {
  if (!store) throw new Error("createSyncEngine necesita un store");
  const resolvedAccountId =
    accountId ||
    store.getAccountId?.() ||
    store.getState()?.account?.id ||
    "anonymous";
  const activeOutbox = outbox || makeDefaultOutbox(resolvedAccountId);

  let baseline = new Map();
  let initialized = false;
  let pendingKeys = new Set();
  let pending = 0;
  let lastChangeAt = null;
  let lastError = null;
  let queue = Promise.resolve();
  const listeners = new Set();
  let unsubscribe = null;

  function emit() {
    const state = store.getState();
    const status = {
      mode: "local",
      connected: false,
      pending,
      deviceId: state?.sync?.deviceId || null,
      lastChangeAt,
      lastError,
      schemaVersion: state?.schemaVersion || null,
    };
    for (const listener of listeners) listener(status);
  }

  function onState(state) {
    if (!initialized) return;
    const next = buildEntityMap(state);
    const operations = diffEntityMaps(baseline, next);
    baseline = next;
    if (operations.length === 0) return;

    const deviceId = state?.sync?.deviceId || null;
    const at = new Date().toISOString();
    lastChangeAt = at;

    for (const operation of operations) {
      pendingKeys.add(operation.key);
      const tombstone = state.tombstones?.find(
        (item) =>
          item.entityType === operation.type && item.id === operation.id,
      );
      const workspaceId =
        operation.data?.workspaceId ||
        tombstone?.workspaceId ||
        state.activeWorkspaceId ||
        null;
      const record = {
        key: operation.key,
        outboxVersion: 2,
        opId: uid("op"),
        workspaceId,
        clientId: deviceId,
        entityType: operation.type,
        entityId: operation.id,
        action: operation.action,
        data: operation.data,
        baseVersion: Number.isFinite(Number(operation.baseVersion))
          ? Number(operation.baseVersion)
          : 0,
        deletedAt:
          operation.deletedAt ||
          tombstone?.deletedAt ||
          (operation.action === "delete" ? at : null),
        createdAt: at,
        schemaVersion: state.schemaVersion,
        accountId: state.account?.id || null,
        deviceId,
        at,
      };
      queue = queue
        .then(async () => {
          const ok = await activeOutbox.put(record);
          if (!ok) throw new Error("No se pudo guardar el cambio en la cola");
        })
        .catch((error) => {
          lastError = error.message;
          emit();
        });
    }

    pending = pendingKeys.size;
    lastError = null;
    emit();
  }

  return {
    async init() {
      const state = store.getState();
      const records = await activeOutbox.list();
      const migrated = [];
      for (const record of records) {
        if (!record?.key) continue;
        if (record.outboxVersion === 2) {
          migrated.push(record);
          continue;
        }
        const upgraded = {
          ...record,
          outboxVersion: 2,
          opId: record.opId || uid("op"),
          entityType: record.entityType || record.type || "card",
          entityId: record.entityId || record.id || null,
          workspaceId:
            record.workspaceId || state?.activeWorkspaceId || state?.workspace?.id || null,
          clientId: record.clientId || record.deviceId || state?.sync?.deviceId || null,
          baseVersion: Number.isFinite(Number(record.baseVersion))
            ? Number(record.baseVersion)
            : 0,
          createdAt: record.createdAt || record.at || new Date().toISOString(),
          deletedAt: record.deletedAt || null,
          accountId: record.accountId || state?.account?.id || null,
        };
        await activeOutbox.put(upgraded);
        migrated.push(upgraded);
      }
      pendingKeys = new Set(migrated.map((record) => record.key));
      pending = pendingKeys.size;
      baseline = buildEntityMap(store.getState());
      initialized = true;
      unsubscribe = store.subscribe(onState);
      emit();
      return this.getStatus();
    },

    getStatus() {
      const state = store.getState();
      return {
        mode: "local",
        connected: false,
        pending,
        deviceId: state?.sync?.deviceId || null,
        lastChangeAt,
        lastError,
        schemaVersion: state?.schemaVersion || null,
      };
    },

    subscribe(listener) {
      listeners.add(listener);
      listener(this.getStatus());
      return () => listeners.delete(listener);
    },

    async flush() {
      await queue;
      return this.getStatus();
    },

    async clearPending() {
      await activeOutbox.clear();
      pendingKeys.clear();
      pending = 0;
      lastError = null;
      emit();
    },

    async acknowledge(keys = []) {
      for (const key of keys) {
        await activeOutbox.delete(key);
        pendingKeys.delete(key);
      }
      pending = pendingKeys.size;
      emit();
    },

    dispose() {
      if (unsubscribe) unsubscribe();
      initialized = false;
      listeners.clear();
    },
  };
}

