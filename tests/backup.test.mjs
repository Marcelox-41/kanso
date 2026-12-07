import test from "node:test";
import assert from "node:assert/strict";
import { createAccountBackup, verifyAccountBackup } from "../js/backup.js";

function memoryPersistence(state) {
  const backupRecord = {
    id: 1,
    createdAt: 100,
    reason: "manual",
    data: structuredClone(state),
  };
  const outbox = [{ key: "card:1", op: { type: "card.upsert", id: "1" } }];
  return {
    loadState: async () => structuredClone(state),
    readBackups: async () => [structuredClone(backupRecord)],
    listOutbox: async () => structuredClone(outbox),
    getStored: () => state,
    getBackupRecord: () => backupRecord,
    getOutbox: () => outbox,
  };
}

function sampleState() {
  return {
    schemaVersion: 4,
    workspace: { id: "ws_backup", name: "Respaldo" },
    workspaces: [{ id: "ws_backup", name: "Respaldo" }],
    activeWorkspaceId: "ws_backup",
    members: [{ id: "m_backup", name: "Persona" }],
    tags: [{ id: "t_backup", label: "Tag" }],
    boards: [
      {
        id: "b_backup",
        name: "Tablero",
        columns: [
          {
            id: "c_backup",
            name: "Columna",
            cards: [
              {
                id: "k_backup",
                title: "Tarjeta",
                assignees: ["m_backup"],
                tags: ["t_backup"],
                tasks: [{ id: "task_backup", text: "Subtarea" }],
                comments: [
                  {
                    id: "comment_backup",
                    authorId: "m_backup",
                    text: "Comentario",
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
    activeBoardId: "b_backup",
    sync: { deviceId: "device_backup" },
  };
}

test("el respaldo incluye estado, backups y outbox sin modificarlos", async () => {
  const state = sampleState();
  const persistence = memoryPersistence(state);
  const before = JSON.parse(JSON.stringify(state));

  const backup = await createAccountBackup("anonymous", { persistence });

  assert.equal(backup.format, "kanso-account-backup");
  assert.equal(backup.account.id, "anonymous");
  assert.deepEqual(backup.counts, {
    boards: 1,
    columns: 1,
    cards: 1,
    tasks: 1,
    comments: 1,
    members: 1,
    tags: 1,
  });
  assert.equal(backup.backups.length, 1);
  assert.equal(backup.outbox.length, 1);
  assert.equal(backup.verification.ok, true);
  assert.equal(backup.verification.restorable, true);
  assert.deepEqual(persistence.getStored(), before);
});

test("la verificación detecta conteos inconsistentes", () => {
  const backup = verifyAccountBackup({
    format: "kanso-account-backup",
    formatVersion: 1,
    generatedAt: new Date().toISOString(),
    account: { id: "anonymous", label: "Local" },
    state: { schemaVersion: 4, boards: [] },
    counts: { boards: 1, columns: 0, cards: 0, tasks: 0, comments: 0, members: 0, tags: 0 },
    backups: [],
    outbox: [],
  });
  assert.equal(backup.verification.ok, false);
});

test("un respaldo sin estado sigue siendo válido y verificable", async () => {
  const persistence = {
    loadState: async () => null,
    readBackups: async () => [],
    listOutbox: async () => [],
  };
  const backup = await createAccountBackup("anonymous", { persistence });
  assert.equal(backup.state, null);
  assert.equal(backup.verification.ok, true);
  assert.equal(backup.verification.restorable, false);
});
