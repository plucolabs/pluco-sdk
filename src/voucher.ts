import {
  encodeAbiParameters,
  getAddress,
  isAddress,
  keccak256,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
  type WalletClient,
  type Account,
  type Chain,
  type Transport,
} from "viem";
import { PlucoSdkError } from "./errors.js";
import { MAX_RANGE_SIZE } from "./limits.js";
import type { NormalizedVoucher, Voucher } from "./types.js";

/** EIP-712 domain name of the PlucoStorefront contract (pluco-core PlucoVoucherLib.DOMAIN_NAME). */
export const STOREFRONT_NAME = "PLUCOStorefront";
/** EIP-712 domain version of the PlucoStorefront contract (PlucoVoucherLib.DOMAIN_VERSION). */
export const STOREFRONT_VERSION = "1";

/** keccak256 of the canonical Voucher type string; matches PlucoStorefront.VOUCHER_TYPEHASH. */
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
// pluco-core caps maxSupply at uint128 max and reserve reverts RangeExceedsCap
// above it, so a range ending higher can never be reserved on any deployment.
const UINT128_MAX = 2n ** 128n - 1n;
const UINT256_MAX = 2n ** 256n - 1n;

/**
 * Coerce a voucher numeric field to bigint, rejecting values the contract
 * could never accept (non-integers, unsafe numbers, strings, objects) with
 * an Error naming the field instead of a raw BigInt() TypeError/RangeError.
 */
function toBigIntField(value: unknown, field: string): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
  throw new PlucoSdkError(`Invalid voucher ${field}: expected a bigint or safe integer`);
}

// Strict isAddress: a mixed-case address must carry a valid EIP-55 checksum,
// so a mistyped checksummed address is rejected instead of silently normalised
// to a different address. All-lowercase/all-uppercase addresses are accepted.
function assertAddressField(value: unknown, field: string): Address {
  if (typeof value !== "string" || !isAddress(value)) {
    throw new PlucoSdkError(`Invalid voucher ${field} address`);
  }
  return getAddress(value);
}

/**
 * Validate voucher fields against the storefront's accepted input range and
 * return them normalised (checksummed addresses, bigint numerics).
 * Throws an Error naming the offending field. A zero `buyer` is allowed
 * (range open to any buyer); a zero `creator` is not — the contract
 * reverts `ZeroAddress` for it on reserve.
 */
const VOUCHER_KEYS = new Set(["creator", "rangeStart", "rangeEnd", "price", "expiresAt", "nonce", "buyer"]);

export function normalizeVoucher(voucher: Voucher): NormalizedVoucher {
  if (!voucher || typeof voucher !== "object" || Array.isArray(voucher)) {
    throw new PlucoSdkError("Invalid voucher: expected an object");
  }
  // A typo'd extra field (e.g. `buyerr` alongside a zero `buyer`) must not be
  // silently dropped from the signed/hashed voucher.
  for (const key of Object.keys(voucher)) {
    if (!VOUCHER_KEYS.has(key)) throw new PlucoSdkError(`Invalid voucher: unknown field "${key}"`);
  }

  const creator = assertAddressField(voucher.creator, "creator");
  const buyer = assertAddressField(voucher.buyer, "buyer");
  if (creator === zeroAddress) throw new PlucoSdkError("Invalid voucher creator address: must not be the zero address");

  const rangeStart = toBigIntField(voucher.rangeStart, "rangeStart");
  const rangeEnd = toBigIntField(voucher.rangeEnd, "rangeEnd");
  const price = toBigIntField(voucher.price, "price");
  const expiresAt = toBigIntField(voucher.expiresAt, "expiresAt");
  const nonce = toBigIntField(voucher.nonce, "nonce");

  if (rangeStart <= 0n) throw new PlucoSdkError("Voucher rangeStart must be greater than zero");
  if (rangeEnd < rangeStart) throw new PlucoSdkError("Voucher rangeEnd must be greater than or equal to rangeStart");
  if (rangeEnd > UINT128_MAX) throw new PlucoSdkError("Voucher rangeEnd exceeds the storefront maxSupply cap (uint128 max)");
  // Core 9a7c378 caps every deployment's maxRangeSize at 1000, so a longer
  // range can only revert RangeTooLarge on any storefront.
  if (rangeEnd - rangeStart + 1n > BigInt(MAX_RANGE_SIZE)) {
    throw new PlucoSdkError(`Voucher range length exceeds the storefront maxRangeSize cap of ${MAX_RANGE_SIZE}`);
  }
  if (price <= 0n) throw new PlucoSdkError("Voucher price must be greater than zero");
  if (price > UINT256_MAX) throw new PlucoSdkError("Voucher price is out of uint256 range");
  if (expiresAt <= 0n || expiresAt > UINT64_MAX) throw new PlucoSdkError("Voucher expiresAt is out of uint64 range");
  if (nonce < 0n) throw new PlucoSdkError("Voucher nonce must not be negative");
  if (nonce > UINT256_MAX) throw new PlucoSdkError("Voucher nonce is out of uint256 range");

  return { creator, rangeStart, rangeEnd, price, expiresAt, nonce, buyer };
}

