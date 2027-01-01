import { plucoStorefrontAbi } from "./abi.generated.js";

export { plucoStorefrontAbi };

/**
 * Full PlucoStorefront ABI, generated from the unified pluco-core artifact
 * (`out/PlucoStorefront.sol/PlucoStorefront.json`) by
 * `scripts/generate-abi.mjs`. Regenerate with `npm run generate:abi`;
 * `test/abi-drift.test.ts` fails when it drifts from a sibling core build.
 */
export const storefrontAbi = plucoStorefrontAbi;

/**
 * ERC-165 interface ids the PlucoStorefront answers `supportsInterface`
 * true for, for marketplace/indexer feature detection.
 */
export const INTERFACE_IDS = {
  erc165: "0x01ffc9a7",
  erc721: "0x80ac58cd",
  erc721Metadata: "0x5b5e139f",
  erc2981: "0x2a55205a",
} as const;

/** Canonical ABI tuple type of the EIP-712 voucher struct. */
export const voucherTuple =
  "(address creator,uint256 rangeStart,uint256 rangeEnd,uint256 price,uint64 expiresAt,uint256 nonce,address buyer)" as const;
