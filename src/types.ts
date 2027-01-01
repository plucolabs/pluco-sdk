import type { Address, Hash, Hex, TransactionReceipt } from "viem";

/**
 * Voucher fields as accepted by the SDK. Numeric fields may be `bigint`
 * (required above 2^53 — token ids and wei amounts routinely are) or a safe
 * integer `number`; floats, unsafe numbers and strings are rejected.
 * `buyer: zeroAddress` leaves the range open to any buyer.
 */
export interface Voucher {
  creator: Address;
  rangeStart: bigint | number;
  rangeEnd: bigint | number;
  price: bigint | number;
  expiresAt: bigint | number;
  nonce: bigint | number;
  buyer: Address;
}

/** A voucher with every numeric field normalised to `bigint`. */
export interface NormalizedVoucher {
  creator: Address;
  rangeStart: bigint;
  rangeEnd: bigint;
  price: bigint;
  expiresAt: bigint;
  nonce: bigint;
  buyer: Address;
}

export interface Range {
  voucherHash: Hex;
  creator: Address;
  buyer: Address;
  start: bigint;
  end: bigint;
  price: bigint;
  expiresAt: bigint;
}

export interface RoyaltyInfo {
  receiver: Address;
  royaltyAmount: bigint;
}

/** ERC-5267 `eip712Domain()` fields of the storefront. */
export interface Eip712Domain {
  /** Bitmask of the domain fields present (`0x0f` for PlucoStorefront). */
  fields: Hex;
  name: string;
  version: string;
  chainId: number;
  verifyingContract: Address;
  salt: Hex;
  extensions: bigint[];
}

export interface ReserveArgs {
  voucher: Voucher;
  signature: Hex;
}

export interface MintOnPurchaseArgs {
  rangeId: bigint | number;
  tokenId: bigint | number;
  tokenURI: string;
  /** Exact range price in wei; must equal the reserved range's price. */
  value: bigint | number;
}

/** Options accepted by every storefront write. */
export interface WriteOptions {
  /**
   * Simulate the call with the public client first (`eth_call`), so a
   * reverting write throws the contract error before any transaction is
   * sent or gas is spent. Default `false`.
   */
  simulate?: boolean;
  /**
   * Wait for the transaction receipt after sending and return it on the
   * result. Default `false` (return as soon as the hash is known).
   */
  waitForReceipt?: boolean;
  /**
   * Confirmations to wait for; implies `waitForReceipt`. Must be a
   * positive integer when given.
   */
  confirmations?: number;
}

export interface TxResult {
  hash: Hash;
  /**
   * Present only when `waitForReceipt` (or `confirmations`) was requested.
   * A reverted receipt is never returned: the write throws
   * `TransactionRevertedError` instead.
   */
  receipt?: TransactionReceipt;
}

/**
 * Result of `reserve`. `rangeId` is parsed from the receipt's
 * `RangeReserved` log, so it is present only when `waitForReceipt` (or
 * `confirmations`) was requested and the log was found; without a receipt
 * the id is not knowable from the hash alone (read `getVoucherRange` with
 * the voucher hash once the transaction lands, or parse a receipt later
 * with `rangeIdFromReceipt`).
 */
export interface ReserveResult extends TxResult {
  rangeId?: bigint;
}
