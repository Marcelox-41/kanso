import { cpSync, existsSync, mkdirSync, rmSync, unlinkSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const dist = join(root, "dist");

rmSync(dist, { recursive: true, force: true });
mkdirSync(join(dist, "js"), { recursive: true });
mkdirSync(join(dist, "assets"), { recursive: true });

for (const file of [
  "index.html",
  "styles.css",
  "manifest.webmanifest",
  "sw.js",
]) {
  cpSync(join(root, file), join(dist, file));
}

cpSync(join(root, "assets"), join(dist, "assets"), { recursive: true });
cpSync(join(root, "js"), join(dist, "js"), { recursive: true });

// El seed es un fixture de tests; no debe publicarse en producción.
const seed = join(dist, "js", "seed.js");
if (existsSync(seed)) unlinkSync(seed);

console.log("BUILD PASS: dist/ generado sin tests, backups, docs ni seed.js.");
