// Servidor Supabase falso para pruebas locales de la UI de autenticación.
// No es una prueba de RLS real; para RLS usa tests/supabase-rls.mjs con un
// proyecto Supabase desechable.

import http from "node:http";

function json(res, status, data, extra = {}) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    ...extra,
  });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        resolve({});
      }
    });
  });
}

export async function startMockSupabase() {
  const usersByEmail = new Map();
  const usersById = new Map();
  const sessions = new Map();
  const profiles = new Map();
  const workspaces = new Map();
  const members = new Map();
  let sequence = 0;

  const issueSession = (user) => {
    sequence += 1;
    const access = `access-${user.id}-${sequence}`;
    const refresh = `refresh-${user.id}-${sequence}`;
    sessions.set(access, user);
    sessions.set(refresh, user);
    return {
      access_token: access,
      refresh_token: refresh,
      token_type: "bearer",
      expires_in: 3600,
      user: {
        id: user.id,
        email: user.email,
        user_metadata: { display_name: user.displayName },
      },
    };
  };

  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin || "*";
    const cors = {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "authorization,apikey,content-type,accept",
    };
    if (req.method === "OPTIONS") {
      res.writeHead(204, cors);
      res.end();
      return;
    }

    const url = new URL(req.url, "http://mock.local");
    const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    const user = sessions.get(token) || null;

    try {
      if (url.pathname === "/auth/v1/signup" && req.method === "POST") {
        const body = await readBody(req);
        if (usersByEmail.has(body.email)) {
          json(res, 400, { msg: "User already registered" }, cors);
          return;
        }
        const id = `user-${usersByEmail.size + 1}`;
        const displayName =
          body.data?.display_name || String(body.email || "").split("@")[0];
        const newUser = {
          id,
          email: body.email,
          password: body.password,
          displayName,
        };
        usersByEmail.set(body.email, newUser);
        usersById.set(id, newUser);
        profiles.set(id, { id, display_name: displayName, locale: "es" });
        const workspaceId = `ws-${id}`;
        workspaces.set(workspaceId, {
          id: workspaceId,
          name: `${displayName} — Espacio`,
          owner_id: id,
          plan: "free",
          created_at: new Date().toISOString(),
        });
        members.set(`${workspaceId}:${id}`, {
          id: `member-${id}`,
          workspace_id: workspaceId,
          user_id: id,
          role: "owner",
          status: "active",
        });
        json(res, 200, issueSession(newUser), cors);
        return;
      }

      if (url.pathname === "/auth/v1/token" && req.method === "POST") {
        const body = await readBody(req);
        if (url.searchParams.get("grant_type") === "refresh_token") {
          const refreshedUser = sessions.get(body.refresh_token);
          if (!refreshedUser) {
            json(res, 400, { msg: "Invalid refresh token" }, cors);
            return;
          }
          json(res, 200, issueSession(refreshedUser), cors);
          return;
        }
        const found = usersByEmail.get(String(body.email || "").trim());
        if (!found || found.password !== body.password) {
          json(res, 400, { msg: "Invalid login credentials" }, cors);
          return;
        }
        json(res, 200, issueSession(found), cors);
        return;
      }

      if (url.pathname === "/auth/v1/logout" && req.method === "POST") {
        sessions.delete(token);
        res.writeHead(204, cors);
        res.end();
        return;
      }

      if (url.pathname === "/rest/v1/profiles" && req.method === "GET") {
        if (!user) {
          json(res, 401, { message: "JWT required" }, cors);
          return;
        }
        const requested = url.searchParams.get("id")?.replace(/^eq\./, "");
        const profile = profiles.get(user.id);
        const rows =
          profile && (!requested || requested === user.id) ? [profile] : [];
        json(res, 200, rows, cors);
        return;
      }

      if (url.pathname === "/rest/v1/workspaces" && req.method === "GET") {
        if (!user) {
          json(res, 401, { message: "JWT required" }, cors);
          return;
        }
        const requested = url.searchParams.get("id")?.replace(/^eq\./, "");
        const rows = [...workspaces.values()].filter(
          (workspace) =>
            workspace.owner_id === user.id &&
            (!requested || workspace.id === requested),
        );
        json(res, 200, rows, cors);
        return;
      }

      if (url.pathname === "/rest/v1/workspace_members" && req.method === "GET") {
        if (!user) {
          json(res, 401, { message: "JWT required" }, cors);
          return;
        }
        const workspaceId = url.searchParams
          .get("workspace_id")
          ?.replace(/^eq\./, "");
        const rows = [...members.values()].filter(
          (member) =>
            member.user_id === user.id &&
            (!workspaceId || member.workspace_id === workspaceId),
        );
        json(res, 200, rows, cors);
        return;
      }

      json(res, 404, { message: "Not found" }, cors);
    } catch (error) {
      json(res, 500, { message: error.message }, cors);
    }
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      }),
  };
}
