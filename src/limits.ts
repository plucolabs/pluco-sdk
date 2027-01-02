import { PlucoSdkError } from "./errors.js";

/**
 * On-chain caps from pluco-core 81006f9, mirrored client-side so inputs that
 * can only revert (`NameTooLong`, `TokenURITooLong`, `BatchTooLarge`,
 * `PageTooLarge`, …) are rejected before any RPC. String caps are UTF-8
 * **byte** lengths, exactly like Solidity `bytes(s).length` — a 65-character
 * name of 2-byte characters is 130 bytes and reverts on-chain.
 */

/** `MAX_NAME_LENGTH` on PlucoCollection / PlucoRegistry; storefront/factory enforce the same 128. */
export const MAX_NAME_LENGTH = 128;
/** `MAX_SYMBOL_LENGTH` on PlucoCollection; storefront/factory enforce the same 32. */
export const MAX_SYMBOL_LENGTH = 32;
/** `MAX_TOKEN_URI_LENGTH` on PlucoCollection; storefront/factory enforce the same 512. */
export const MAX_TOKEN_URI_LENGTH = 512;
/** `MAX_CATEGORY_LENGTH` on PlucoRegistry (factory enforces the same 64). */
export const MAX_CATEGORY_LENGTH = 64;
/** `MAX_METADATA_URI_LENGTH` on PlucoRegistry (factory enforces the same 512). */
export const MAX_METADATA_URI_LENGTH = 512;
/** `MAX_CONTRACT_URI_LENGTH` on PlucoCollection; storefront `setContractURI` enforces the same 512. */
export const MAX_CONTRACT_URI_LENGTH = 512;
/** `MAX_PROVENANCE_LENGTH` on PlucoCollection. */
export const MAX_PROVENANCE_LENGTH = 512;
/** Evidence-URI byte cap in PlucoCreatorAttestation (`_validEvidenceURI`). */
export const MAX_EVIDENCE_URI_LENGTH = 512;
/** Storefront constructor cap: `maxRangeSize` must be 1..1000 (and ≤ maxSupply). */
export const MAX_RANGE_SIZE = 1_000;
/** Storefront `invalidateVouchers` batch cap (`BatchTooLarge` above this). */
export const MAX_INVALIDATE_BATCH = 256;
/** Page-size cap shared by factory/registry/marketplace paged reads (`PageTooLarge` / `OfferPageTooLarge`). */
export const MAX_PAGE_SIZE = 100;
/** Marketplace protocol-fee hard cap (`MAX_FEE_BPS` on PlucoMarketplace; deployment default 250). */
export const MARKETPLACE_MAX_FEE_BPS = 500;
/** Factory simple-launch default supply (`DEFAULT_MAX_SUPPLY`). */
export const FACTORY_DEFAULT_MAX_SUPPLY = 200n;
/** Factory simple-launch default per-wallet cap (`DEFAULT_MAX_PER_WALLET`). */
export const FACTORY_DEFAULT_MAX_PER_WALLET = 10n;

const encoder = new TextEncoder();

/** UTF-8 byte length, matching Solidity `bytes(s).length`. */
export function utf8ByteLength(value: string): number {
  return encoder.encode(value).length;
}

function assertCappedString(
  value: string,
  name: string,
  maxBytes: number,
  opts: { allowEmpty?: boolean; uri?: boolean } = {},
): string {
  if (typeof value !== "string") throw new PlucoSdkError(`Invalid ${name}: expected a string`);
  if (!opts.allowEmpty && value.length === 0) throw new PlucoSdkError(`Invalid ${name}: must not be empty`);
  if (opts.uri && /[\s\u0000-\u001f\u007f]/.test(value)) {
    throw new PlucoSdkError(`Invalid ${name}: expected a URI without whitespace or control characters`);
  }
  const bytes = utf8ByteLength(value);
  if (bytes > maxBytes) {
    throw new PlucoSdkError(`Invalid ${name}: ${bytes} bytes exceeds the on-chain cap of ${maxBytes} bytes`);
  }
  return value;
}

/** Collection/storefront/registry display name: non-empty, ≤128 UTF-8 bytes. */
export function validateName(name: string): string {
  return assertCappedString(name, "name", MAX_NAME_LENGTH);
}

/** Collection/storefront symbol: non-empty, ≤32 UTF-8 bytes. */
export function validateSymbol(symbol: string): string {
  return assertCappedString(symbol, "symbol", MAX_SYMBOL_LENGTH);
}

/** Token metadata URI: non-empty, no whitespace/control, ≤512 UTF-8 bytes. */
export function validateTokenURI(tokenURI: string): string {
  return assertCappedString(tokenURI, "tokenURI", MAX_TOKEN_URI_LENGTH, { uri: true });
}

/** Registry category: may be empty, ≤64 UTF-8 bytes. */
export function validateCategory(category: string): string {
  return assertCappedString(category, "category", MAX_CATEGORY_LENGTH, { allowEmpty: true });
}

/** Registry/factory metadata URI: may be empty, ≤512 UTF-8 bytes. */
export function validateMetadataURI(metadataURI: string): string {
  return assertCappedString(metadataURI, "metadataURI", MAX_METADATA_URI_LENGTH, { allowEmpty: true, uri: true });
}

/** Collection/storefront contract URI: may be empty (clears it), ≤512 UTF-8 bytes. */
export function validateContractURI(uri: string): string {
  return assertCappedString(uri, "contractURI", MAX_CONTRACT_URI_LENGTH, { allowEmpty: true, uri: true });
}

/** Collection provenance string: non-empty, ≤512 UTF-8 bytes. */
export function validateProvenance(provenance: string): string {
  return assertCappedString(provenance, "provenance", MAX_PROVENANCE_LENGTH);
}

/**
 * Attestation evidence URI, mirroring `_validEvidenceURI`: `https://`,
 * `ipfs://` or `ar://` with a non-empty remainder, no whitespace/control
 * bytes, ≤512 UTF-8 bytes.
 */
export function validateEvidenceURI(evidenceURI: string): string {
  assertCappedString(evidenceURI, "evidenceURI", MAX_EVIDENCE_URI_LENGTH, { uri: true });
  const ok =
    (evidenceURI.startsWith("https://") &&
      evidenceURI.length > 8 &&
      !"/#?".includes(evidenceURI[8] as string)) ||
    (evidenceURI.startsWith("ipfs://") && evidenceURI.length > 7 && evidenceURI[7] !== "/") ||
    (evidenceURI.startsWith("ar://") && evidenceURI.length > 5 && evidenceURI[5] !== "/");
  if (!ok) {
    throw new PlucoSdkError("Invalid evidenceURI: expected an https://, ipfs:// or ar:// URI");
  }
  return evidenceURI;
}

/** Paged-read limit: integer 0..100 (0 returns an empty page on-chain). */
export function validatePageLimit(limit: bigint | number): bigint {
  const parsed =
    typeof limit === "bigint" ? limit : typeof limit === "number" && Number.isSafeInteger(limit) ? BigInt(limit) : null;
  if (parsed === null || parsed < 0n || parsed > BigInt(MAX_PAGE_SIZE)) {
    throw new PlucoSdkError(`Invalid limit: expected an integer between 0 and ${MAX_PAGE_SIZE} (page cap)`);
  }
  return parsed;
}
