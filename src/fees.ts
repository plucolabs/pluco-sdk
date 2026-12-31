import { PlucoSdkError } from "./errors.js";

/** Basis-point denominator used by every pluco-core fee/royalty split. */
export const BPS_DENOMINATOR = 10_000n;

/**
 * Deployment-default protocol fee: 250 bps = 2.5% (pluco-core
 * `STOREFRONT_FEE_BPS` / `MARKETPLACE_FEE_BPS` default in script/Deploy.s.sol).
 * This is only a default — a deployed storefront's actual fee is whatever
 * `feeBps()` returns on-chain and the owner can change it, so quote against
 * `storefront.getFeeBps()` when the exact split matters.
 */
export const DEFAULT_FEE_BPS = 250;

/** Hard cap on the storefront protocol fee (`setFeeBps` reverts above this). */
export const MAX_FEE_BPS = 1_000;

/** Hard cap on the storefront EIP-2981 royalty (`setRoyaltyBps` reverts above this). */
export const MAX_ROYALTY_BPS = 2_000;

const UINT256_MAX = 2n ** 256n - 1n;

function assertPrice(value: bigint, name: string): bigint {
  let price = value;
  if (typeof price === "number" && Number.isSafeInteger(price)) price = BigInt(price);
  if (typeof price !== "bigint") {
    throw new PlucoSdkError(`Invalid ${name}: expected a bigint (use parseEther/parseUnits, never a float)`);
  }
  if (price < 0n) throw new PlucoSdkError(`Invalid ${name}: must not be negative`);
  if (price > UINT256_MAX) throw new PlucoSdkError(`Invalid ${name}: out of uint256 range`);
  return price;
}

function assertBps(value: number, name: string, max: number): bigint {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > max) {
    throw new PlucoSdkError(`Invalid ${name}: expected an integer between 0 and ${max} bps`);
  }
  return BigInt(value);
}

/**
 * Protocol fee for a sale/mint `price`, exactly as the contract computes it:
 * `floor(price * feeBps / 10_000)` (OpenZeppelin `Math.mulDiv`, truncating).
 * BigInt arithmetic, so prices above 2^53 and near uint256 max stay exact.
 */
export function quoteFee(price: bigint, feeBps: number = DEFAULT_FEE_BPS): bigint {
  return (assertPrice(price, "price") * assertBps(feeBps, "feeBps", MAX_FEE_BPS)) / BPS_DENOMINATOR;
}

/** Split a mint price into the treasury fee and the creator's proceeds. */
export function splitPrice(
  price: bigint,
  feeBps: number = DEFAULT_FEE_BPS,
): { fee: bigint; proceeds: bigint } {
  const amount = assertPrice(price, "price");
  const fee = (amount * assertBps(feeBps, "feeBps", MAX_FEE_BPS)) / BPS_DENOMINATOR;
  return { fee, proceeds: amount - fee };
}

/**
 * EIP-2981 royalty amount for a secondary `salePrice`, matching
 * `royaltyInfo`: `floor(salePrice * royaltyBps / 10_000)`, capped at
 * {@link MAX_ROYALTY_BPS} like the contract.
 */
export function quoteRoyalty(salePrice: bigint, royaltyBps: number): bigint {
  return (assertPrice(salePrice, "salePrice") * assertBps(royaltyBps, "royaltyBps", MAX_ROYALTY_BPS)) / BPS_DENOMINATOR;
}
