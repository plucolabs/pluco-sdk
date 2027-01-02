#!/usr/bin/env node
/**
 * Regenerate src/abi.generated.ts from the unified pluco-core artifacts.
 *
 * Usage:
 *   node scripts/generate-abi.mjs [--check] [coreOutDir|storefrontArtifact]
 *
 * The core `out/` directory defaults to $PLUCO_CORE_OUT, then the directory
 * containing $PLUCO_CORE_ARTIFACT (legacy: .../out/PlucoStorefront.sol/
 * PlucoStorefront.json), then the sibling checkout ../pluco-core/out
 * (produce it with `forge build` in pluco-core). With --check nothing is
 * written and the exit code is 1 when the committed ABI has drifted.
 * Exit code 2 means an artifact is missing or is not the expected contract.
 *
 * Aligned to pluco-core 81006f9: all six contracts (storefront, marketplace,
 * collection, factory, registry, creator attestation) are generated, and the
 * 81006f9 surface is asserted (guarded buy, RangeReserved buyer, removed
 * marketplace errors, caps constants, collectionsPage, setNameCategory,
 * permissionless syncArtist, public CLAIM_TYPEHASH, storefront
 * contractURI/setContractURI, registry CollectionNameCategoryUpdated,
 * collection royaltyReceiver/royaltyBps) so a stale core build
 * cannot silently regenerate an old ABI.
 */
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const unknown = args.filter((a) => a.startsWith("-") && a !== "--check");
const positional = args.filter((a) => !a.startsWith("-"));
if (unknown.length > 0 || positional.length > 1) {
  console.error("Usage: node scripts/generate-abi.mjs [--check] [coreOutDir|storefrontArtifact]");
  process.exit(2);
}
const check = args.includes("--check");

function resolveOutDir() {
  const candidate =
    positional[0] ??
    process.env.PLUCO_CORE_OUT ??
    (process.env.PLUCO_CORE_ARTIFACT
      ? resolve(root, process.env.PLUCO_CORE_ARTIFACT, "..", "..")
      : "../pluco-core/out");
  const resolved = resolve(root, candidate);
  if (existsSync(resolved) && statSync(resolved).isFile()) return resolve(resolved, "..", "..");
  return resolved;
}
const outDir = resolveOutDir();

const CONTRACTS = [
  {
    name: "PlucoStorefront",
    exportName: "plucoStorefrontAbi",
    requiredFunctions: ["reserve", "mintOnPurchase", "invalidateVouchers", "withdraw", "hashVoucher", "royaltyInfo", "contractURI", "setContractURI", "renounceOwnership"],
    requiredErrors: ["NameTooLong", "SymbolTooLong", "TokenURITooLong", "RenounceDisabled", "BatchTooLarge", "ContractURITooLong"],
    requiredEvents: ["ContractURIUpdated"],
  },
  {
    name: "PlucoMarketplace",
    exportName: "plucoMarketplaceAbi",
    requiredFunctions: ["list", "buy", "cancel", "acceptOffer", "creditsOf", "renounceOwnership"],
    requiredErrors: ["PriceAboveMax", "PaymentTokenMismatch", "RenounceDisabled"],
    forbiddenErrors: ["InvalidInterfaceResponse", "RoyaltyQueryFailed"],
  },
  {
    name: "PlucoCollection",
    exportName: "plucoCollectionAbi",
    requiredFunctions: ["mint", "ownerMint", "ownerMintBatch", "MAX_NAME_LENGTH", "MAX_SYMBOL_LENGTH", "MAX_TOKEN_URI_LENGTH", "royaltyReceiver", "royaltyBps", "renounceOwnership"],
    requiredErrors: ["NameTooLong", "SymbolTooLong", "TokenURITooLong", "RenounceDisabled", "InvalidRoyaltyReceiver"],
  },
  {
    name: "PlucoFactory",
    exportName: "plucoFactoryAbi",
    requiredFunctions: ["create", "collectionCount", "collectionsPage", "collectionsByCreatorPage", "DEFAULT_MAX_PER_WALLET", "renounceOwnership"],
    requiredErrors: ["RenounceDisabled", "PageTooLarge"],
  },
  {
    name: "PlucoRegistry",
    exportName: "plucoRegistryAbi",
    requiredFunctions: ["register", "syncArtist", "setNameCategory", "setMetadataURI", "page", "renounceOwnership"],
    requiredErrors: ["NameTooLong", "CategoryTooLong", "MetadataURITooLong", "RenounceDisabled"],
    requiredEvents: ["CollectionNameCategoryUpdated"],
  },
  {
    name: "PlucoCreatorAttestation",
    exportName: "plucoCreatorAttestationAbi",
    requiredFunctions: ["attest", "claimId", "claimDigest", "getClaim", "CLAIM_TYPEHASH", "COLLECTION_WIDE"],
    requiredErrors: [],
  },
];

function fail(message) {
  console.error(message);
  process.exit(2);
}

