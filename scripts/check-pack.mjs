#!/usr/bin/env node
/**
 * Verify the npm tarball shape before publish: run `npm pack --dry-run --json`
 * and fail if required files are missing, forbidden files sneak in, or the
 * package metadata is not publish-ready. No network, no publish.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));

const fail = (msg) => {
  console.error(`pack:check failed: ${msg}`);
  process.exit(1);
};

// Metadata that must hold for a first public publish.
if (pkg.name !== "@plucolabs/pluco-sdk") fail(`unexpected package name ${pkg.name}`);
if (!/^\d+\.\d+\.\d+$/.test(pkg.version)) fail(`version ${pkg.version} is not plain semver`);
if (pkg.private) fail("package.json has private: true");
if (pkg.publishConfig?.access !== "public") fail("publishConfig.access must be public for a scoped package");
if (pkg.publishConfig?.provenance) {
  fail("publishConfig.provenance breaks a first manual publish; enable it in the release workflow instead");
}
if (pkg.dependencies && Object.keys(pkg.dependencies).length > 0) {
  fail("runtime dependencies must stay empty (viem is a peer dependency)");
}
if (!pkg.peerDependencies?.viem) fail("viem peer dependency missing");
if (!pkg.license || !pkg.repository?.url || !pkg.homepage || !pkg.bugs?.url) {
  fail("license/repository/homepage/bugs metadata incomplete");
}
if (pkg.sideEffects !== false) fail("sideEffects must stay false for tree-shaking");
if (!pkg.engines?.node) fail("engines.node missing");
// main/module/types and the exports map must agree, or CJS/ESM consumers
// resolve different entry points (and different declaration flavours).
const dot = pkg.exports?.["."];
if (
  pkg.main !== dot?.require?.default ||
  pkg.module !== dot?.import?.default ||
  pkg.types !== dot?.import?.types ||
  !dot?.require?.types?.endsWith(".d.cts")
) {
  fail("main/module/types disagree with the exports map");
}

let out;
try {
  out = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
} catch (err) {
  fail(`npm pack --dry-run failed: ${err.stderr?.toString() || err.message}`);
}
// `prepare` build output precedes the JSON on stdout; parse from the first "[".
const jsonStart = out.indexOf("\n[");
if (jsonStart === -1) fail("npm pack produced no JSON file list");
const [pack] = JSON.parse(out.slice(jsonStart + 1));
if (!pack?.files) fail("npm pack returned no file list");
const files = pack.files.map((f) => f.path);

const required = [
  "package.json",
  "README.md",
  "CHANGELOG.md",
  "LICENSE",
  "dist/index.js",
  "dist/index.cjs",
  "dist/index.d.ts",
  "dist/index.d.cts",
  "src/index.ts",
  "src/storefront.ts",
];
for (const file of required) {
  if (!files.includes(file)) fail(`tarball is missing ${file} (run npm run build first)`);
}

const forbidden = [
  /^test\//,
  /^scripts\//,
  /^examples\//,
  /^\.github\//,
  /node_modules/,
  /\.tgz$/,
  /^\.env/,
  /^coverage\//,
  /\.tmp$/,
];
for (const file of files) {
  if (forbidden.some((re) => re.test(file))) fail(`tarball must not contain ${file}`);
}

// Every exports target must actually be in the tarball, and every ESM
// declaration needs its CJS twin (copy-dcts) with no ESM ".js" specifiers
// left in it, or a node16/nodenext CJS consumer gets broken types.
for (const target of [dot.import.types, dot.import.default, dot.require.types, dot.require.default]) {
  if (!files.includes(target.replace(/^\.\//, ""))) fail(`exports target ${target} is not in the tarball`);
}
for (const file of files.filter((f) => f.startsWith("dist/") && f.endsWith(".d.ts"))) {
  const twin = file.replace(/\.d\.ts$/, ".d.cts");
  if (!files.includes(twin)) fail(`tarball is missing ${twin} (CJS types for ${file})`);
  const cjsTypes = readFileSync(resolve(root, twin), "utf8");
  if (/(?:from\s+|import\s*\(\s*)["']\.\/[^"']+\.js["']/.test(cjsTypes)) {
    fail(`${twin} still contains an ESM ".js" specifier`);
  }
}

if (pack.name !== pkg.name || pack.version !== pkg.version) {
  fail(`tarball identity ${pack.name}@${pack.version} != package.json ${pkg.name}@${pkg.version}`);
}

console.log(
  `pack:check ok: ${pack.name}@${pack.version}, ${files.length} files, ${(pack.size / 1024).toFixed(1)} kB tarball, ${(pack.unpackedSize / 1024).toFixed(1)} kB unpacked`,
);
