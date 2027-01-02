import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  STOREFRONT_NAME,
  STOREFRONT_VERSION,
  collectionAbi,
  creatorAttestationAbi,
  factoryAbi,
  marketplaceAbi,
  plucoCollectionAbi,
  plucoCreatorAttestationAbi,
  plucoFactoryAbi,
  plucoMarketplaceAbi,
  plucoRegistryAbi,
  plucoStorefrontAbi,
  registryAbi,
  storefrontAbi,
  voucherTuple,
} from "../src/index.js";

/**
 * Drift guard against the unified pluco-core build (core 81006f9). Runs when
 * a sibling pluco-core checkout has been built (`forge build`); skipped in a
 * standalone SDK checkout/CI where the artifacts do not exist. Override the
 * location with PLUCO_CORE_OUT (the core out/ directory) or the legacy
 * PLUCO_CORE_ARTIFACT (the PlucoStorefront artifact path).
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = process.env.PLUCO_CORE_OUT
  ? resolve(root, process.env.PLUCO_CORE_OUT)
  : process.env.PLUCO_CORE_ARTIFACT
    ? resolve(root, process.env.PLUCO_CORE_ARTIFACT, "..", "..")
    : resolve(root, "../pluco-core/out");

const CONTRACTS = [
  ["PlucoStorefront", storefrontAbi],
  ["PlucoMarketplace", marketplaceAbi],
  ["PlucoCollection", collectionAbi],
  ["PlucoFactory", factoryAbi],
  ["PlucoRegistry", registryAbi],
  ["PlucoCreatorAttestation", creatorAttestationAbi],
] as const;

function names(abi: readonly { type: string; name?: string }[]): Set<string> {
  return new Set(abi.map((e) => e.name ?? e.type));
}
function signatures(abi: readonly { type: string; name?: string; inputs?: readonly { type: string }[] }[], name: string): string[] {
  return abi
    .filter((e) => e.type === "function" && e.name === name)
    .map((e) => `${name}(${(e.inputs ?? []).map((i) => i.type).join(",")})`)
    // eslint-disable-next-line unicorn/no-array-sort -- ES2022 lib has no toSorted
    .sort();
}

describe("generated ABIs (core 81006f9)", () => {
  it("exposes the unified domain and alias exports", () => {
    expect(STOREFRONT_NAME).toBe("PLUCOStorefront");
    expect(STOREFRONT_VERSION).toBe("1");
    expect(storefrontAbi).toBe(plucoStorefrontAbi);
    expect(marketplaceAbi).toBe(plucoMarketplaceAbi);
    expect(collectionAbi).toBe(plucoCollectionAbi);
    expect(factoryAbi).toBe(plucoFactoryAbi);
    expect(registryAbi).toBe(plucoRegistryAbi);
    expect(creatorAttestationAbi).toBe(plucoCreatorAttestationAbi);
    expect(voucherTuple).toContain("uint64 expiresAt");
  });

  it("storefront: RangeReserved buyer + caps/renounce errors", () => {
    const entryNames = names(storefrontAbi);
    for (const name of [
      "reserve", "mintOnPurchase", "invalidateVouchers", "withdraw", "withdrawTo",
      "hashVoucher", "domainSeparator", "royaltyInfo", "RangeReserved", "Mint",
      "VoucherRedeemed", "VoucherInvalidated", "Withdrawn", "WithdrawnTo",
      "EmptyTokenURI", "NameTooLong", "SymbolTooLong", "TokenURITooLong",
      "RenounceDisabled", "BatchTooLarge", "renounceOwnership",
      "feeBps", "royaltyBps", "treasury", "voucherSigner", "maxSupply", "maxRangeSize",
      "contractURI", "setContractURI", "ContractURIUpdated", "ContractURITooLong",
    ]) {
      expect(entryNames.has(name), `missing storefront ABI entry ${name}`).toBe(true);
    }
    const rangeReserved = storefrontAbi.find((e) => e.type === "event" && e.name === "RangeReserved");
    expect(rangeReserved?.inputs?.map((i) => `${i.type} ${i.name}${i.indexed ? " indexed" : ""}`)).toEqual([
      "uint256 rangeId indexed",
      "bytes32 voucherHash indexed",
      "address creator indexed",
      "address buyer",
      "uint256 rangeStart",
      "uint256 rangeEnd",
      "uint256 price",
      "uint64 expiresAt",
    ]);
  });

  it("marketplace: guarded buy, new errors, removed errors gone, Delisted", () => {
    const entryNames = names(marketplaceAbi);
    for (const name of [
      "list", "buy", "cancel", "acceptOffer", "creditsOf", "Delisted", "Sold",
      "OfferAccepted", "PriceAboveMax", "PaymentTokenMismatch", "RenounceDisabled",
      "MAX_FEE_BPS", "renounceOwnership",
    ]) {
      expect(entryNames.has(name), `missing marketplace ABI entry ${name}`).toBe(true);
    }
    expect(entryNames.has("InvalidInterfaceResponse")).toBe(false);
    expect(entryNames.has("RoyaltyQueryFailed")).toBe(false);
    expect(signatures(marketplaceAbi, "buy")).toEqual(["buy(uint256)", "buy(uint256,uint256,address)"]);
  });

  it("collection/factory/registry/attestation: caps, pages, sync, claim ids", () => {
    const collection = names(collectionAbi);
    for (const name of [
      "MAX_NAME_LENGTH", "MAX_SYMBOL_LENGTH", "MAX_TOKEN_URI_LENGTH",
      "NameTooLong", "SymbolTooLong", "TokenURITooLong", "RenounceDisabled", "renounceOwnership",
      "royaltyReceiver", "royaltyBps", "InvalidRoyaltyReceiver",
    ]) {
      expect(collection.has(name), `missing collection ABI entry ${name}`).toBe(true);
    }
    const factory = names(factoryAbi);
    for (const name of ["create", "collectionsPage", "DEFAULT_MAX_PER_WALLET", "RenounceDisabled"]) {
      expect(factory.has(name), `missing factory ABI entry ${name}`).toBe(true);
    }
    const registry = names(registryAbi);
    for (const name of ["setNameCategory", "syncArtist", "MAX_NAME_LENGTH", "RenounceDisabled", "CollectionNameCategoryUpdated"]) {
      expect(registry.has(name), `missing registry ABI entry ${name}`).toBe(true);
    }
    const attestation = names(creatorAttestationAbi);
    for (const name of ["CLAIM_TYPEHASH", "COLLECTION_WIDE", "claimId", "claimDigest", "attest"]) {
      expect(attestation.has(name), `missing attestation ABI entry ${name}`).toBe(true);
    }
    expect(signatures(creatorAttestationAbi, "claimId")).toEqual([
      "claimId(address,uint256,address)",
      "claimId(address,uint256,address,uint256)",
    ]);
  });

  for (const [contract, abi] of CONTRACTS) {
    const artifactPath = resolve(outDir, `${contract}.sol`, `${contract}.json`);
    it.skipIf(!existsSync(artifactPath))(`matches the pluco-core ${contract} artifact exactly`, () => {
      const artifact = JSON.parse(readFileSync(artifactPath, "utf8"));
      expect(JSON.parse(JSON.stringify(abi))).toEqual(artifact.abi);
    });
  }
});