function loadAbi(contract) {
  const artifactPath = resolve(outDir, `${contract.name}.sol`, `${contract.name}.json`);
  if (!existsSync(artifactPath)) {
    fail(
      `pluco-core artifact not found: ${artifactPath}\n` +
        "Run `forge build` in a pluco-core checkout, or pass the core out/ directory / set PLUCO_CORE_OUT.",
    );
  }
  let artifact;
  try {
    artifact = JSON.parse(readFileSync(artifactPath, "utf8"));
  } catch (error) {
    fail(`artifact is not valid JSON: ${artifactPath} (${error.message})`);
  }
  if (!Array.isArray(artifact.abi) || artifact.abi.length === 0) {
    fail(`artifact has no abi array: ${artifactPath}`);
  }
  const functionNames = new Set(artifact.abi.filter((e) => e.type === "function").map((e) => e.name));
  for (const required of contract.requiredFunctions) {
    if (!functionNames.has(required)) {
      fail(`artifact is not ${contract.name} (or predates core 81006f9): missing function ${required} (${artifactPath})`);
    }
  }
  const errorNames = new Set(artifact.abi.filter((e) => e.type === "error").map((e) => e.name));
  for (const required of contract.requiredErrors) {
    if (!errorNames.has(required)) {
      fail(`artifact is not ${contract.name} (or predates core 81006f9): missing error ${required} (${artifactPath})`);
    }
  }
  const eventNames = new Set(artifact.abi.filter((e) => e.type === "event").map((e) => e.name));
  for (const required of contract.requiredEvents ?? []) {
    if (!eventNames.has(required)) {
      fail(`artifact is not ${contract.name} (or predates core 81006f9): missing event ${required} (${artifactPath})`);
    }
  }
  for (const forbidden of contract.forbiddenErrors ?? []) {
    if (errorNames.has(forbidden)) {
      fail(`artifact predates core 81006f9: ${contract.name} still has removed error ${forbidden} (${artifactPath})`);
    }
  }
  return artifact.abi;
}

const abis = new Map(CONTRACTS.map((c) => [c.name, loadAbi(c)]));

const storefrontAbi = abis.get("PlucoStorefront");
const reserve = storefrontAbi.find((e) => e.type === "function" && e.name === "reserve");
const voucherComponents = reserve?.inputs?.[0]?.components?.map((c) => `${c.type} ${c.name}`).join(",");
const expectedVoucher =
  "address creator,uint256 rangeStart,uint256 rangeEnd,uint256 price,uint64 expiresAt,uint256 nonce,address buyer";
if (voucherComponents !== expectedVoucher) {
  fail(
    `artifact voucher tuple drifted: got (${voucherComponents}), expected (${expectedVoucher}). ` +
      "Update the SDK voucher types/hash before regenerating.",
  );
}
const rangeReserved = storefrontAbi.find((e) => e.type === "event" && e.name === "RangeReserved");
const rangeReservedShape = rangeReserved?.inputs?.map((i) => `${i.type} ${i.name}${i.indexed ? " indexed" : ""}`).join(",");
const expectedRangeReserved =
  "uint256 rangeId indexed,bytes32 voucherHash indexed,address creator indexed,address buyer," +
  "uint256 rangeStart,uint256 rangeEnd,uint256 price,uint64 expiresAt";
if (rangeReservedShape !== expectedRangeReserved) {
  fail(`artifact RangeReserved drifted: got (${rangeReservedShape}), expected (${expectedRangeReserved}).`);
}
function signatures(abi, name) {
  return abi
    .filter((e) => e.type === "function" && e.name === name)
    .map((e) => `${name}(${(e.inputs ?? []).map((i) => i.type).join(",")})`)
    .toSorted();
}
const buySignatures = signatures(abis.get("PlucoMarketplace"), "buy");
if (JSON.stringify(buySignatures) !== JSON.stringify(["buy(uint256)", "buy(uint256,uint256,address)"])) {
  fail(`artifact marketplace buy overloads drifted: got ${buySignatures.join(" / ")} (expected guarded + unguarded).`);
}
const claimIdSignatures = signatures(abis.get("PlucoCreatorAttestation"), "claimId");
if (
  JSON.stringify(claimIdSignatures) !==
  JSON.stringify(["claimId(address,uint256,address)", "claimId(address,uint256,address,uint256)"])
) {
  fail(`artifact attestation claimId overloads drifted: got ${claimIdSignatures.join(" / ")}.`);
}

const generated =
  "// Generated by scripts/generate-abi.mjs from pluco-core 81006f9\n" +
  "// out/<Contract>.sol/<Contract>.json artifacts (forge build).\n" +
  "// Do not edit by hand; run `npm run generate:abi` after core changes.\n\n" +
  CONTRACTS.map(
    (c) => `export const ${c.exportName} = ${JSON.stringify(abis.get(c.name), null, 2)} as const;\n`,
  ).join("\n");

const outPath = resolve(root, "src/abi.generated.ts");
if (check) {
  const current = existsSync(outPath) ? readFileSync(outPath, "utf8") : "";
  if (current !== generated) {
    console.error("src/abi.generated.ts has drifted from the pluco-core artifacts; run `npm run generate:abi`.");
    process.exit(1);
  }
  console.log("src/abi.generated.ts matches the pluco-core artifacts.");
} else {
  const tmpPath = `${outPath}.tmp`;
  writeFileSync(tmpPath, generated);
  renameSync(tmpPath, outPath);
  const total = CONTRACTS.reduce((n, c) => n + abis.get(c.name).length, 0);
  console.log(`wrote src/abi.generated.ts (${total} ABI entries, ${CONTRACTS.length} contracts) from ${outDir}`);
}
