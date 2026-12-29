import {
  encodeAbiParameters,
  isAddress,
  keccak256,
  toHex,
  type Address,
  type Hex,
  type WalletClient,
  type Account,
  type Chain,
  type Transport,
} from "viem";
import type { Voucher } from "./types.js";

/** EIP-712 domain name of the PLUCOStorefrontV2 contract. */
export const STOREFRONT_NAME = "PLUCOStorefrontV2";
/** EIP-712 domain version of the PLUCOStorefrontV2 contract. */
export const STOREFRONT_VERSION = "1";

/** keccak256 of the canonical Voucher type string; matches PLUCOStorefrontV2.VOUCHER_TYPEHASH. */
export const VOUCHER_TYPEHASH = keccak256(
  toHex("Voucher(address creator,uint256 rangeStart,uint256 rangeEnd,uint256 price,uint64 expiresAt,uint256 nonce,address buyer)"),
);

const VOUCHER_TYPES = {
  Voucher: [
    { name: "creator", type: "address" },
    { name: "rangeStart", type: "uint256" },
    { name: "rangeEnd", type: "uint256" },
    { name: "price", type: "uint256" },
    { name: "expiresAt", type: "uint64" },
    { name: "nonce", type: "uint256" },
    { name: "buyer", type: "address" },
  ],
} as const;

const UINT64_MAX = 2n ** 64n - 1n;

/**
 * Validate voucher fields against the storefront's accepted input range.
 * Throws an Error naming the offending field.
 */
export function validateVoucher(voucher: Voucher): void {
  if (!isAddress(voucher.creator)) throw new Error("Invalid voucher creator address");
  if (!isAddress(voucher.buyer)) throw new Error("Invalid voucher buyer address");

  const rangeStart = BigInt(voucher.rangeStart);
  const rangeEnd = BigInt(voucher.rangeEnd);
  const price = BigInt(voucher.price);
  const expiresAt = BigInt(voucher.expiresAt);
  const nonce = BigInt(voucher.nonce);

  if (rangeStart <= 0n) throw new Error("Voucher rangeStart must be greater than zero");
  if (rangeEnd < rangeStart) throw new Error("Voucher rangeEnd must be greater than or equal to rangeStart");
  if (price <= 0n) throw new Error("Voucher price must be greater than zero");
  if (expiresAt < 0n || expiresAt > UINT64_MAX) throw new Error("Voucher expiresAt is out of uint64 range");
  if (nonce < 0n) throw new Error("Voucher nonce must not be negative");
}

/** EIP-712 struct hash; matches PLUCOStorefrontV2.hashVoucher. */
export function hashVoucher(voucher: Voucher): Hex {
  validateVoucher(voucher);
  return keccak256(
    encodeAbiParameters(
      [
        { type: "bytes32" },
        { type: "address" },
        { type: "uint256" },
        { type: "uint256" },
        { type: "uint256" },
        { type: "uint64" },
        { type: "uint256" },
        { type: "address" },
      ],
      [
        VOUCHER_TYPEHASH,
        voucher.creator,
        BigInt(voucher.rangeStart),
        BigInt(voucher.rangeEnd),
        BigInt(voucher.price),
        BigInt(voucher.expiresAt),
        BigInt(voucher.nonce),
        voucher.buyer,
      ],
    ),
  );
}

/** EIP-712 domain for the PLUCOStorefrontV2 contract at `verifyingContract` on `chainId`. */
export function voucherDomain(chainId: number, verifyingContract: Address) {
  return {
    name: STOREFRONT_NAME,
    version: STOREFRONT_VERSION,
    chainId,
    verifyingContract,
  } as const;
}

/** Full EIP-712 typed data payload for a voucher, ready for `signTypedData`. */
export function voucherTypedData(voucher: Voucher, chainId: number, verifyingContract: Address) {
  validateVoucher(voucher);
  return {
    domain: voucherDomain(chainId, verifyingContract),
    types: VOUCHER_TYPES,
    primaryType: "Voucher",
    message: {
      creator: voucher.creator,
      rangeStart: BigInt(voucher.rangeStart),
      rangeEnd: BigInt(voucher.rangeEnd),
      price: BigInt(voucher.price),
      expiresAt: BigInt(voucher.expiresAt),
      nonce: BigInt(voucher.nonce),
      buyer: voucher.buyer,
    },
  } as const;
}

/** Sign a voucher with the wallet client as EIP-712 typed data. */
export async function signVoucher(
  walletClient: WalletClient<Transport, Chain | undefined, Account>,
  voucher: Voucher,
  chainId: number,
  verifyingContract: Address,
): Promise<Hex> {
  return walletClient.signTypedData(voucherTypedData(voucher, chainId, verifyingContract));
}
