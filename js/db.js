// Persistencia local: IndexedDB transaccional + respaldo de emergencia en
// localStorage. Cada cuenta local usa una base y claves de almacenamiento
// separadas; la cuenta "anonymous" conserva la base histórica `kanso-db`.

const DB_PREFIX = "kanso-db";
const DB_VERSION = 2;
const STATE_STORE = "state";
const BACKUP_STORE = "backups";
const OUTBOX_STORE = "outbox";
const LS_STATE = "kanso:state:v1";
const LS_EMERGENCY = "kanso:emergency:v1";
const LS_OUTBOX = "kanso:outbox:v1";
const MAX_BACKUPS = 24;
const ANONYMOUS = "anonymous";

const dbPromises = new Map();

export function accountKey(accountId = ANONYMOUS) {
  const text = String(accountId ?? "").trim();
  if (!text) {
    throw new Error("accountId es obligatorio");
  }
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(text)) {
    throw new Error("accountId inválido");
  }
  return text;
}

export function dbNameForAccount(accountId = ANONYMOUS) {
  const key = accountKey(accountId);
  return key === ANONYMOUS ? DB_PREFIX : `${DB_PREFIX}-${key}`;
}

function storageKey(base, accountId) {
  const key = accountKey(accountId);
  return key === ANONYMOUS ? base : `${base}:${key}`;
}

function openDB(accountId = ANONYMOUS) {
  const name = dbNameForAccount(accountId);
  if (dbPromises.has(name)) return dbPromises.get(name);

  const promise = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB no está disponible"));
      return;
    }
    const request = indexedDB.open(name, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STATE_STORE)) {
        db.createObjectStore(STATE_STORE, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(BACKUP_STORE)) {
        db.createObjectStore(BACKUP_STORE, { keyPath: "id", autoIncrement: true });
      }
      if (!db.objectStoreNames.contains(OUTBOX_STORE)) {
        db.createObjectStore(OUTBOX_STORE, { keyPath: "key" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error || new Error("No se pudo abrir IndexedDB"));
    request.onblocked = () =>
      reject(new Error("IndexedDB está bloqueada por otra pestaña"));
  });

  dbPromises.set(name, promise);
  promise.catch(() => dbPromises.delete(name));
  return promise;
}

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function getStateRecord(accountId) {
  const db = await openDB(accountId);
  const tx = db.transaction(STATE_STORE, "readonly");
  const store = tx.objectStore(STATE_STORE);
  return requestToPromise(store.get("current"));
}

export async function loadState(accountId = ANONYMOUS) {
  try {
    const record = await getStateRecord(accountId);
    if (record && record.data && Array.isArray(record.data.boards)) {
      return record.data;
    }
  } catch (error) {
    console.warn("Kanso: no se pudo leer IndexedDB, probando respaldo local.", error);
  }
  return loadFallback(accountId);
}

export async function saveState(state, accountId = ANONYMOUS) {
  try {
    const db = await openDB(accountId);
    const tx = db.transaction(STATE_STORE, "readwrite");
    tx.objectStore(STATE_STORE).put({
      id: "current",
      data: state,
      updatedAt: Date.now(),
    });
    await new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("Transacción abortada"));
    });
    saveEmergency(state, accountId);
    return true;
  } catch (error) {
    console.warn("Kanso: fallo IndexedDB, guardando en localStorage.", error);
    return saveFallback(state, accountId);
  }
}

export async function backupState(state, reason = "manual", accountId = ANONYMOUS) {
  try {
    const db = await openDB(accountId);
    const tx = db.transaction(BACKUP_STORE, "readwrite");
    tx.objectStore(BACKUP_STORE).add({
      data: state,
      createdAt: Date.now(),
      reason,
    });
    await new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("Backup abortado"));
    });
    await pruneBackups(accountId);
    return true;
  } catch (error) {
    console.warn("Kanso: no se pudo crear el backup.", error);
    return false;
  }
}

async function pruneBackups(accountId) {
  try {
    const db = await openDB(accountId);
    const tx = db.transaction(BACKUP_STORE, "readwrite");
    const store = tx.objectStore(BACKUP_STORE);
    const keys = await requestToPromise(store.getAllKeys());
    const remove = keys.slice(0, Math.max(0, keys.length - MAX_BACKUPS));
    for (const key of remove) store.delete(key);
  } catch {
    /* el backup es best-effort */
  }
}

export async function listBackups(accountId = ANONYMOUS) {
  try {
    const db = await openDB(accountId);
    const tx = db.transaction(BACKUP_STORE, "readonly");
    const store = tx.objectStore(BACKUP_STORE);
    const all = await requestToPromise(store.getAll());
    return all
      .map((record) => ({
        id: record.id,
        createdAt: record.createdAt,
        reason: record.reason || "auto",
        boards: Array.isArray(record.data?.boards) ? record.data.boards.length : 0,
      }))
      .sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return [];
  }
}

export async function readBackups(accountId = ANONYMOUS) {
  try {
    const db = await openDB(accountId);
    const tx = db.transaction(BACKUP_STORE, "readonly");
    const store = tx.objectStore(BACKUP_STORE);
    const all = await requestToPromise(store.getAll());
    return all
      .map((record) => ({
        id: record.id,
        createdAt: record.createdAt,
        reason: record.reason || "auto",
        data: record.data,
      }))
      .sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return [];
  }
}

