// Cliente mínimo de Supabase Auth + PostgREST para Kanso.
//
// No usa supabase-js ni service_role. Solo anon/publishable key + RLS.
// El token de sesión se guarda en localStorage; la app puede seguir usando su
// IndexedDB local si la red falla.

import {
  SUPABASE_ANON_KEY,
  SUPABASE_URL,
  supabaseConfigured,
} from "./config.js";

export const SESSION_KEY = "kanso:supabase:session:v1";

export class AuthError extends Error {
  constructor(message, { status = 0, code = "" } = {}) {
    super(message);
    this.name = "AuthError";
    this.status = status;
    this.code = code;
  }
}

export class NotConfiguredError extends AuthError {
  constructor() {
    super("Supabase no está configurado en esta instalación.", {
      code: "not_configured",
    });
  }
}

function requireConfigured() {
  if (!supabaseConfigured()) throw new NotConfiguredError();
}

function readSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.access_token || !parsed?.user?.id) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeSession(session) {
  try {
    if (!session) {
      localStorage.removeItem(SESSION_KEY);
      return true;
    }
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    return true;
  } catch {
    return false;
  }
}

export function clearSession() {
  return writeSession(null);
}

export function getSession() {
  return readSession();
}

export function isConfigured() {
  return supabaseConfigured();
}

function normalizeSession(payload, previous = null) {
  if (!payload?.access_token || !payload?.user) return null;
  const expiresIn = Number(payload.expires_in || 3600);
  return {
    access_token: payload.access_token,
    refresh_token: payload.refresh_token || previous?.refresh_token || "",
    token_type: payload.token_type || "bearer",
    expires_in: expiresIn,
    expires_at: Date.now() + expiresIn * 1000,
    user: payload.user,
  };
}

async function parseResponse(response) {
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { message: text };
    }
  }
  if (!response.ok) {
    throw new AuthError(
      data?.msg ||
        data?.message ||
        data?.error_description ||
        data?.error ||
        `Supabase respondió ${response.status}`,
      { status: response.status, code: data?.code || data?.error_code || "" },
    );
  }
  return data;
}

async function request(path, { method = "GET", body, token, headers = {} } = {}) {
  requireConfigured();
  const response = await fetch(`${SUPABASE_URL}${path}`, {
    method,
    headers: {
      apikey: SUPABASE_ANON_KEY,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return parseResponse(response);
}

export async function signUp({ email, password, displayName }) {
  requireConfigured();
  const data = await request("/auth/v1/signup", {
    method: "POST",
    body: {
      email: String(email || "").trim(),
      password: String(password || ""),
      data: { display_name: String(displayName || "").trim() },
    },
  });
  const sessionData = data?.session
    ? { ...data.session, user: data.user || data.session.user }
    : data;
  const session = normalizeSession(sessionData);
  if (session) {
    if (!writeSession(session)) {
      throw new AuthError("No se pudo guardar la sesión local.");
    }
    return { session, needsConfirmation: false };
  }
  return {
    session: null,
    needsConfirmation: true,
    user: data?.user || (data?.id ? data : null),
  };
}

export async function signIn({ email, password }) {
  requireConfigured();
  const data = await request("/auth/v1/token?grant_type=password", {
    method: "POST",
    body: {
      email: String(email || "").trim(),
      password: String(password || ""),
    },
  });
  const session = normalizeSession(data);
  if (!session) throw new AuthError("Supabase no devolvió una sesión válida.");
  if (!writeSession(session)) {
    throw new AuthError("No se pudo guardar la sesión local.");
  }
  return session;
}

export async function refreshSession(session = readSession()) {
  requireConfigured();
  if (!session?.refresh_token) return null;
  const data = await request("/auth/v1/token?grant_type=refresh_token", {
    method: "POST",
    body: { refresh_token: session.refresh_token },
  });
  const next = normalizeSession(data, session);
  if (!next) return null;
  if (!writeSession(next)) {
    throw new AuthError("No se pudo guardar la sesión renovada.");
  }
  return next;
}

export async function signOut(session = readSession()) {
  const token = session?.access_token;
  try {
    if (token) {
      await request("/auth/v1/logout", { method: "POST", token });
    }
  } catch {
    // Aunque falle la red, cerramos la sesión local.
  } finally {
    clearSession();
  }
  return true;
}

export async function restoreSession() {
  const session = readSession();
  if (!session) return null;
  const expiresAt = Number(session.expires_at || 0);
  const needsRefresh = expiresAt > 0 && expiresAt < Date.now() + 30_000;
  if (!needsRefresh) return session;
  try {
    return (await refreshSession(session)) || session;
  } catch (error) {
    // Sin red o refresh revocado: devolvemos la sesión cacheada para que la
    // cuenta local siga disponible offline; las llamadas cloud fallarán.
    return { ...session, offline: true, refreshError: error.message };
  }
}

export async function getProfile(session = readSession()) {
  if (!session?.user?.id) return null;
  const rows = await request(
    `/rest/v1/profiles?select=id,display_name,avatar_color,locale&id=eq.${encodeURIComponent(session.user.id)}`,
    { token: session.access_token },
  );
  return Array.isArray(rows) ? rows[0] || null : rows;
}

export async function getWorkspaces(session = readSession()) {
  if (!session?.user?.id) return [];
  const rows = await request(
    "/rest/v1/workspaces?select=id,name,plan,owner_id,created_at&order=created_at.asc",
    { token: session.access_token },
  );
  return Array.isArray(rows) ? rows : [];
}

export async function loadAccountContext(session = readSession()) {
  if (!session?.user?.id) return null;
  const [profile, workspaces] = await Promise.all([
    getProfile(session).catch(() => null),
    getWorkspaces(session).catch(() => []),
  ]);
  return {
    profile,
    workspaces,
  };
}

export { request as supabaseRequest };
