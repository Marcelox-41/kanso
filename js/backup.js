// Respaldo verificable de todas las cuentas locales.
// Es de solo lectura: no borra, no reemplaza y no modifica IndexedDB,
// localStorage, Outbox ni backups existentes.

import { accountForId, getAccountPersistence, listLocalAccounts } from "./accounts.js";
import { migrateState } from "./schema.js";

const ACCOUNT_FORMAT = "kanso-account-backup";
const ALL_FORMAT = "kanso-accounts-backup";
const FORMAT_VERSION = 1;

function jsonClone(value) {
  return JSON.parse(JSON.stringify(value));
}

export function countState(state) {
  const boards = Array.isArray(state?.boards) ? state.boards : [];
  const members = Array.isArray(state?.members) ? state.members : [];
  const tags = Array.isArray(state?.tags) ? state.tags : [];
  let columns = 0;
  let cards = 0;
  let tasks = 0;
  let comments = 0;

  for (const board of boards) {
    const boardColumns = Array.isArray(board?.columns) ? board.columns : [];
    columns += boardColumns.length;
    for (const column of boardColumns) {
      const columnCards = Array.isArray(column?.cards) ? column.cards : [];
      cards += columnCards.length;
      for (const card of columnCards) {
        tasks += Array.isArray(card?.tasks) ? card.tasks.length : 0;
        comments += Array.isArray(card?.comments) ? card.comments.length : 0;
      }
    }
  }

  return { boards: boards.length, columns, cards, tasks, comments, members: members.length, tags: tags.length };
}

export async function createAccountBackup(accountId = "anonymous", options = {}) {
  const persistence = options.persistence || getAccountPersistence(accountId);
  const account = accountForId(accountId);
  const rawState = await persistence.loadState();
  const state = rawState ? migrateState(rawState, { accountId }) : null;
  const backups =
    typeof persistence.readBackups === "function"
      ? await persistence.readBackups()
      : (await persistence.listBackups?.()) || [];
  const outbox = (await persistence.listOutbox?.()) || [];
  const counts = countState(state);

  const payload = {
    format: ACCOUNT_FORMAT,
    formatVersion: FORMAT_VERSION,
    generatedAt: new Date().toISOString(),
    account: { id: account.id, label: account.label },
    state,
    counts,
    backups,
    outbox,
  };

  return verifyAccountBackup(payload);
}

export function verifyAccountBackup(payload) {
  const copy = jsonClone(payload);
  const errors = [];

  if (copy.format !== ACCOUNT_FORMAT) errors.push("formato de cuenta inválido");
  if (!copy.generatedAt) errors.push("falta generatedAt");
  if (!copy.account?.id) errors.push("falta account.id");
  if (!Array.isArray(copy.backups)) errors.push("backups no es un array");
  if (!Array.isArray(copy.outbox)) errors.push("outbox no es un array");

  let normalized = null;
  let normalizedCounts = null;
  if (copy.state) {
    try {
      normalized = migrateState(copy.state, { accountId: copy.account.id });
      normalizedCounts = countState(normalized);
      const originalCounts = copy.counts || countState(copy.state);
      for (const key of Object.keys(normalizedCounts)) {
        if (normalizedCounts[key] !== originalCounts[key]) {
          errors.push(`conteo ${key} no coincide`);
        }
      }
    } catch (error) {
      errors.push(`estado no restaurable: ${error.message}`);
    }
  }

  return {
    ...copy,
    verification: {
      ok: errors.length === 0,
      errors,
      counts: normalizedCounts || copy.counts,
      restorable: Boolean(normalized),
    },
  };
}

export async function createAllAccountsBackup(options = {}) {
  const accounts = listLocalAccounts();
  const result = {
    format: ALL_FORMAT,
    formatVersion: FORMAT_VERSION,
    generatedAt: new Date().toISOString(),
    accounts: [],
  };

  for (const account of accounts) {
    result.accounts.push(await createAccountBackup(account.id, options));
  }

  return {
    ...result,
    verification: {
      ok: result.accounts.every((account) => account.verification?.ok),
      accounts: result.accounts.length,
    },
  };
}

export function backupToJSON(payload) {
  return JSON.stringify(payload, null, 2);
}

export function downloadBackup(payload, filename = null) {
  if (typeof document === "undefined" || typeof URL === "undefined") {
    throw new Error("downloadBackup solo está disponible en el navegador");
  }
  const name =
    filename ||
    `kanso-backup-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  const blob = new Blob([backupToJSON(payload)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  return name;
}