export async function restoreBackup(id, accountId = ANONYMOUS) {
  try {
    const db = await openDB(accountId);
    const tx = db.transaction(BACKUP_STORE, "readonly");
    const store = tx.objectStore(BACKUP_STORE);
    const record = await requestToPromise(store.get(Number(id)));
    if (record && record.data && Array.isArray(record.data.boards)) {
      return record.data;
    }
  } catch (error) {
    console.warn("Kanso: no se pudo restaurar el backup.", error);
  }
  return null;
}

export function saveEmergency(state, accountId = ANONYMOUS) {
  try {
    localStorage.setItem(storageKey(LS_EMERGENCY, accountId), JSON.stringify(state));
  } catch {
    /* cuota llena: no bloquear la app */
  }
}

export function loadFallback(accountId = ANONYMOUS) {
  for (const base of [LS_STATE, LS_EMERGENCY]) {
    try {
      const raw = localStorage.getItem(storageKey(base, accountId));
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.boards)) return parsed;
    } catch {
      /* ignorar y probar el siguiente */
    }
  }
  return null;
}

function saveFallback(state, accountId) {
  try {
    localStorage.setItem(storageKey(LS_STATE, accountId), JSON.stringify(state));
    saveEmergency(state, accountId);
    return true;
  } catch {
    return false;
  }
}

export async function listOutbox(accountId = ANONYMOUS) {
  try {
    const db = await openDB(accountId);
    const tx = db.transaction(OUTBOX_STORE, "readonly");
    const store = tx.objectStore(OUTBOX_STORE);
    const records = await requestToPromise(store.getAll());
    return records.map((record) => record.op).filter(Boolean);
  } catch {
    return loadOutboxFallback(accountId);
  }
}

export async function putOutbox(op, accountId = ANONYMOUS) {
  if (!op?.key) return false;
  try {
    const db = await openDB(accountId);
    const tx = db.transaction(OUTBOX_STORE, "readwrite");
    tx.objectStore(OUTBOX_STORE).put({
      key: op.key,
      op,
      updatedAt: Date.now(),
    });
    await new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("Outbox abortado"));
    });
    return true;
  } catch {
    return saveOutboxFallback(op, accountId);
  }
}

export async function deleteOutbox(key, accountId = ANONYMOUS) {
  try {
    const db = await openDB(accountId);
    const tx = db.transaction(OUTBOX_STORE, "readwrite");
    tx.objectStore(OUTBOX_STORE).delete(key);
    await new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("Outbox abortado"));
    });
    return true;
  } catch {
    return deleteOutboxFallback(key, accountId);
  }
}

export async function clearOutbox(accountId = ANONYMOUS) {
  try {
    localStorage.removeItem(storageKey(LS_OUTBOX, accountId));
  } catch {
    /* ignorar */
  }
  try {
    const db = await openDB(accountId);
    const tx = db.transaction(OUTBOX_STORE, "readwrite");
    tx.objectStore(OUTBOX_STORE).clear();
    await new Promise((resolve) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    /* ignorar */
  }
}

function loadOutboxFallback(accountId) {
  try {
    const raw = localStorage.getItem(storageKey(LS_OUTBOX, accountId));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveOutboxFallback(op, accountId) {
  try {
    const records = loadOutboxFallback(accountId);
    const next = records.filter((record) => record.key !== op.key);
    next.push(op);
    localStorage.setItem(storageKey(LS_OUTBOX, accountId), JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

function deleteOutboxFallback(key, accountId) {
  try {
    const next = loadOutboxFallback(accountId).filter((record) => record.key !== key);
    localStorage.setItem(storageKey(LS_OUTBOX, accountId), JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

export async function clearAllData(accountId = ANONYMOUS) {
  try {
    localStorage.removeItem(storageKey(LS_STATE, accountId));
    localStorage.removeItem(storageKey(LS_EMERGENCY, accountId));
    localStorage.removeItem(storageKey(LS_OUTBOX, accountId));
  } catch {
    /* ignorar */
  }
  try {
    const name = dbNameForAccount(accountId);
    const db = await openDB(accountId);
    db.close();
    dbPromises.delete(name);
    await new Promise((resolve) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    });
  } catch {
    /* ignorar */
  }
}

export function createAccountPersistence(accountId = ANONYMOUS) {
  const id = accountKey(accountId);
  return {
    accountId: id,
    loadState: () => loadState(id),
    saveState: (state) => saveState(state, id),
    backupState: (state, reason) => backupState(state, reason, id),
    saveEmergency: (state) => saveEmergency(state, id),
    listBackups: () => listBackups(id),
    readBackups: () => readBackups(id),
    restoreBackup: (backupId) => restoreBackup(backupId, id),
    listOutbox: () => listOutbox(id),
    putOutbox: (op) => putOutbox(op, id),
    deleteOutbox: (key) => deleteOutbox(key, id),
    clearOutbox: () => clearOutbox(id),
    clearAllData: () => clearAllData(id),
  };
}
