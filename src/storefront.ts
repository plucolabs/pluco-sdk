import {
  encodeFunctionData,
  getAddress,
  isAddress,
  isHex,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
  type Account,
  type Chain,
  type Transport,
} from "viem";
import { storefrontAbi } from "./abi.js";
import { PlucoSdkError, TransactionRevertedError } from "./errors.js";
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
  /** Current protocol fee in bps (250 = 2.5% at deployment; owner-adjustable, cap 1000). */
  getFeeBps(): Promise<number>;
  /** Current EIP-2981 royalty in bps (owner-adjustable, cap 2000). */
  getRoyaltyBps(): Promise<number>;
  /** Treasury address credited with protocol fees. */
  getTreasury(): Promise<Address>;
  /** Address whose EIP-712 signature a voucher needs to reserve. */
  getVoucherSigner(): Promise<Address>;
  /** Contract owner (the only account that can invalidate vouchers / set fees). */
  getOwner(): Promise<Address>;
  /** Tokens minted so far. */
  getTotalSupply(): Promise<bigint>;
  /** Ranges reserved so far; also the latest range id. */
  getRangeCount(): Promise<bigint>;
  /** Immutable supply cap (also the highest reservable token id). */
  getMaxSupply(): Promise<bigint>;
  /** Immutable cap on tokens per reserved range. */
  getMaxRangeSize(): Promise<bigint>;
  /** True once a token id has been minted. */
  isMinted(tokenId: bigint): Promise<boolean>;
  /** Metadata URI of a minted token (reverts on-chain for unminted ids). */
  getTokenURI(tokenId: bigint): Promise<string>;
  /** ERC-721 collection name. */
  getName(): Promise<string>;
  /** ERC-721 collection symbol. */
  getSymbol(): Promise<string>;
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
  /** Encode calldata for `withdraw` (connected account's credits to itself). */
  prepareWithdraw(): Hex;
  /** Encode calldata for `withdrawTo`; zero recipient rejected client-side. */
  prepareWithdrawTo(recipient: Address): Hex;
  /** Send a `reserve` transaction and return its hash (and receipt if requested). */
  reserve(voucher: Voucher, signature: Hex, options?: WriteOptions): Promise<TxResult>;
  /** Send a `mintOnPurchase` transaction with the required value. */
  mintOnPurchase(args: MintOnPurchaseArgs, options?: WriteOptions): Promise<TxResult>;
  /** Send an `invalidateVouchers` transaction. */
  invalidateVouchers(voucherHashes: Hex[], options?: WriteOptions): Promise<TxResult>;
  /** Send a `withdraw` transaction for the connected account's credits. */
  withdraw(options?: WriteOptions): Promise<TxResult>;
  /**
   * Send a `withdrawTo` transaction: the connected account's credits go to
   * `recipient` instead, so a credit holder that cannot receive ETH is not
   * stuck. Only the caller's own credits move; the zero address is rejected
   * client-side (the contract reverts `ZeroAddress`).
   */
  withdrawTo(recipient: Address, options?: WriteOptions): Promise<TxResult>;
}

function assertAddress(value: string, name: string): Address {
  if (typeof value !== "string" || !isAddress(value)) throw new PlucoSdkError(`Invalid ${name} address`);
  return getAddress(value);
}

function assertBytes32(value: string, name: string): Hex {
  if (typeof value !== "string" || !isHex(value, { strict: true }) || value.length !== 66) {
    throw new PlucoSdkError(`Invalid ${name}: expected a 32-byte hex string`);
  }
  return value;
}

const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

/**
 * A voucher signature the contract can accept. The voucher signer may be an
 * EOA or an ERC-1271 contract wallet (core uses SignatureChecker): EOA
 * signatures are 65-byte (r, s, v) or 64-byte EIP-2098 compact (r, vs),
 * with r and s in range and s in the lower half of the curve order
 * (OpenZeppelin ECDSA rejects malleable high-s signatures and any v other
 * than 27/28), so those shapes are fully checked here. Longer signatures
 * can only be ERC-1271 contract-wallet signatures, whose validity the
 * signer contract itself decides on-chain; they pass through unchecked
 * beyond being well-formed hex. Shorter than 64 bytes can be neither.
 */
function assertSignature(value: string): Hex {
  if (typeof value !== "string" || !isHex(value, { strict: true }) || value.length < 130 || value.length % 2 !== 0) {
    throw new PlucoSdkError("Invalid signature: expected a 64- or 65-byte ECDSA signature or a longer ERC-1271 signature");
  }
  if (value.length > 132) return value;
  const r = BigInt(`0x${value.slice(2, 66)}`);
  let s: bigint;
  if (value.length === 132) {
    s = BigInt(`0x${value.slice(66, 130)}`);
    const v = Number.parseInt(value.slice(130, 132), 16);
    if (v !== 27 && v !== 28) throw new PlucoSdkError("Invalid signature: v must be 27 or 28");
  } else {
    // EIP-2098: top bit of vs is the y-parity, the rest is s.
    s = BigInt(`0x${value.slice(66, 130)}`) & ((1n << 255n) - 1n);
  }
  if (r === 0n || r >= SECP256K1_N) throw new PlucoSdkError("Invalid signature: r out of range");
  if (s === 0n || s > SECP256K1_N / 2n) {
    throw new PlucoSdkError("Invalid signature: s out of range (malleable high-s signatures revert on-chain)");
  }
  return value;
}

