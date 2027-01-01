#!/usr/bin/env node
/**
 * Emit CJS-flavoured declarations next to the ESM ones: for every
 * dist/*.d.ts write dist/*.d.cts with relative ".js" specifiers rewritten
 * to ".cjs", so a CommonJS consumer under node16/nodenext module resolution
 * gets types that match dist/index.cjs instead of the ESM declarations.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const dist = resolve(dirname(fileURLToPath(import.meta.url)), "..", "dist");
let count = 0;
// Walk recursively so a future src/ subdirectory cannot silently ship
// without CJS declarations; rewrite static and dynamic relative imports.
for (const entry of readdirSync(dist, { recursive: true })) {
  const file = String(entry);
  if (!file.endsWith(".d.ts")) continue;
  const source = readFileSync(join(dist, file), "utf8");
  const rewritten = source.replace(
    /((?:from\s+|import\s*\(\s*)["'])(\.{1,2}\/[^"']+)\.js(["'])/g,
    "$1$2.cjs$3",
  );
  writeFileSync(join(dist, file.replace(/\.d\.ts$/, ".d.cts")), rewritten);
  count += 1;
}
if (count === 0) {
  console.error("no dist/*.d.ts found; run tsc -p tsconfig.build.json first");
  process.exit(1);
}
console.log(`wrote ${count} dist/*.d.cts declaration files`);
