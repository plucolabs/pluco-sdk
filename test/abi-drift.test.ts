import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STOREFRONT_NAME, STOREFRONT_VERSION, plucoStorefrontAbi, storefrontAbi, voucherTuple } from "../src/index.js";

/**
 * Drift guard against the unified pluco-core build. Runs when a sibling
 * pluco-core checkout has been built (`forge build`); skipped in a
 * standalone SDK checkout/CI where the artifact does not exist.
 * Override the location with PLUCO_CORE_ARTIFACT.
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const artifactPath = resolve(
  root,
  process.env.PLUCO_CORE_ARTIFACT ?? "../pluco-core/out/PlucoStorefront.sol/PlucoStorefront.json",
);
const hasArtifact = existsSync(artifactPath);

describe("generated ABI", () => {
  it("exposes the unified domain and the full contract surface", () => {
    expect(STOREFRONT_NAME).toBe("PLUCOStorefront");
    expect(STOREFRONT_VERSION).toBe("1");
    expect(storefrontAbi).toBe(plucoStorefrontAbi);
    const names = new Set<string>(storefrontAbi.map((e) => ("name" in e ? e.name : e.type)));
    for (const name of [
      "reserve",
      "mintOnPurchase",
      "invalidateVouchers",
      "withdraw",
      "withdrawTo",
      "hashVoucher",
      "domainSeparator",
      "royaltyInfo",
      "RangeReserved",
      "Mint",
      "VoucherRedeemed",
      "VoucherInvalidated",
      "Withdrawn",
      "WithdrawnTo",
      "EmptyTokenURI",
      "VoucherSignerSet",
      "TreasurySet",
      "FeeSet",
      "RoyaltySet",
      "BadSupply",
      "BadRangeSize",
      "feeBps",
      "royaltyBps",
      "treasury",
      "voucherSigner",
      "owner",
      "totalSupply",
      "rangeCount",
      "maxSupply",
      "maxRangeSize",
      "mintedToken",
      "tokenURI",
    ]) {
      expect(names.has(name), `missing ABI entry ${name}`).toBe(true);
    }
    expect(voucherTuple).toContain("uint64 expiresAt");
  });

  it.skipIf(!hasArtifact)("matches the pluco-core PlucoStorefront artifact exactly", () => {
    const artifact = JSON.parse(readFileSync(artifactPath, "utf8"));
    expect(JSON.parse(JSON.stringify(storefrontAbi))).toEqual(artifact.abi);
  });
});