const UINT256_MAX = 2n ** 256n - 1n;

function assertUint(value: bigint | number, name: string): bigint {
  if (typeof value === "number" && Number.isSafeInteger(value)) value = BigInt(value);
  if (typeof value !== "bigint") {
    throw new PlucoSdkError(`Invalid ${name}: expected a bigint or safe integer (ids/amounts above 2^53 need bigint)`);
  }
  if (value < 0n) throw new PlucoSdkError(`Invalid ${name}: must not be negative`);
  if (value > UINT256_MAX) throw new PlucoSdkError(`Invalid ${name}: out of uint256 range`);
  return value;
}

function assertPositiveUint(value: bigint | number, name: string): bigint {
  const parsed = assertUint(value, name);
  if (parsed === 0n) throw new PlucoSdkError(`Invalid ${name}: must be greater than zero`);
  return parsed;
}

function assertWriteOptions(options?: WriteOptions): Required<Pick<WriteOptions, "simulate" | "waitForReceipt">> & {
  confirmations: number | undefined;
} {
  if (options === undefined) return { simulate: false, waitForReceipt: false, confirmations: undefined };
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new PlucoSdkError("Invalid write options: expected an object");
  }
  // A typo'd key (e.g. waitForReciept) must not silently drop the option.
  for (const key of Object.keys(options)) {
    if (key !== "simulate" && key !== "waitForReceipt" && key !== "confirmations") {
      throw new PlucoSdkError(`Invalid write options: unknown option "${key}"`);
    }
  }
  const { simulate = false, waitForReceipt = false, confirmations } = options;
  if (typeof simulate !== "boolean") throw new PlucoSdkError("Invalid simulate option: expected a boolean");
  if (typeof waitForReceipt !== "boolean") throw new PlucoSdkError("Invalid waitForReceipt option: expected a boolean");
  if (confirmations !== undefined && (!Number.isSafeInteger(confirmations) || confirmations <= 0)) {
    throw new PlucoSdkError("Invalid confirmations option: expected a positive integer");
  }
  return { simulate, waitForReceipt: waitForReceipt || confirmations !== undefined, confirmations };
}

/**
 * Create a storefront client for `address` on the clients' chain.
 * Throws if `address` is not a valid Ethereum address.
 */
export function createStorefront<
  TPublicChain extends Chain | undefined = Chain | undefined,
  TWalletChain extends Chain | undefined = Chain | undefined,
