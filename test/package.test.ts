import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const esmPath = resolve(root, "dist/index.js");
const cjsPath = resolve(root, "dist/index.cjs");
const require = createRequire(import.meta.url);

const EXPECTED_EXPORTS = [
  "STOREFRONT_NAME",
  "STOREFRONT_VERSION",
  "VOUCHER_TYPEHASH",
  "voucherTuple",
  "storefrontAbi",
  "plucoStorefrontAbi",
  "normalizeVoucher",
  "hashVoucher",
  "validateVoucher",
  "voucherDomain",
  "voucherTypedData",
  "signVoucher",
  "createStorefront",
  "PlucoSdkError",
  "TransactionRevertedError",
  "BPS_DENOMINATOR",
  "DEFAULT_FEE_BPS",
  "MAX_FEE_BPS",
  "MAX_ROYALTY_BPS",
  "quoteFee",
  "splitPrice",
  "quoteRoyalty",
  "INTERFACE_IDS",
  "rangeIdFromReceipt",
  "rangeReservedFromReceipt",
  "contractURIUpdatedFromReceipt",
  "marketplaceAbi",
  "plucoMarketplaceAbi",
  "collectionAbi",
  "factoryAbi",
  "registryAbi",
  "creatorAttestationAbi",
  "createMarketplace",
  "delistedFromReceipt",
  "soldFromReceipt",
  "offerAcceptedFromReceipt",
  "createFactory",
  "createRegistry",
  "createAttestation",
  "collectionCreatedFromReceipt",
  "collectionNameCategoryUpdatedFromReceipt",
  "CLAIM_TYPEHASH",
  "COLLECTION_WIDE",
  "MAX_NAME_LENGTH",
  "MAX_TOKEN_URI_LENGTH",
  "MAX_RANGE_SIZE",
  "MAX_INVALIDATE_BATCH",
  "MAX_PAGE_SIZE",
  "MARKETPLACE_MAX_FEE_BPS",
  "FACTORY_DEFAULT_MAX_PER_WALLET",
  "validateName",
  "validateTokenURI",
  "validateEvidenceURI",
];

const voucher = {
  creator: "0x1111111111111111111111111111111111111111",
  rangeStart: 1n,
  rangeEnd: 3n,
  price: 100000000000000000n,
  expiresAt: 2000000000n,
  nonce: 7n,
  buyer: "0x0000000000000000000000000000000000000000",
} as const;

describe("built package", () => {
  it("emits ESM, CJS and type declarations", () => {
    for (const file of ["dist/index.js", "dist/index.cjs", "dist/index.d.ts", "dist/index.d.cts", "dist/fees.d.cts", "dist/storefront.d.cts", "dist/marketplace.d.cts", "dist/core.d.cts", "dist/limits.d.cts"]) {
      expect(existsSync(resolve(root, file)), `${file} is missing; run npm run build first`).toBe(true);
    }
  });

  it("imports the ESM build and exposes the public API", async () => {
    const mod = (await import(pathToFileURL(esmPath).href)) as Record<string, unknown>;
    for (const name of EXPECTED_EXPORTS) {
      expect(mod[name], `missing ESM export ${name}`).toBeDefined();
    }
    const hashVoucher = mod.hashVoucher as (v: typeof voucher) => string;
    expect(hashVoucher(voucher)).toBe(hashVoucher({ ...voucher }));
    expect(hashVoucher(voucher)).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("requires the CJS build and exposes the public API", () => {
    const mod = require(cjsPath) as Record<string, unknown>;
    for (const name of EXPECTED_EXPORTS) {
      expect(mod[name], `missing CJS export ${name}`).toBeDefined();
    }
    expect(mod.STOREFRONT_NAME).toBe("PLUCOStorefront");
    expect(mod.STOREFRONT_VERSION).toBe("1");
  });
});

describe("package.json exports map", () => {
  it("routes ESM and CJS consumers to matching types", () => {
    const pkg = JSON.parse(
      // eslint-disable-next-line no-sync
      require("node:fs").readFileSync(resolve(root, "package.json"), "utf8"),
    );
    expect(pkg.exports["."].import).toEqual({ types: "./dist/index.d.ts", default: "./dist/index.js" });
    expect(pkg.exports["."].require).toEqual({ types: "./dist/index.d.cts", default: "./dist/index.cjs" });
    expect(pkg.sideEffects).toBe(false);
    expect(pkg.peerDependencies.viem).toBeTruthy();
    expect(pkg.dependencies).toBeUndefined();
  });
});
