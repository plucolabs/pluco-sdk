import type { Address, Hash, Hex, TransactionReceipt } from "viem";

export interface Voucher {
  creator: Address;
  rangeStart: bigint;
  rangeEnd: bigint;
  price: bigint;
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

export interface ReserveArgs {
  voucher: Voucher;
  signature: Hex;
}

export interface MintOnPurchaseArgs {
  rangeId: bigint;
  tokenId: bigint;
  tokenURI: string;
  value: bigint;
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
  /** Present only when `waitForReceipt` (or `confirmations`) was requested. */
  receipt?: TransactionReceipt;
}
