import {
  encodeFunctionData,
  getAddress,
  isAddress,
  isHex,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
  type Account,
  type Chain,
  type Transport,
} from "viem";
import { storefrontAbi } from "./abi.js";
import type { MintOnPurchaseArgs, Range, RoyaltyInfo, TxResult, Voucher, WriteOptions } from "./types.js";
import { normalizeVoucher, signVoucher } from "./voucher.js";

/** Typed client bound to one deployed PlucoStorefront address. */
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
  /** Send a `reserve` transaction and return its hash (and receipt if requested). */
  reserve(voucher: Voucher, signature: Hex, options?: WriteOptions): Promise<TxResult>;
  /** Send a `mintOnPurchase` transaction with the required value. */
  mintOnPurchase(args: MintOnPurchaseArgs, options?: WriteOptions): Promise<TxResult>;
  /** Send an `invalidateVouchers` transaction. */
  invalidateVouchers(voucherHashes: Hex[], options?: WriteOptions): Promise<TxResult>;
  /** Send a `withdraw` transaction for the connected account's credits. */
  withdraw(options?: WriteOptions): Promise<TxResult>;
}

function assertAddress(value: string, name: string): Address {
  if (typeof value !== "string" || !isAddress(value, { strict: false })) throw new Error(`Invalid ${name} address`);
  return getAddress(value);
}

function assertBytes32(value: string, name: string): Hex {
  if (typeof value !== "string" || !isHex(value, { strict: true }) || value.length !== 66) {
    throw new Error(`Invalid ${name}: expected a 32-byte hex string`);
  }
  return value;
}

/**
 * A voucher signature the contract's ECDSA.recover can accept: 65-byte
 * (r, s, v) or 64-byte EIP-2098 compact (r, vs). Anything else can only
 * revert on-chain, so reject it before encoding or sending.
 */
function assertSignature(value: string): Hex {
  if (typeof value !== "string" || !isHex(value, { strict: true }) || (value.length !== 130 && value.length !== 132)) {
    throw new Error("Invalid signature: expected a 64- or 65-byte hex signature");
  }
  return value;
}

function assertUint(value: bigint, name: string): bigint {
  if (typeof value === "number" && Number.isSafeInteger(value)) value = BigInt(value);
  if (typeof value !== "bigint") throw new Error(`Invalid ${name}: expected a bigint`);
  if (value < 0n) throw new Error(`Invalid ${name}: must not be negative`);
  return value;
}

