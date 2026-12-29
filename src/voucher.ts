import {
  encodeAbiParameters,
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

export const STOREFRONT_NAME = "PLUCOStorefrontV2";
export const STOREFRONT_VERSION = "1";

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

/** EIP-712 struct hash; matches PLUCOStorefrontV2.hashVoucher. */
export function hashVoucher(voucher: Voucher): Hex {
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

export function voucherDomain(chainId: number, verifyingContract: Address) {
  return {
    name: STOREFRONT_NAME,
    version: STOREFRONT_VERSION,
    chainId,
    verifyingContract,
  } as const;
}

export function voucherTypedData(voucher: Voucher, chainId: number, verifyingContract: Address) {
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

export async function signVoucher(
  walletClient: WalletClient<Transport, Chain | undefined, Account>,
  voucher: Voucher,
  chainId: number,
  verifyingContract: Address,
): Promise<Hex> {
  return walletClient.signTypedData(voucherTypedData(voucher, chainId, verifyingContract));
}