/**
 * Validate voucher fields against the storefront's accepted input range.
 * Throws an Error naming the offending field.
 */
export function validateVoucher(voucher: Voucher): void {
  normalizeVoucher(voucher);
}

/** EIP-712 struct hash; matches PlucoStorefront.hashVoucher. */
export function hashVoucher(voucher: Voucher): Hex {
  const v = normalizeVoucher(voucher);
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
      [VOUCHER_TYPEHASH, v.creator, v.rangeStart, v.rangeEnd, v.price, v.expiresAt, v.nonce, v.buyer],
    ),
  );
}

/** EIP-712 domain for the PlucoStorefront contract at `verifyingContract` on `chainId`. */
export function voucherDomain(chainId: number, verifyingContract: Address) {
  if (!Number.isSafeInteger(chainId) || chainId <= 0) {
    throw new PlucoSdkError("Invalid chainId: expected a positive integer");
  }
  if (typeof verifyingContract !== "string" || !isAddress(verifyingContract)) {
    throw new PlucoSdkError("Invalid verifyingContract address");
  }
  if (getAddress(verifyingContract) === zeroAddress) {
    throw new PlucoSdkError("Invalid verifyingContract address: must not be the zero address");
  }
  return {
    name: STOREFRONT_NAME,
    version: STOREFRONT_VERSION,
    chainId,
    verifyingContract: getAddress(verifyingContract),
  } as const;
}

/** Full EIP-712 typed data payload for a voucher, ready for `signTypedData`. */
export function voucherTypedData(voucher: Voucher, chainId: number, verifyingContract: Address) {
  const v = normalizeVoucher(voucher);
  return {
    domain: voucherDomain(chainId, verifyingContract),
    types: VOUCHER_TYPES,
    primaryType: "Voucher",
    message: v,
  } as const;
}

/**
 * Sign a voucher with the wallet client as EIP-712 typed data. The signature
 * only verifies on `chainId`, so a wallet client bound to a different chain
 * is rejected instead of producing a signature the contract will refuse.
 */
export async function signVoucher<TChain extends Chain | undefined = Chain | undefined>(
  walletClient: WalletClient<Transport, TChain, Account>,
  voucher: Voucher,
  chainId: number,
  verifyingContract: Address,
): Promise<Hex> {
  if (!walletClient || typeof walletClient.signTypedData !== "function" || !walletClient.account) {
    throw new PlucoSdkError("Invalid walletClient: expected a viem WalletClient with an account");
  }
  const typedData = voucherTypedData(voucher, chainId, verifyingContract);
  if (walletClient.chain && walletClient.chain.id !== chainId) {
    throw new PlucoSdkError(
      `Wallet client is on chain ${walletClient.chain.id} but the voucher domain is chain ${chainId}; ` +
        "the signature would not verify on the storefront",
      "CHAIN_MISMATCH",
    );
  }
  return (walletClient as unknown as WalletClient<Transport, Chain | undefined, Account>).signTypedData(typedData);
}