function assertWriteOptions(options?: WriteOptions): Required<Pick<WriteOptions, "simulate" | "waitForReceipt">> & {
  confirmations?: number;
} {
  if (options === undefined) return { simulate: false, waitForReceipt: false };
  if (!options || typeof options !== "object") throw new Error("Invalid write options: expected an object");
  const { simulate = false, waitForReceipt = false, confirmations } = options;
  if (typeof simulate !== "boolean") throw new Error("Invalid simulate option: expected a boolean");
  if (typeof waitForReceipt !== "boolean") throw new Error("Invalid waitForReceipt option: expected a boolean");
  if (confirmations !== undefined && (!Number.isSafeInteger(confirmations) || confirmations <= 0)) {
    throw new Error("Invalid confirmations option: expected a positive integer");
  }
  return { simulate, waitForReceipt: waitForReceipt || confirmations !== undefined, confirmations };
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
  if (!publicClient || typeof publicClient.readContract !== "function") {
    throw new Error("Invalid publicClient: expected a viem PublicClient");
  }
  if (!walletClient || typeof walletClient.writeContract !== "function" || !walletClient.account) {
    throw new Error("Invalid walletClient: expected a viem WalletClient with an account");
  }
  let storefront: Address;
  try {
    storefront = getAddress(address);
  } catch {
    throw new Error(`Invalid storefront address: ${String(address)}`);
  }

  async function write(
    functionName: "reserve" | "mintOnPurchase" | "invalidateVouchers" | "withdraw",
    args: readonly unknown[],
    value: bigint | undefined,
    options?: WriteOptions,
  ): Promise<TxResult> {
    const opts = assertWriteOptions(options);
    if (opts.simulate) {
      await publicClient.simulateContract({
        address: storefront,
        abi: storefrontAbi,
        functionName,
        args,
        account: walletClient.account,
        value,
      } as never);
    }
    const hash = await walletClient.writeContract({
      account: walletClient.account,
      chain: walletClient.chain,
      address: storefront,
      abi: storefrontAbi,
      functionName,
      args,
      value,
    } as never);
    if (!opts.waitForReceipt) return { hash };
    const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: opts.confirmations });
    return { hash, receipt };
  }

  const client: StorefrontClient = {
    address: storefront,

    async getRange(rangeId: bigint): Promise<Range> {
      const id = assertUint(rangeId, "rangeId");
      const result = (await publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "ranges",
        args: [id],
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
      return (await publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "voucherRange",
        args: [voucherHash],
      })) as bigint;
    },

    async isVoucherUsed(voucherHash: Hex): Promise<boolean> {
      assertBytes32(voucherHash, "voucherHash");
      return (await publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "usedVouchers",
        args: [voucherHash],
      })) as boolean;
    },

    async isVoucherInvalidated(voucherHash: Hex): Promise<boolean> {
      assertBytes32(voucherHash, "voucherHash");
      return (await publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "invalidatedVouchers",
        args: [voucherHash],
      })) as boolean;
    },

    async isNonceUsed(nonce: bigint): Promise<boolean> {
      return (await publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "usedNonces",
        args: [assertUint(nonce, "nonce")],
      })) as boolean;
    },

    async getTokenRange(tokenId: bigint): Promise<bigint> {
      return (await publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "tokenRange",
        args: [assertUint(tokenId, "tokenId")],
      })) as bigint;
    },

    async getTokenCreator(tokenId: bigint): Promise<Address> {
      return (await publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "tokenCreator",
        args: [assertUint(tokenId, "tokenId")],
      })) as Address;
    },

    async getCredits(account: Address): Promise<bigint> {
      return (await publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "credits",
        args: [assertAddress(account, "account")],
      })) as bigint;
    },

    async royaltyInfo(tokenId: bigint, salePrice: bigint): Promise<RoyaltyInfo> {
      const [receiver, royaltyAmount] = (await publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "royaltyInfo",
        args: [assertUint(tokenId, "tokenId"), assertUint(salePrice, "salePrice")],
      })) as readonly [Address, bigint];
      return { receiver, royaltyAmount };
    },

    async domainSeparator(): Promise<Hex> {
      return (await publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "domainSeparator",
      })) as Hex;
    },

    async hashVoucher(voucher: Voucher): Promise<Hex> {
      return (await publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "hashVoucher",
        args: [normalizeVoucher(voucher)],
      })) as Hex;
    },

    async signVoucher(voucher: Voucher): Promise<Hex> {
      const chainId = walletClient.chain?.id ?? (await publicClient.getChainId());
      return signVoucher(walletClient, voucher, chainId, storefront);
    },

    prepareReserve(voucher: Voucher, signature: Hex): Hex {
      return encodeFunctionData({
        abi: storefrontAbi,
        functionName: "reserve",
        args: [normalizeVoucher(voucher), assertSignature(signature)],
      });
    },

    prepareMintOnPurchase(args: MintOnPurchaseArgs): { data: Hex; value: bigint } {
      if (!args || typeof args !== "object") throw new Error("Invalid mintOnPurchase args: expected an object");
      const rangeId = assertUint(args.rangeId, "rangeId");
      const tokenId = assertUint(args.tokenId, "tokenId");
      const value = assertUint(args.value, "value");
      if (typeof args.tokenURI !== "string" || args.tokenURI.length === 0) {
        throw new Error("Invalid tokenURI: must not be empty");
      }
      return {
        data: encodeFunctionData({
          abi: storefrontAbi,
          functionName: "mintOnPurchase",
          args: [rangeId, tokenId, args.tokenURI],
        }),
        value,
      };
    },

    prepareInvalidateVouchers(voucherHashes: Hex[]): Hex {
      if (!Array.isArray(voucherHashes) || voucherHashes.length === 0) {
        throw new Error("Invalid voucherHashes: expected a non-empty array");
      }
      const hashes = voucherHashes.map((hash, i) => assertBytes32(hash, `voucherHashes[${i}]`));
      return encodeFunctionData({
        abi: storefrontAbi,
        functionName: "invalidateVouchers",
        args: [hashes],
      });
    },

    async reserve(voucher: Voucher, signature: Hex, options?: WriteOptions): Promise<TxResult> {
      return write("reserve", [normalizeVoucher(voucher), assertSignature(signature)], undefined, options);
    },

    async mintOnPurchase(args: MintOnPurchaseArgs, options?: WriteOptions): Promise<TxResult> {
      // Reuse prepare* validation, then write by name so simulate/receipt work.
      client.prepareMintOnPurchase(args);
      return write("mintOnPurchase", [assertUint(args.rangeId, "rangeId"), assertUint(args.tokenId, "tokenId"), args.tokenURI], assertUint(args.value, "value"), options);
    },

    async invalidateVouchers(voucherHashes: Hex[], options?: WriteOptions): Promise<TxResult> {
      client.prepareInvalidateVouchers(voucherHashes);
      return write("invalidateVouchers", [voucherHashes], undefined, options);
    },

    async withdraw(options?: WriteOptions): Promise<TxResult> {
      return write("withdraw", [], undefined, options);
    },
  };

  return client;
}
