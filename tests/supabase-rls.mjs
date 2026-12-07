// Prueba de aislamiento RLS contra un proyecto Supabase real.
//
// Requisitos:
//   SUPABASE_URL=... SUPABASE_ANON_KEY=...
//   Proyecto de pruebas desechable y confirmación de email desactivada
//   (o usuarios ya confirmados). No usa service_role.
//
// Uso: node tests/supabase-rls.mjs

const url = String(process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const key = String(process.env.SUPABASE_ANON_KEY || "");

if (!url || !key) {
  console.log(
    "SKIP RLS: define SUPABASE_URL y SUPABASE_ANON_KEY para ejecutar contra un proyecto real.",
  );
  process.exit(0);
}

async function call(path, { method = "GET", body, token } = {}) {
  const response = await fetch(`${url}${path}`, {
    method,
    headers: {
      apikey: key,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
      Accept: "application/json",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: response.status, data };
}

async function signup(label) {
  const email = `kanso-rls-${label}-${Date.now()}@example.com`;
  const password = `Kanso-${Math.random().toString(36).slice(2)}-A1!`;
  const result = await call("/auth/v1/signup", {
    method: "POST",
    body: { email, password, data: { display_name: `RLS ${label}` } },
  });
  if (result.status >= 400) {
    throw new Error(`Signup ${label}: ${JSON.stringify(result.data)}`);
  }
  if (!result.data?.access_token) {
    throw new Error(
      "El proyecto requiere confirmación de email; no hay sesión para probar RLS. Desactívala en un proyecto de pruebas.",
    );
  }
  return { email, token: result.data.access_token, user: result.data.user };
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const a = await signup("a");
const b = await signup("b");

const aProfile = await call(
  `/rest/v1/profiles?select=id,display_name&id=eq.${encodeURIComponent(a.user.id)}`,
  { token: a.token },
);
assert(aProfile.status === 200 && aProfile.data.length === 1, "A no ve su perfil");

const bReadsA = await call(
  `/rest/v1/profiles?select=id,display_name&id=eq.${encodeURIComponent(a.user.id)}`,
  { token: b.token },
);
assert(
  bReadsA.status === 200 && bReadsA.data.length === 0,
  "B pudo leer el perfil de A",
);

const anonProfiles = await call(
  `/rest/v1/profiles?select=id,display_name&id=eq.${encodeURIComponent(a.user.id)}`,
);
assert(
  anonProfiles.status >= 400 || anonProfiles.data.length === 0,
  "Anónimo pudo leer perfiles",
);

const aWorkspaces = await call("/rest/v1/workspaces?select=id,name,owner_id", {
  token: a.token,
});
assert(
  aWorkspaces.status === 200 && aWorkspaces.data.length >= 1,
  "A no ve su workspace personal",
);
const aWorkspace = aWorkspaces.data[0];

const bReadsAWorkspace = await call(
  `/rest/v1/workspaces?select=id,name&id=eq.${encodeURIComponent(aWorkspace.id)}`,
  { token: b.token },
);
assert(
  bReadsAWorkspace.status === 200 && bReadsAWorkspace.data.length === 0,
  "B pudo leer el workspace de A",
);

const bReadsAMembers = await call(
  `/rest/v1/workspace_members?select=id,workspace_id,role&workspace_id=eq.${encodeURIComponent(aWorkspace.id)}`,
  { token: b.token },
);
assert(
  bReadsAMembers.status === 200 && bReadsAMembers.data.length === 0,
  "B pudo leer miembros de A",
);

const anonWorkspaces = await call("/rest/v1/workspaces?select=id,name");
assert(
  anonWorkspaces.status >= 400 || anonWorkspaces.data.length === 0,
  "Anónimo pudo leer workspaces",
);

console.log(
  JSON.stringify(
    {
      status: "PASS",
      aProfile: aProfile.data.length,
      bReadsAProfile: bReadsA.data.length,
      anonProfiles: anonProfiles.status >= 400 ? "denied" : anonProfiles.data.length,
      aWorkspaces: aWorkspaces.data.length,
      bReadsAWorkspace: bReadsAWorkspace.data.length,
      bReadsAMembers: bReadsAMembers.data.length,
      anonWorkspaces:
        anonWorkspaces.status >= 400 ? "denied" : anonWorkspaces.data.length,
    },
    null,
    2,
  ),
);
