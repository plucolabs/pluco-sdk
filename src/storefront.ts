import {
  encodeFunctionData,
  getAddress,
  isAddress,
  isHex,
  type Address,
  type Hash,
  type Hex,
  type PublicClient,
  type WalletClient,
  type Account,
  type Chain,
  type Transport,
} from "viem";
import { storefrontAbi } from "./abi.js";
import type { MintOnPurchaseArgs, Range, RoyaltyInfo, TxResult, Voucher } from "./types.js";
import { signVoucher, validateVoucher } from "./voucher.js";

/** Typed client bound to one deployed PLUCOStorefrontV2 address. */
export interface StorefrontClient {
  /** Checksummed storefront contract address. */
  address: Address;
  /** Read a reserved range by its range id. */
  getRange(rangeId: bigint): Promise<Range>;
  /** Read the range id a voucher hash was reserved into (0 if never reserved). */
  getVoucherRange(voucherHash: Hex): Promise<bigint>;
  /** True once a voucher hash has been reserved. */
  isVoucherUsed(voucherHash: Hex): Promise<boolean>;
  /** True once the owner invalidated a voucher hash. */
  isVoucherInvalidated(voucherHash: Hex): Promise<boolean>;
  /** True once a voucher nonce has been consumed. */
  isNonceUsed(nonce: bigint): Promise<boolean>;
  /** Read the range id a token id belongs to (0 if none). */
  getTokenRange(tokenId: bigint): Promise<bigint>;
  /** Read the creator recorded for a minted token. */
  getTokenCreator(tokenId: bigint): Promise<Address>;
  /** Read withdrawable proceeds and fees for an account. */
  getCredits(account: Address): Promise<bigint>;
  /** EIP-2981 royalty receiver and amount for a token sale price. */
  royaltyInfo(tokenId: bigint, salePrice: bigint): Promise<RoyaltyInfo>;
  /** EIP-712 domain separator of the storefront. */
  domainSeparator(): Promise<Hex>;
  /** Hash a voucher through the contract (cross-check for local `hashVoucher`). */
  hashVoucher(voucher: Voucher): Promise<Hex>;
  /** Sign a voucher with the wallet client using the connected chain id. */
  signVoucher(voucher: Voucher): Promise<Hex>;
  /** Encode calldata for `reserve`. */
  prepareReserve(voucher: Voucher, signature: Hex): Hex;
  /** Encode calldata and value for `mintOnPurchase`. */
  prepareMintOnPurchase(args: MintOnPurchaseArgs): { data: Hex; value: bigint };
  /** Encode calldata for `invalidateVouchers`. */
  prepareInvalidateVouchers(voucherHashes: Hex[]): Hex;
  /** Send a `reserve` transaction and return its hash. */
  reserve(voucher: Voucher, signature: Hex): Promise<TxResult>;
  /** Send a `mintOnPurchase` transaction with the required value and return its hash. */
  mintOnPurchase(args: MintOnPurchaseArgs): Promise<TxResult>;
  /** Send an `invalidateVouchers` transaction and return its hash. */
  invalidateVouchers(voucherHashes: Hex[]): Promise<TxResult>;
  /** Send a `withdraw` transaction for the connected account's credits. */
  withdraw(): Promise<TxResult>;
}

function assertAddress(value: string, name: string): Address {
  if (!isAddress(value)) throw new Error(`Invalid ${name} address`);
  return value as Address;
}

function assertBytes32(value: string, name: string): Hex {
  if (!isHex(value, { strict: true }) || value.length !== 66) {
    throw new Error(`Invalid ${name}: expected a 32-byte hex string`);
  }
  return value;
}

function assertHex(value: string, name: string): Hex {
  if (!isHex(value, { strict: true })) throw new Error(`Invalid ${name}: expected a hex string`);
  return value;
}

/**
 * Create a storefront client for `address` on the clients' chain.
 * Throws if `address` is not a valid Ethereum address.
 */
