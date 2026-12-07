import test from "node:test";
import assert from "node:assert/strict";

const memory = new Map();
globalThis.localStorage = {
  getItem: (key) => (memory.has(key) ? memory.get(key) : null),
  setItem: (key, value) => memory.set(key, String(value)),
  removeItem: (key) => memory.delete(key),
};
globalThis.window = {
  __KANSO_SUPABASE__: {
    url: "https://demo.supabase.co",
    anonKey: "anon-public-key",
  },
};

const auth = await import("../js/auth.js");

function sessionPayload(overrides = {}) {
  return {
    access_token: "access-1",
    refresh_token: "refresh-1",
    token_type: "bearer",
    expires_in: 3600,
    user: { id: "user-a", email: "a@example.com" },
    ...overrides,
  };
}

test("login guarda sesión y usa solo anon key + bearer", async () => {
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify(sessionPayload()), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  const session = await auth.signIn({
    email: "a@example.com",
    password: "secret123",
  });
  assert.equal(session.user.id, "user-a");
  assert.equal(auth.getSession().access_token, "access-1");
  assert.match(calls[0].url, /\/auth\/v1\/token\?grant_type=password$/);
  assert.equal(calls[0].options.headers.apikey, "anon-public-key");
  assert.equal(calls[0].options.headers.Authorization, undefined);
  assert.equal(
    JSON.stringify(calls[0].options.headers).includes("service_role"),
    false,
  );
});

test("restoreSession renueva un token próximo a expirar", async () => {
  const stored = JSON.parse(memory.get(auth.SESSION_KEY));
  stored.expires_at = Date.now() - 1000;
  memory.set(auth.SESSION_KEY, JSON.stringify(stored));

  let refreshed = false;
  globalThis.fetch = async (url) => {
    refreshed = url.includes("grant_type=refresh_token");
    return new Response(JSON.stringify(sessionPayload({ access_token: "access-2" })), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  const session = await auth.restoreSession();
  assert.equal(refreshed, true);
  assert.equal(session.access_token, "access-2");
  assert.equal(auth.getSession().access_token, "access-2");
});

test("restoreSession conserva la sesión cacheada si no hay red", async () => {
  const stored = JSON.parse(memory.get(auth.SESSION_KEY));
  stored.expires_at = Date.now() - 1000;
  memory.set(auth.SESSION_KEY, JSON.stringify(stored));

  globalThis.fetch = async () => {
    throw new Error("offline");
  };
  const session = await auth.restoreSession();
  assert.equal(session.user.id, "user-a");
  assert.equal(session.offline, true);
});

test("logout limpia la sesión local aunque falle la red", async () => {
  globalThis.fetch = async () => {
    throw new Error("offline");
  };
  await auth.signOut(auth.getSession());
  assert.equal(auth.getSession(), null);
});

test("signup sin sesión indica confirmación por email", async () => {
  memory.clear();
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ user: { id: "user-b", email: "b@example.com" } }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  const result = await auth.signUp({
    email: "b@example.com",
    password: "secret123",
    displayName: "B",
  });
  assert.equal(result.needsConfirmation, true);
  assert.equal(auth.getSession(), null);
});

test("getWorkspaces consulta PostgREST con RLS y sin service_role", async () => {
  let captured = null;
  globalThis.fetch = async (url, options) => {
    captured = { url, options };
    return new Response(JSON.stringify([{ id: "ws-a", name: "A" }]), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  memory.set(auth.SESSION_KEY, JSON.stringify(sessionPayload()));
  const rows = await auth.getWorkspaces(auth.getSession());
  assert.equal(rows[0].name, "A");
  assert.match(captured.url, /\/rest\/v1\/workspaces\?/);
  assert.equal(captured.options.headers.apikey, "anon-public-key");
  assert.equal(captured.options.headers.Authorization, "Bearer access-1");
  assert.equal(JSON.stringify(captured.options.headers).includes("service_role"), false);
});
