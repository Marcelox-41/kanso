import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startMockSupabase } from "./mock-supabase.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), "kanso-auth-e2e-"));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
  });
}

async function waitFor(url, timeout = 10000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      const response = await fetch(url);
      if (response.ok) return response;
    } catch {
      /* reintentar */
    }
    await sleep(200);
  }
  throw new Error(`Timeout esperando ${url}`);
}

async function waitForDevTools(profile) {
  const file = path.join(profile, "DevToolsActivePort");
  const started = Date.now();
  while (Date.now() - started < 10000) {
    if (fs.existsSync(file)) {
      const port = Number(fs.readFileSync(file, "utf8").trim().split("\n")[0]);
      if (Number.isInteger(port) && port > 0) return port;
    }
    await sleep(150);
  }
  throw new Error("Timeout esperando DevToolsActivePort");
}

function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  ].filter(Boolean);
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

const browserPath = findBrowser();
if (!browserPath) {
  console.log("SKIP: no se encontró Chrome/Edge.");
  process.exit(0);
}

const appPort = await freePort();
const appServer = spawn(process.execPath, ["server.js"], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(appPort) },
  stdio: "ignore",
});
const mock = await startMockSupabase();
let browser = null;
let ws = null;

async function shutdown() {
  try {
    ws?.close();
  } catch {
    /* ignorar */
  }
  if (browser && !browser.killed) {
    browser.kill();
    if (process.platform === "win32") {
      spawn("taskkill", ["/PID", String(browser.pid), "/T", "/F"], {
        stdio: "ignore",
      });
    }
  }
  if (!appServer.killed) {
    appServer.kill();
    if (process.platform === "win32") {
      spawn("taskkill", ["/PID", String(appServer.pid), "/T", "/F"], {
        stdio: "ignore",
      });
    }
  }
  await mock.close();
  await sleep(300);
  try {
    fs.rmSync(PROFILE, { recursive: true, force: true });
  } catch {
    /* ignorar */
  }
}

try {
  await waitFor(`http://127.0.0.1:${appPort}/`);
  browser = spawn(
    browserPath,
    [
      "--headless=new",
      "--disable-gpu",
      "--disable-extensions",
      "--no-first-run",
      "--remote-debugging-port=0",
      `--user-data-dir=${PROFILE}`,
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  const debugPort = await waitForDevTools(PROFILE);
  await waitFor(`http://127.0.0.1:${debugPort}/json/list`);
  const targets = await (
    await fetch(`http://127.0.0.1:${debugPort}/json/list`)
  ).json();
  const target = targets.find((item) => item.type === "page");
  ws = new WebSocket(target.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const messageId = ++id;
      pending.set(messageId, { resolve, reject });
      ws.send(JSON.stringify({ id: messageId, method, params }));
    });
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const entry = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) entry.reject(message.error);
      else entry.resolve(message.result);
    }
    if (message.method === "Runtime.exceptionThrown") {
      console.log(
        "PAGE EXCEPTION",
        message.params.exceptionDetails.exception?.description ||
          message.params.exceptionDetails.text,
      );
    }
  };
  await new Promise((resolve) => {
    ws.onopen = resolve;
  });
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `window.__KANSO_SUPABASE__ = ${JSON.stringify({
      url: mock.url,
      anonKey: "anon-test",
    })};`,
  });
  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      throw new Error(
        result.exceptionDetails.exception?.description ||
          result.exceptionDetails.text,
      );
    }
    return result.result?.value;
  };
  const openSettings = async () => {
    await evaluate("document.querySelector('[data-action=\"open-settings\"]').click()");
    await sleep(500);
  };
  const closeSettings = async () => {
    await evaluate(
      "document.querySelector('.modal [data-action=\"close-settings\"]')?.click()",
    );
    await sleep(300);
  };
  const fillAuth = async ({ email, password, name, register }) => {
    await openSettings();
    await evaluate(
      `document.querySelector('[data-action="open-auth"][data-mode="${register ? "register" : "login"}"]').click()`,
    );
    await sleep(350);
    await evaluate(`(() => {
      const set = (selector, value) => {
        const input = document.querySelector(selector);
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      };
      set('#auth-email', ${JSON.stringify(email)});
      set('#auth-password', ${JSON.stringify(password)});
      ${register ? `set('#auth-name', ${JSON.stringify(name)});` : ""}
      document.querySelector('[data-action="auth-submit"]').click();
    })()`);
    await sleep(3000);
  };
  const accountText = async () => {
    await openSettings();
    return evaluate("document.querySelector('.account-box')?.innerText || ''");
  };
  const boardNames = () =>
    evaluate(
      "[...document.querySelectorAll('[data-action=\"select-board\"] .label')].map((el) => el.textContent)",
    );

  await send("Page.navigate", { url: `http://127.0.0.1:${appPort}/` });
  await sleep(2800);

  await evaluate("document.querySelector('[data-action=\"open-new-board\"]').click()");
  await sleep(300);
  await evaluate(`(() => {
    const input = document.querySelector('#new-board-name');
    input.value = 'Board anónimo';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('[data-action="create-board"]').click();
  })()`);
  await sleep(800);
  assert.ok((await boardNames()).includes("Board anónimo"));

  await fillAuth({
    email: "a@example.com",
    password: "secreto-A1",
    name: "Cuenta A",
    register: true,
  });
  const accountA = await accountText();
  assert.match(accountA, /a@example.com/);

  await closeSettings();
  await evaluate("document.querySelector('[data-action=\"open-new-board\"]').click()");
  await sleep(300);
  await evaluate(`(() => {
    const input = document.querySelector('#new-board-name');
    input.value = 'Board de A';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('[data-action="create-board"]').click();
  })()`);
  await sleep(800);
  assert.ok((await boardNames()).includes("Board de A"));

  await openSettings();
  await evaluate("document.querySelector('[data-action=\"logout-auth\"]').click()");
  await sleep(3000);
  const anonymousBoards = await boardNames();
  assert.equal(anonymousBoards.includes("Board de A"), false);
  assert.ok(anonymousBoards.includes("Board anónimo"), "Se perdió la base anónima");
  await openSettings();
  assert.equal(
    await evaluate("document.querySelector('.account-box')?.innerText || ''"),
    "",
  );
  await closeSettings();

  await fillAuth({
    email: "b@example.com",
    password: "secreto-B1",
    name: "Cuenta B",
    register: true,
  });
  assert.equal((await boardNames()).includes("Board de A"), false);
  await openSettings();
  await evaluate("document.querySelector('[data-action=\"logout-auth\"]').click()");
  await sleep(3000);

  await fillAuth({
    email: "a@example.com",
    password: "secreto-A1",
    register: false,
  });
  assert.ok((await boardNames()).includes("Board de A"), "A no recuperó su tablero local");

  await send("Page.reload", { ignoreCache: true });
  await sleep(3000);
  const recovered = await accountText();
  assert.match(recovered, /a@example.com/, "La sesión no se recuperó tras reload");

  console.log(
    "AUTH E2E PASS: registro, login, logout, aislamiento A/B y recuperación de sesión.",
  );
} catch (error) {
  console.error("AUTH E2E FAIL:", error);
  process.exitCode = 1;
} finally {
  await shutdown();
}
