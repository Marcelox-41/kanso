import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), "kanso-e2e-"));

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

const SERVER_PORT = process.env.KANSO_E2E_PORT
  ? Number(process.env.KANSO_E2E_PORT)
  : await freePort();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

async function waitForDevTools(profile, timeout = 10000) {
  const file = path.join(profile, "DevToolsActivePort");
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (fs.existsSync(file)) {
      const contents = fs.readFileSync(file, "utf8").trim().split("\n");
      const port = Number(contents[0]);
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
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].filter(Boolean);
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

const browserPath = findBrowser();
if (!browserPath) {
  console.log("SKIP: no se encontró Chrome/Edge. Define CHROME_PATH para ejecutar el E2E.");
  process.exit(0);
}

const server = spawn(process.execPath, ["server.js"], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(SERVER_PORT) },
  stdio: "ignore",
});

let browser = null;
let ws = null;

async function shutdown() {
  try {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.close();
    }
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
  if (server && !server.killed) {
    server.kill();
    if (process.platform === "win32") {
      spawn("taskkill", ["/PID", String(server.pid), "/T", "/F"], {
        stdio: "ignore",
      });
    }
  }
  await sleep(400);
  try {
    fs.rmSync(PROFILE, { recursive: true, force: true });
  } catch {
    /* ignorar */
  }
}

