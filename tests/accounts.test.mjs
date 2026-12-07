import test from "node:test";
import assert from "node:assert/strict";
import { accountKey, dbNameForAccount } from "../js/db.js";

test("las cuentas usan bases IndexedDB distintas y preservan anonymous", () => {
  assert.equal(accountKey("anonymous"), "anonymous");
  assert.equal(dbNameForAccount("anonymous"), "kanso-db");
  assert.equal(dbNameForAccount("acct_a"), "kanso-db-acct_a");
  assert.equal(dbNameForAccount("acct_b"), "kanso-db-acct_b");
  assert.notEqual(dbNameForAccount("acct_a"), dbNameForAccount("acct_b"));
  assert.throws(() => dbNameForAccount("../invalida"), /accountId inválido/);
  assert.throws(() => dbNameForAccount(""), /accountId/);
});

test("el registro de cuentas locales mantiene anonymous y permite cambiar de cuenta", async () => {
  const memory = new Map();
  globalThis.localStorage = {
    getItem: (key) => (memory.has(key) ? memory.get(key) : null),
    setItem: (key, value) => memory.set(key, String(value)),
    removeItem: (key) => memory.delete(key),
  };

  const accounts = await import("../js/accounts.js");
  const initial = accounts.listLocalAccounts();
  assert.equal(initial.length, 1);
  assert.equal(initial[0].id, "anonymous");

  const a = accounts.createLocalAccount("Cuenta A");
  const b = accounts.createLocalAccount("Cuenta B");
  assert.notEqual(a.id, b.id);
  assert.equal(accounts.listLocalAccounts().length, 3);
  assert.equal(accounts.listLocalAccounts()[0].id, "anonymous");

  assert.equal(accounts.setActiveAccountId(a.id), true);
  assert.equal(accounts.getActiveAccountId(), a.id);
  assert.equal(accounts.setActiveAccountId(b.id), true);
  assert.equal(accounts.getActiveAccountId(), b.id);
  assert.equal(accounts.getAccountPersistence(a.id).accountId, a.id);
  assert.notEqual(
    accounts.getAccountPersistence(a.id).accountId,
    accounts.getAccountPersistence(b.id).accountId,
  );

  delete globalThis.localStorage;
});

test("no anuncia una cuenta local si no se pudo persistir el registro", async () => {
  globalThis.localStorage = {
    getItem: () => null,
    setItem: () => {
      throw new Error("quota");
    },
    removeItem: () => {},
  };
  const accounts = await import("../js/accounts.js");
  assert.equal(accounts.createLocalAccount("Sin espacio"), null);
  assert.equal(accounts.ensureLocalAccount("user-sin-espacio", "Sin espacio"), null);
  delete globalThis.localStorage;
});