>(
  publicClient: PublicClient<Transport, TPublicChain>,
  walletClient: WalletClient<Transport, TWalletChain, Account>,
  address: Address,
): StorefrontClient {
  if (
    !publicClient ||
    typeof publicClient.readContract !== "function" ||
    typeof publicClient.simulateContract !== "function" ||
    typeof publicClient.waitForTransactionReceipt !== "function" ||
    typeof publicClient.getChainId !== "function"
  ) {
    throw new PlucoSdkError("Invalid publicClient: expected a viem PublicClient");
  }
  if (
    !walletClient ||
    typeof walletClient.writeContract !== "function" ||
    typeof walletClient.signTypedData !== "function" ||
    !walletClient.account
  ) {
    throw new PlucoSdkError("Invalid walletClient: expected a viem WalletClient with an account");
  }
  if (publicClient.chain && walletClient.chain && publicClient.chain.id !== walletClient.chain.id) {
    throw new PlucoSdkError(
      `Public client is on chain ${publicClient.chain.id} but wallet client is on chain ${walletClient.chain.id}; ` +
        "reads, simulation and writes would target different networks",
      "CHAIN_MISMATCH",
    );
  }
  if (typeof address !== "string" || !isAddress(address)) {
    throw new PlucoSdkError("Invalid storefront address");
  }
  const storefront = getAddress(address);
  if (storefront === zeroAddress) {
    // A write to the zero address "succeeds" as a plain transfer: a payable
    // mint would burn its value instead of minting.
    throw new PlucoSdkError("Invalid storefront address: must not be the zero address");
  }

  // viem client types are invariant in their chain parameter; the runtime
  // checks above are what actually guard the pairing.
  const pub = publicClient as unknown as PublicClient;
  const wallet = walletClient as unknown as WalletClient<Transport, Chain | undefined, Account>;

  async function write(
    functionName: "reserve" | "mintOnPurchase" | "invalidateVouchers" | "withdraw" | "withdrawTo",
    args: readonly unknown[],
    value: bigint | undefined,
    options?: WriteOptions,
  ): Promise<TxResult> {
    const opts = assertWriteOptions(options);
    if (opts.simulate) {
      await pub.simulateContract({
        address: storefront,
        abi: storefrontAbi,
        functionName,
        args,
        account: wallet.account,
        value,
      } as never);
    }
    const hash = await wallet.writeContract({
      account: wallet.account,
      chain: wallet.chain,
      address: storefront,
      abi: storefrontAbi,
      functionName,
      args,
      value,
    } as never);
    if (!opts.waitForReceipt) return { hash };
    const receipt = await pub.waitForTransactionReceipt({ hash, confirmations: opts.confirmations });
    if (receipt.status === "reverted") throw new TransactionRevertedError(hash, receipt);
    return { hash, receipt };
  }

  const client: StorefrontClient = {
    address: storefront,

    async getRange(rangeId: bigint): Promise<Range> {
      const id = assertUint(rangeId, "rangeId");
      const result = (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "ranges",
        args: [id],
      })) as readonly [Hex, Address, Address, bigint, bigint, bigint, bigint];
      const [voucherHash, creator, buyer, start, end, price, expiresAt] = result;
      return { voucherHash, creator, buyer, start, end, price, expiresAt };
    },

    async getVoucherRange(voucherHash: Hex): Promise<bigint> {
      assertBytes32(voucherHash, "voucherHash");
      return (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "voucherRange",
        args: [voucherHash],
      })) as bigint;
    },

    async isVoucherUsed(voucherHash: Hex): Promise<boolean> {
      assertBytes32(voucherHash, "voucherHash");
      return (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "usedVouchers",
        args: [voucherHash],
      })) as boolean;
    },

    async isVoucherInvalidated(voucherHash: Hex): Promise<boolean> {
      assertBytes32(voucherHash, "voucherHash");
      return (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "invalidatedVouchers",
        args: [voucherHash],
      })) as boolean;
    },

    async isNonceUsed(nonce: bigint): Promise<boolean> {
      return (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "usedNonces",
        args: [assertUint(nonce, "nonce")],
      })) as boolean;
    },

    async getTokenRange(tokenId: bigint): Promise<bigint> {
      return (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "tokenRange",
        args: [assertUint(tokenId, "tokenId")],
      })) as bigint;
    },

    async getTokenCreator(tokenId: bigint): Promise<Address> {
      return (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "tokenCreator",
        args: [assertUint(tokenId, "tokenId")],
      })) as Address;
    },

    async getCredits(account: Address): Promise<bigint> {
      return (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "credits",
        args: [assertAddress(account, "account")],
      })) as bigint;
    },

    async royaltyInfo(tokenId: bigint, salePrice: bigint): Promise<RoyaltyInfo> {
      const [receiver, royaltyAmount] = (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "royaltyInfo",
        args: [assertUint(tokenId, "tokenId"), assertUint(salePrice, "salePrice")],
      })) as readonly [Address, bigint];
      return { receiver, royaltyAmount };
    },

    async getFeeBps(): Promise<number> {
      return Number(
        (await pub.readContract({ address: storefront, abi: storefrontAbi, functionName: "feeBps" })) as bigint,
      );
    },

    async getRoyaltyBps(): Promise<number> {
      return Number(
        (await pub.readContract({
          address: storefront,
          abi: storefrontAbi,
          functionName: "royaltyBps",
        })) as bigint,
      );
    },

    async getTreasury(): Promise<Address> {
      return (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "treasury",
      })) as Address;
    },

    async getVoucherSigner(): Promise<Address> {
      return (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "voucherSigner",
      })) as Address;
    },

    async getOwner(): Promise<Address> {
      return (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "owner",
      })) as Address;
    },

    async getTotalSupply(): Promise<bigint> {
      return (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "totalSupply",
      })) as bigint;
    },

    async getRangeCount(): Promise<bigint> {
      return (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "rangeCount",
      })) as bigint;
    },

    async getMaxSupply(): Promise<bigint> {
      return (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "maxSupply",
      })) as bigint;
    },

    async getMaxRangeSize(): Promise<bigint> {
      return (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "maxRangeSize",
      })) as bigint;
    },

    async isMinted(tokenId: bigint): Promise<boolean> {
      return (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "mintedToken",
        args: [assertUint(tokenId, "tokenId")],
      })) as boolean;
    },

    async getTokenURI(tokenId: bigint): Promise<string> {
      return (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "tokenURI",
        args: [assertUint(tokenId, "tokenId")],
      })) as string;
    },

    async getName(): Promise<string> {
      return (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "name",
      })) as string;
    },

    async getSymbol(): Promise<string> {
      return (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "symbol",
      })) as string;
    },

    async domainSeparator(): Promise<Hex> {
      return (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "domainSeparator",
      })) as Hex;
    },

    async hashVoucher(voucher: Voucher): Promise<Hex> {
      return (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "hashVoucher",
        args: [normalizeVoucher(voucher)],
      })) as Hex;
    },

    async signVoucher(voucher: Voucher): Promise<Hex> {
      const chainId = wallet.chain?.id ?? (await pub.getChainId());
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
      if (!args || typeof args !== "object") throw new PlucoSdkError("Invalid mintOnPurchase args: expected an object");
      // Range ids start at 1, token ids start at 1 and a reserved range price
      // is always > 0, so zero in any of these can only revert on-chain.
      const rangeId = assertPositiveUint(args.rangeId, "rangeId");
      const tokenId = assertPositiveUint(args.tokenId, "tokenId");
      const value = assertPositiveUint(args.value, "value");
      const tokenURI = args.tokenURI;
      if (typeof tokenURI !== "string" || tokenURI.length === 0 || /[\s\u0000-\u001f\u007f]/.test(tokenURI)) {
        throw new PlucoSdkError("Invalid tokenURI: expected a non-empty URI without whitespace or control characters");
      }
      return {
        data: encodeFunctionData({
          abi: storefrontAbi,
          functionName: "mintOnPurchase",
          args: [rangeId, tokenId, tokenURI],
        }),
        value,
      };
    },

    prepareInvalidateVouchers(voucherHashes: Hex[]): Hex {
      if (!Array.isArray(voucherHashes) || voucherHashes.length === 0) {
        throw new PlucoSdkError("Invalid voucherHashes: expected a non-empty array");
      }
      const hashes = voucherHashes.map((hash, i) => assertBytes32(hash, `voucherHashes[${i}]`));
      const seen = new Set<string>();
      for (const [i, hash] of hashes.entries()) {
        const key = hash.toLowerCase();
        if (key === `0x${"0".repeat(64)}`) {
          throw new PlucoSdkError(`Invalid voucherHashes[${i}]: must not be the zero hash`);
        }
        if (seen.has(key)) throw new PlucoSdkError(`Invalid voucherHashes[${i}]: duplicate voucher hash`);
        seen.add(key);
      }
      return encodeFunctionData({
        abi: storefrontAbi,
        functionName: "invalidateVouchers",
        args: [hashes],
      });
    },

    prepareWithdraw(): Hex {
      return encodeFunctionData({ abi: storefrontAbi, functionName: "withdraw", args: [] });
    },

    prepareWithdrawTo(recipient: Address): Hex {
      const to = assertAddress(recipient, "recipient");
      if (to === zeroAddress) {
        throw new PlucoSdkError("Invalid recipient address: must not be the zero address");
      }
      return encodeFunctionData({ abi: storefrontAbi, functionName: "withdrawTo", args: [to] });
    },

    async reserve(voucher: Voucher, signature: Hex, options?: WriteOptions): Promise<TxResult> {
      return write("reserve", [normalizeVoucher(voucher), assertSignature(signature)], undefined, options);
    },

    async mintOnPurchase(args: MintOnPurchaseArgs, options?: WriteOptions): Promise<TxResult> {
      // Validate and capture every field exactly once, then write by name so
      // simulate/receipt work. (Re-reading args after validation would let a
      // getter swap in different values than the ones that were checked.)
      if (!args || typeof args !== "object") throw new PlucoSdkError("Invalid mintOnPurchase args: expected an object");
      const captured: MintOnPurchaseArgs = {
        rangeId: args.rangeId,
        tokenId: args.tokenId,
        tokenURI: args.tokenURI,
        value: args.value,
      };
      const { value } = client.prepareMintOnPurchase(captured);
      return write(
        "mintOnPurchase",
        [assertPositiveUint(captured.rangeId, "rangeId"), assertPositiveUint(captured.tokenId, "tokenId"), captured.tokenURI],
        value,
        options,
      );
    },

    async invalidateVouchers(voucherHashes: Hex[], options?: WriteOptions): Promise<TxResult> {
      const captured = Array.isArray(voucherHashes) ? [...voucherHashes] : voucherHashes;
      client.prepareInvalidateVouchers(captured);
      return write("invalidateVouchers", [captured], undefined, options);
    },

    async withdraw(options?: WriteOptions): Promise<TxResult> {
      return write("withdraw", [], undefined, options);
    },

    async withdrawTo(recipient: Address, options?: WriteOptions): Promise<TxResult> {
      // Validate via the encoder (zero/malformed recipient), then write by name.
      client.prepareWithdrawTo(recipient);
      return write("withdrawTo", [assertAddress(recipient, "recipient")], undefined, options);
    },
  };

  return client;
}