try {
  await waitFor(`http://127.0.0.1:${SERVER_PORT}/`);
  const shell = await (await fetch(`http://127.0.0.1:${SERVER_PORT}/`)).text();
  assert.match(shell, /Kanso/, "El servidor de prueba no es Kanso");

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
  assert.ok(target?.webSocketDebuggerUrl, "No hay página depurable");

  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });

  let id = 0;
  const pending = new Map();
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.method === "Runtime.exceptionThrown") {
      console.error(
        "E2E browser exception:",
        message.params.exceptionDetails.exception?.description ||
          message.params.exceptionDetails.text,
      );
    }
    if (message.method === "Runtime.consoleAPICalled") {
      console.error(
        "E2E console:",
        message.params.type,
        message.params.args.map((arg) => arg.value || arg.description).join(" "),
      );
    }
    if (message.method === "Log.entryAdded") {
      console.error("E2E log:", message.params.entry.level, message.params.entry.text);
    }
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    }
  };

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const requestId = ++id;
      pending.set(requestId, { resolve, reject });
      ws.send(JSON.stringify({ id: requestId, method, params }));
    });

  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || "Error en evaluate");
    }
    return result.result?.value;
  };

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Log.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send("Page.navigate", { url: `http://127.0.0.1:${SERVER_PORT}/` });
  await sleep(1200);

  for (let attempt = 0; attempt < 24; attempt += 1) {
    if ((await evaluate("document.querySelectorAll('.empty-state').length")) > 0) break;
    await sleep(250);
  }
  assert.equal(await evaluate("document.querySelectorAll('.card').length"), 0);
  assert.equal(await evaluate("document.querySelectorAll('.side-members .avatar').length"), 0);
  assert.equal(await evaluate("document.querySelectorAll('.empty-state').length"), 1);

  await evaluate("document.querySelector('.empty-state [data-action=\"open-new-board\"]').click()");
  await sleep(300);
  await evaluate(`(() => {
    const input = document.querySelector('#new-board-name');
    input.value = 'Tablero E2E';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('[data-action="create-board"]').click();
  })()`);
  await sleep(900);
  assert.equal(
    await evaluate("document.querySelectorAll('.side-item[data-action=\"select-board\"]').length"),
    1,
  );

  await evaluate("document.querySelector('[data-action=\"open-members\"]').click()");
  await sleep(600);
  await evaluate(`(() => {
    const input = document.querySelector('#member-name');
    input.value = 'Miembro E2E';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('[data-action="add-member"]').click();
  })()`);
  await sleep(700);
  await evaluate("document.querySelector('[data-action=\"close-members\"]').click()");
  await sleep(400);

  await evaluate(
    "document.querySelector('[data-action=\"add-card\"][data-col]').click()",
  );
  await sleep(300);
  await evaluate(`(() => {
    const input = document.querySelector('#new-card-input');
    input.value = 'Tarjeta E2E';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('[data-action="create-card"]').click();
  })()`);
  await sleep(1000);
  assert.equal(await evaluate("document.querySelectorAll('.card').length"), 1);

  await evaluate("document.querySelector('[data-action=\"open-settings\"]').click()");
  await sleep(600);
  await evaluate(
    "document.querySelector('[data-action=\"set-language\"][data-lang=\"en\"]').click()",
  );
  await sleep(900);
  assert.match(
    await evaluate("document.querySelector('[data-action=\"open-add-menu\"]').innerText"),
    /Add/,
  );
  await evaluate("document.querySelector('.modal [data-action=\"close-settings\"]').click()");
  await sleep(400);

  await evaluate("document.querySelector('[data-action=\"open-members\"]').click()");
  await sleep(600);
  await evaluate(`(() => {
    const input = document.querySelector('#member-name');
    input.value = 'Test Member';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('[data-action="add-member"]').click();
  })()`);
  await sleep(900);
  assert.equal(await evaluate("document.querySelectorAll('.member-row').length"), 2);
  assert.match(
    await evaluate("document.querySelector('.member-list').innerText"),
    /Test Member/,
  );
  await evaluate("document.querySelector('[data-action=\"close-members\"]').click()");
  await sleep(400);

  await send("Page.reload", { ignoreCache: true });
  await sleep(2600);
  assert.equal(await evaluate("document.querySelectorAll('.card').length"), 1);
  assert.equal(await evaluate("document.documentElement.lang"), "en");
  assert.equal(await evaluate("document.querySelectorAll('.side-members .avatar').length"), 2);

  await evaluate("navigator.serviceWorker.ready.then(() => true)");
  await send("Network.enable");
  await send("Network.emulateNetworkConditions", {
    offline: true,
    latency: 0,
    downloadThroughput: 0,
    uploadThroughput: 0,
  });
  await send("Page.reload", { ignoreCache: false });
  await sleep(2200);
  assert.equal(await evaluate("document.querySelectorAll('.card').length"), 1);
  assert.match(await evaluate("document.body.innerText"), /Kanso|Mi espacio/);
  await send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });

  const isolation = await evaluate(`(async () => {
    const db = await import('./js/db.js');
    const make = (name) => ({
      schemaVersion: 4,
      boards: [{ id: 'board_' + name, name }],
      members: [],
      tags: [],
      workspaces: [],
      activeBoardId: 'board_' + name
    });
    await db.saveState(make('A'), 'acct_e2e_a');
    await db.saveState(make('B'), 'acct_e2e_b');
    await db.backupState(make('A-backup'), 'manual', 'acct_e2e_a');
    const accounts = await import('./js/accounts.js');
    accounts.ensureLocalAccount('acct_e2e_a', 'A');
    const { createAccountBackup, createAllAccountsBackup } = await import('./js/backup.js');
    const accountBackup = await createAccountBackup('acct_e2e_a');
    const allBackup = await createAllAccountsBackup();
    const backups = await db.listBackups('acct_e2e_a');
    const restored = await db.restoreBackup(backups[0]?.id, 'acct_e2e_a');
    const a = await db.loadState('acct_e2e_a');
    const b = await db.loadState('acct_e2e_b');
    await db.clearAllData('acct_e2e_a');
    await db.clearAllData('acct_e2e_b');
    return {
      a: a?.boards?.[0]?.name,
      b: b?.boards?.[0]?.name,
      restored: restored?.boards?.[0]?.name,
      backups: backups.length,
      backupVerified: accountBackup.verification.ok,
      backupBoards: accountBackup.counts.boards,
      allBackupVerified: allBackup.verification.ok,
      allBackupAccounts: allBackup.accounts.length
    };
  })()`);
  assert.deepEqual(isolation, {
    a: "A",
    b: "B",
    restored: "A-backup",
    backups: 1,
    backupVerified: true,
    backupBoards: 1,
    allBackupVerified: true,
    allBackupAccounts: 2,
  });

  console.log("E2E PASS: tablero, tarjeta, idioma, miembro, persistencia y aislamiento.");
} catch (error) {
  console.error("E2E FAIL:", error);
  process.exitCode = 1;
} finally {
  await shutdown();
}