export function createStorefront(
  publicClient: PublicClient,
  walletClient: WalletClient<Transport, Chain | undefined, Account>,
  address: Address,
): StorefrontClient {
  let storefront: Address;
  try {
    storefront = getAddress(address);
  } catch {
    throw new Error(`Invalid storefront address: ${String(address)}`);
  }

  async function send(data: Hex, value?: bigint): Promise<TxResult> {
    const hash: Hash = await walletClient.sendTransaction({
      account: walletClient.account,
      chain: walletClient.chain,
      to: storefront,
      data,
      value,
    });
    return { hash };
  }

  return {
    address: storefront,

    async getRange(rangeId: bigint): Promise<Range> {
      const result = (await publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "ranges",
        args: [rangeId],
      })) as readonly [Hex, Address, Address, bigint, bigint, bigint, bigint];
      return {
        voucherHash: result[0],
        creator: result[1],
        buyer: result[2],
        start: result[3],
        end: result[4],
        price: result[5],
        expiresAt: result[6],
      };
    },

    async getVoucherRange(voucherHash: Hex): Promise<bigint> {
      assertBytes32(voucherHash, "voucherHash");
      const result = await publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "voucherRange",
        args: [voucherHash],
      });
      return result as bigint;
    },

    async isVoucherUsed(voucherHash: Hex): Promise<boolean> {
      assertBytes32(voucherHash, "voucherHash");
      const result = await publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "usedVouchers",
        args: [voucherHash],
      });
      return result as boolean;
    },

    async isVoucherInvalidated(voucherHash: Hex): Promise<boolean> {
      assertBytes32(voucherHash, "voucherHash");
      const result = await publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "invalidatedVouchers",
        args: [voucherHash],
      });
      return result as boolean;
    },

    async isNonceUsed(nonce: bigint): Promise<boolean> {
      if (BigInt(nonce) < 0n) throw new Error("Invalid nonce: must not be negative");
      const result = await publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "usedNonces",
        args: [nonce],
      });
      return result as boolean;
    },

    async getTokenRange(tokenId: bigint): Promise<bigint> {
      if (BigInt(tokenId) < 0n) throw new Error("Invalid tokenId: must not be negative");
      const result = await publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "tokenRange",
        args: [tokenId],
      });
      return result as bigint;
    },

    async getTokenCreator(tokenId: bigint): Promise<Address> {
      if (BigInt(tokenId) < 0n) throw new Error("Invalid tokenId: must not be negative");
      const result = await publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "tokenCreator",
        args: [tokenId],
      });
      return result as Address;
    },

    async getCredits(account: Address): Promise<bigint> {
      const owner = assertAddress(account, "account");
      const result = await publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "credits",
        args: [owner],
      });
      return result as bigint;
    },

    async royaltyInfo(tokenId: bigint, salePrice: bigint): Promise<RoyaltyInfo> {
      if (BigInt(salePrice) < 0n) throw new Error("Invalid salePrice: must not be negative");
      const [receiver, royaltyAmount] = (await publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "royaltyInfo",
        args: [tokenId, salePrice],
      })) as readonly [Address, bigint];
      return { receiver, royaltyAmount };
    },

    async domainSeparator(): Promise<Hex> {
      const result = await publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "domainSeparator",
      });
      return result as Hex;
    },

    async hashVoucher(voucher: Voucher): Promise<Hex> {
      validateVoucher(voucher);
      const result = await publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "hashVoucher",
        args: [voucher as never],
      });
      return result as Hex;
    },

    async signVoucher(voucher: Voucher): Promise<Hex> {
      const chainId = walletClient.chain?.id ?? (await publicClient.getChainId());
      return signVoucher(walletClient, voucher, chainId, storefront);
    },

    prepareReserve(voucher: Voucher, signature: Hex): Hex {
      validateVoucher(voucher);
      const sig = assertHex(signature, "signature");
      return encodeFunctionData({
        abi: storefrontAbi,
        functionName: "reserve",
        args: [voucher as never, sig],
      });
    },

    prepareMintOnPurchase(args: MintOnPurchaseArgs): { data: Hex; value: bigint } {
      if (BigInt(args.value) < 0n) throw new Error("Invalid value: must not be negative");
      if (args.tokenURI.length === 0) throw new Error("Invalid tokenURI: must not be empty");
      return {
        data: encodeFunctionData({
          abi: storefrontAbi,
          functionName: "mintOnPurchase",
          args: [args.rangeId, args.tokenId, args.tokenURI],
        }),
        value: args.value,
      };
    },

    prepareInvalidateVouchers(voucherHashes: Hex[]): Hex {
      if (!Array.isArray(voucherHashes)) throw new Error("Invalid voucherHashes: expected an array");
      const hashes = voucherHashes.map((hash, i) => assertBytes32(hash, `voucherHashes[${i}]`));
      return encodeFunctionData({
        abi: storefrontAbi,
        functionName: "invalidateVouchers",
        args: [hashes],
      });
    },

    async reserve(voucher: Voucher, signature: Hex): Promise<TxResult> {
      return send(this.prepareReserve(voucher, signature));
    },

    async mintOnPurchase(args: MintOnPurchaseArgs): Promise<TxResult> {
      const prepared = this.prepareMintOnPurchase(args);
      return send(prepared.data, prepared.value);
    },

    async invalidateVouchers(voucherHashes: Hex[]): Promise<TxResult> {
      return send(this.prepareInvalidateVouchers(voucherHashes));
    },

    async withdraw(): Promise<TxResult> {
      return send(encodeFunctionData({ abi: storefrontAbi, functionName: "withdraw" }));
    },
  };
}
