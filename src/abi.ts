import { plucoStorefrontAbi } from "./abi.generated.js";

export { plucoStorefrontAbi };

/**
 * Full PlucoStorefront ABI, generated from the unified pluco-core artifact
 * (`out/PlucoStorefront.sol/PlucoStorefront.json`) by
 * `scripts/generate-abi.mjs`. Regenerate with `npm run generate:abi`;
 * `test/abi-drift.test.ts` fails when it drifts from a sibling core build.
 */
export const storefrontAbi = plucoStorefrontAbi;

/** Canonical ABI tuple type of the EIP-712 voucher struct. */
export const voucherTuple =
  "(address creator,uint256 rangeStart,uint256 rangeEnd,uint256 price,uint64 expiresAt,uint256 nonce,address buyer)" as const;
