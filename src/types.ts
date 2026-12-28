import type { Address, Hash, Hex } from "viem";

export interface Voucher {
  creator: Address;
  rangeStart: bigint;
  rangeEnd: bigint;
  price: bigint;
  expiresAt: bigint | number;
  nonce: bigint | number;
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

export interface TxResult {
  hash: Hash;
}
