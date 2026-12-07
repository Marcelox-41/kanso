import { readdirSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, relative } from "node:path";

const root = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const targets = [];

function walk(dir) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    const stat = statSync(path);
    if (stat.isDirectory()) {
      if (["node_modules", "dist", "backups", ".git"].includes(entry)) continue;
      walk(path);
    } else if (/\.(m?js)$/.test(entry)) {
      targets.push(path);
    }
  }
}

walk(join(root, "js"));
walk(join(root, "scripts"));
walk(join(root, "tests"));
targets.push(join(root, "server.js"), join(root, "sw.js"));

let failed = 0;
for (const file of targets) {
  const result = spawnSync(process.execPath, ["--check", file], {
    encoding: "utf8",
  });
  if (result.status !== 0) {
    failed += 1;
    console.error(`LINT FAIL ${relative(root, file)}`);
    console.error(result.stderr.trim());
  }
}

if (failed > 0) {
  process.exitCode = 1;
} else {
  console.log(`LINT PASS: ${targets.length} archivos JavaScript verificados.`);
}
