// Registro de cuentas locales. Todavía no hay autenticación: cada cuenta es
// un espacio aislado de IndexedDB/localStorage. La cuenta "anonymous" conserva
// los datos históricos de Kanso y se puede migrar a una cuenta más adelante.

import { accountKey, createAccountPersistence } from "./db.js";
import { uid } from "./utils.js";

const ACCOUNTS_KEY = "kanso:accounts:v1";
const ACTIVE_KEY = "kanso:active-account:v1";
const ANONYMOUS = "anonymous";

function storageAvailable() {
  try {
    return typeof localStorage !== "undefined";
  } catch {
    return false;
  }
}

function readAccounts() {
  if (!storageAvailable()) return [];
  try {
    const raw = localStorage.getItem(ACCOUNTS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeAccounts(accounts) {
  if (!storageAvailable()) return false;
  try {
    localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(accounts));
    return true;
  } catch {
    return false;
  }
}

function ensureAnonymous(accounts) {
  if (accounts.some((account) => account.id === ANONYMOUS)) return accounts;
  return [
    {
      id: ANONYMOUS,
      label: "Local",
      createdAt: new Date().toISOString(),
      protected: true,
    },
    ...accounts,
  ];
}

export function listLocalAccounts() {
  return ensureAnonymous(readAccounts());
}

export function createLocalAccount(label = "Cuenta local") {
  const clean = String(label || "Cuenta local").trim().slice(0, 80);
  const accounts = ensureAnonymous(readAccounts());
  const id = accountKey(`acct_${uid("a").replace(/^a_/, "")}`);
  const account = {
    id,
    label: clean || "Cuenta local",
    createdAt: new Date().toISOString(),
  };
  accounts.push(account);
  if (!writeAccounts(accounts)) return null;
  return account;
}

export function ensureLocalAccount(accountId, label = "Cuenta local") {
  let id;
  try {
    id = accountKey(accountId);
  } catch {
    return null;
  }
  const accounts = ensureAnonymous(readAccounts());
  const existing = accounts.find((account) => account.id === id);
  if (existing) {
    if (label && existing.label !== label) {
      existing.label = String(label).trim().slice(0, 80) || existing.label;
      if (!writeAccounts(accounts)) return null;
    }
    return existing;
  }
  const account = {
    id,
    label: String(label || "Cuenta local").trim().slice(0, 80) || "Cuenta local",
    createdAt: new Date().toISOString(),
  };
  accounts.push(account);
  if (!writeAccounts(accounts)) return null;
  return account;
}

export function getActiveAccountId() {
  if (!storageAvailable()) return ANONYMOUS;
  try {
    const raw = localStorage.getItem(ACTIVE_KEY);
    const id = accountKey(raw || ANONYMOUS);
    return listLocalAccounts().some((account) => account.id === id) ? id : ANONYMOUS;
  } catch {
    return ANONYMOUS;
  }
}

export function setActiveAccountId(accountId) {
  if (!storageAvailable()) return false;
  let id;
  try {
    id = accountKey(accountId || ANONYMOUS);
  } catch {
    return false;
  }
  if (!listLocalAccounts().some((account) => account.id === id)) return false;
  try {
    localStorage.setItem(ACTIVE_KEY, id);
    return true;
  } catch {
    return false;
  }
}

export function getAccountPersistence(accountId = ANONYMOUS) {
  return createAccountPersistence(accountKey(accountId));
}

export function accountForId(accountId = ANONYMOUS) {
  const id = accountKey(accountId);
  return (
    listLocalAccounts().find((account) => account.id === id) || {
      id: ANONYMOUS,
      label: "Local",
      protected: true,
    }
  );
}
