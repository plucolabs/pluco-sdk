import {
  encodeFunctionData,
  getAddress,
  isAddress,
  isHex,
  parseEventLogs,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
  type WalletClient,
  type Account,
  type Chain,
  type Transport,
} from "viem";
import { storefrontAbi } from "./abi.js";
import { PlucoSdkError, TransactionRevertedError } from "./errors.js";
import { MAX_FEE_BPS, MAX_ROYALTY_BPS } from "./fees.js";
import { MAX_INVALIDATE_BATCH, MAX_RANGE_SIZE, validateContractURI, validateTokenURI } from "./limits.js";
import type {
  ContractURIUpdatedEvent,
  Eip712Domain,
  MintOnPurchaseArgs,
  Range,
  RangeReservedEvent,
  ReserveResult,
  RoyaltyInfo,
  TxResult,
  Voucher,
  WriteOptions,
} from "./types.js";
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
  /**
   * EIP-2981 royalty receiver and amount for a token sale price. Unminted
   * token ids return the zero address and 0 (core 81006f9), never a
   * creator/owner fallback.
   */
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
  /** Number of storefront tokens an account owns (zero account rejected: it reverts on-chain). */
  balanceOf(owner: Address): Promise<bigint>;
  /** Current owner of a minted token (reverts on-chain for unminted ids). */
  ownerOf(tokenId: bigint): Promise<Address>;
  /** Account approved to transfer a token, or the zero address (reverts for unminted ids). */
  getApproved(tokenId: bigint): Promise<Address>;
  /** True when `operator` may transfer all of `owner`'s storefront tokens. */
  isApprovedForAll(owner: Address, operator: Address): Promise<boolean>;
  /** ERC-165 feature detection; see `INTERFACE_IDS` for the ids this contract supports. */
  supportsInterface(interfaceId: Hex): Promise<boolean>;
  /** ERC-5267 EIP-712 domain fields, to verify name/version/chain/contract before signing. */
  eip712Domain(): Promise<Eip712Domain>;
  /** ERC-721 collection name. */
  getName(): Promise<string>;
  /** ERC-721 collection symbol. */
  getSymbol(): Promise<string>;
  /** Collection-level metadata URI (`contractURI()`, core 81006f9); empty when unset/cleared. */
  getContractURI(): Promise<string>;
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
  /** Encode calldata for owner-only `setFeeBps`; above the 1000 bps cap rejected client-side. */
  prepareSetFeeBps(feeBps: number | bigint): Hex;
  /** Encode calldata for owner-only `setRoyaltyBps`; above the 2000 bps cap rejected client-side. */
  prepareSetRoyaltyBps(royaltyBps: number | bigint): Hex;
  /** Encode calldata for owner-only `setTreasury`; zero address rejected client-side. */
  prepareSetTreasury(treasury: Address): Hex;
  /** Encode calldata for owner-only `setVoucherSigner`; zero address rejected client-side. */
  prepareSetVoucherSigner(voucherSigner: Address): Hex;
  /** Encode calldata for owner-only `setContractURI`; >512 UTF-8 bytes rejected client-side (empty clears). */
  prepareSetContractURI(uri: string): Hex;
  /**
   * Send a `reserve` transaction and return its hash (and receipt if
   * requested). With a receipt, `rangeId` is parsed from the
   * `RangeReserved` log.
   */
  reserve(voucher: Voucher, signature: Hex, options?: WriteOptions): Promise<ReserveResult>;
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
  /** Owner-only: set the protocol fee in bps (250 = 2.5%, hard cap 1000). */
  setFeeBps(feeBps: number | bigint, options?: WriteOptions): Promise<TxResult>;
  /** Owner-only: set the EIP-2981 royalty in bps (hard cap 2000). */
  setRoyaltyBps(royaltyBps: number | bigint, options?: WriteOptions): Promise<TxResult>;
  /** Owner-only: set the treasury credited with protocol fees (zero rejected client-side). */
  setTreasury(treasury: Address, options?: WriteOptions): Promise<TxResult>;
  /**
   * Owner-only: set the voucher signer (zero rejected client-side).
   * Vouchers signed by the previous signer stop verifying immediately.
   */
  setVoucherSigner(voucherSigner: Address, options?: WriteOptions): Promise<TxResult>;
  /** Owner-only: set the collection-level metadata URI (empty clears; cap 512 UTF-8 bytes). */
  setContractURI(uri: string, options?: WriteOptions): Promise<TxResult>;
  /** Range id from a reserve receipt's `RangeReserved` log, if present. */
  rangeIdFromReceipt(receipt: TransactionReceipt): bigint | undefined;
  /** Full `RangeReserved` event (incl. voucher `buyer`) from a receipt, if present. */
  rangeReservedFromReceipt(receipt: TransactionReceipt): RangeReservedEvent | undefined;
  /** `ContractURIUpdated` event from a receipt, if present. */
  contractURIUpdatedFromReceipt(receipt: TransactionReceipt): ContractURIUpdatedEvent | undefined;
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

function assertNonZeroAddress(value: string, name: string): Address {
  const address = assertAddress(value, name);
  if (address === zeroAddress) {
    throw new PlucoSdkError(`Invalid ${name} address: must not be the zero address`);
  }
  return address;
}

function assertBpsArg(value: number | bigint, name: string, max: number): bigint {
  const parsed =
    typeof value === "bigint" ? value : typeof value === "number" && Number.isSafeInteger(value) ? BigInt(value) : null;
  if (parsed === null || parsed < 0n || parsed > BigInt(max)) {
    throw new PlucoSdkError(`Invalid ${name}: expected an integer between 0 and ${max} bps`);
  }
  return parsed;
}

function assertBytes4(value: string, name: string): Hex {
  if (typeof value !== "string" || !isHex(value, { strict: true }) || value.length !== 10) {
    throw new PlucoSdkError(`Invalid ${name}: expected a 4-byte hex string (e.g. "0x80ac58cd")`);
  }
  return value;
}

/**
 * Full `RangeReserved` event of a `reserve` transaction, parsed from the receipt's
 * `RangeReserved` log emitted by `storefrontAddress`. Returns `undefined`
 * when the receipt carries no such log (reverted, wrong contract, or a
 * different call) instead of guessing. Logs from other contracts in the
 * same receipt (e.g. a batched/multisig execution) are ignored.
 */
export function rangeReservedFromReceipt(
  receipt: TransactionReceipt,
  storefrontAddress: Address,
): RangeReservedEvent | undefined {
  const storefront = assertAddress(storefrontAddress, "storefront");
  if (!receipt || typeof receipt !== "object" || !Array.isArray(receipt.logs)) {
    throw new PlucoSdkError("Invalid receipt: expected a transaction receipt with a logs array");
  }
  const logs = receipt.logs.filter(
    (log) => typeof log?.address === "string" && log.address.toLowerCase() === storefront.toLowerCase(),
  );
  const [event] = parseEventLogs({ abi: storefrontAbi, eventName: "RangeReserved", logs, strict: false });
  if (!event) return undefined;
  const args = event.args as unknown as RangeReservedEvent;
  return {
    rangeId: args.rangeId,
    voucherHash: args.voucherHash,
    creator: assertAddress(args.creator, "range creator"),
    // Buyer restriction from the voucher (zero = open); non-indexed since core 9a7c378.
    buyer: assertAddress(args.buyer, "range buyer"),
    rangeStart: args.rangeStart,
    rangeEnd: args.rangeEnd,
    price: args.price,
    expiresAt: BigInt(args.expiresAt),
  };
}

/** `ContractURIUpdated` event emitted by `storefrontAddress` in a receipt, if any. */
export function contractURIUpdatedFromReceipt(
  receipt: TransactionReceipt,
  storefrontAddress: Address,
): ContractURIUpdatedEvent | undefined {
  const storefront = assertAddress(storefrontAddress, "storefront");
  if (!receipt || typeof receipt !== "object" || !Array.isArray(receipt.logs)) {
    throw new PlucoSdkError("Invalid receipt: expected a transaction receipt with a logs array");
  }
  const logs = receipt.logs.filter(
    (log) => typeof log?.address === "string" && log.address.toLowerCase() === storefront.toLowerCase(),
  );
  const [event] = parseEventLogs({ abi: storefrontAbi, eventName: "ContractURIUpdated", logs, strict: false });
  if (!event) return undefined;
  return { uri: (event.args as unknown as ContractURIUpdatedEvent).uri };
}

export function rangeIdFromReceipt(
  receipt: TransactionReceipt,
  storefrontAddress: Address,
): bigint | undefined {
  return rangeReservedFromReceipt(receipt, storefrontAddress)?.rangeId;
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
    functionName:
      | "reserve"
      | "mintOnPurchase"
      | "invalidateVouchers"
      | "withdraw"
      | "withdrawTo"
      | "setFeeBps"
      | "setRoyaltyBps"
      | "setTreasury"
      | "setVoucherSigner"
      | "setContractURI",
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
      // Address reads are always returned EIP-55 checksummed, whatever case
      // the transport/mock decoded them in, so callers can compare exactly.
      return {
        voucherHash,
        creator: assertAddress(creator, "range creator"),
        buyer: assertAddress(buyer, "range buyer"),
        start,
        end,
        price,
        expiresAt,
      };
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
      return assertAddress((await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "tokenCreator",
        args: [assertUint(tokenId, "tokenId")],
      })) as Address, "token creator");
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
      return { receiver: assertAddress(receiver, "royalty receiver"), royaltyAmount };
    },

    async getFeeBps(): Promise<number> {
      const feeBps = (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "feeBps",
      })) as bigint;
      // A real PlucoStorefront caps this at MAX_FEE_BPS; anything above means
      // the address is not a storefront, and Number() could also lose
      // precision on a hostile uint96. Fail loudly instead of quoting wrong.
      if (feeBps < 0n || feeBps > BigInt(MAX_FEE_BPS)) {
        throw new PlucoSdkError(`Unexpected feeBps ${feeBps}: above the storefront cap of ${MAX_FEE_BPS} bps`);
      }
      return Number(feeBps);
    },

    async getRoyaltyBps(): Promise<number> {
      const royaltyBps = (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "royaltyBps",
      })) as bigint;
      if (royaltyBps < 0n || royaltyBps > BigInt(MAX_ROYALTY_BPS)) {
        throw new PlucoSdkError(
          `Unexpected royaltyBps ${royaltyBps}: above the storefront cap of ${MAX_ROYALTY_BPS} bps`,
        );
      }
      return Number(royaltyBps);
    },

    async getTreasury(): Promise<Address> {
      return assertAddress((await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "treasury",
      })) as Address, "treasury");
    },

    async getVoucherSigner(): Promise<Address> {
      return assertAddress((await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "voucherSigner",
      })) as Address, "voucher signer");
    },

    async getOwner(): Promise<Address> {
      return assertAddress((await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "owner",
      })) as Address, "owner");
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
      const maxRangeSize = (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "maxRangeSize",
      })) as bigint;
      // Core 81006f9 caps maxRangeSize at 1000 in the constructor; anything
      // above means the address is not a current storefront.
      if (maxRangeSize < 1n || maxRangeSize > BigInt(MAX_RANGE_SIZE)) {
        throw new PlucoSdkError(
          `Unexpected maxRangeSize ${maxRangeSize}: outside the storefront range 1..${MAX_RANGE_SIZE}`,
        );
      }
      return maxRangeSize;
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
      // Token ids start at 1; tokenURI(0) can only revert on-chain.
      return (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "tokenURI",
        args: [assertPositiveUint(tokenId, "tokenId")],
      })) as string;
    },

    async balanceOf(owner: Address): Promise<bigint> {
      return (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "balanceOf",
        args: [assertNonZeroAddress(owner, "owner")],
      })) as bigint;
    },

    async ownerOf(tokenId: bigint): Promise<Address> {
      return assertAddress((await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "ownerOf",
        args: [assertPositiveUint(tokenId, "tokenId")],
      })) as Address, "token owner");
    },

    async getApproved(tokenId: bigint): Promise<Address> {
      return assertAddress((await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "getApproved",
        args: [assertPositiveUint(tokenId, "tokenId")],
      })) as Address, "approved");
    },

    async isApprovedForAll(owner: Address, operator: Address): Promise<boolean> {
      return (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "isApprovedForAll",
        args: [assertAddress(owner, "owner"), assertAddress(operator, "operator")],
      })) as boolean;
    },

    async supportsInterface(interfaceId: Hex): Promise<boolean> {
      return (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "supportsInterface",
        args: [assertBytes4(interfaceId, "interfaceId")],
      })) as boolean;
    },

    async eip712Domain(): Promise<Eip712Domain> {
      const [fields, name, version, chainId, verifyingContract, salt, extensions] = (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "eip712Domain",
      })) as readonly [Hex, string, string, bigint, Address, Hex, readonly bigint[]];
      if (chainId <= 0n || chainId > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new PlucoSdkError(`Unexpected eip712Domain chainId ${chainId}: not a safe positive integer`);
      }
      return {
        fields,
        name,
        version,
        chainId: Number(chainId),
        verifyingContract: assertAddress(verifyingContract, "verifying contract"),
        salt,
        extensions: [...extensions],
      };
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

    async getContractURI(): Promise<string> {
      return (await pub.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "contractURI",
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
      if (!args || typeof args !== "object" || Array.isArray(args)) {
        throw new PlucoSdkError("Invalid mintOnPurchase args: expected an object");
      }
      // A typo'd extra field must not be silently dropped (same rule as
      // WriteOptions and voucher fields).
      for (const key of Object.keys(args)) {
        if (key !== "rangeId" && key !== "tokenId" && key !== "tokenURI" && key !== "value") {
          throw new PlucoSdkError(`Invalid mintOnPurchase args: unknown field "${key}"`);
        }
      }
      // Range ids start at 1, token ids start at 1 and a reserved range price
      // is always > 0, so zero in any of these can only revert on-chain.
      const rangeId = assertPositiveUint(args.rangeId, "rangeId");
      const tokenId = assertPositiveUint(args.tokenId, "tokenId");
      const value = assertPositiveUint(args.value, "value");
      // Non-empty, no whitespace/control, ≤512 UTF-8 bytes (TokenURITooLong).
      const tokenURI = validateTokenURI(args.tokenURI);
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
      if (voucherHashes.length > MAX_INVALIDATE_BATCH) {
        throw new PlucoSdkError(
          `Invalid voucherHashes: ${voucherHashes.length} hashes exceeds the on-chain batch cap of ${MAX_INVALIDATE_BATCH}`,
        );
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

    prepareSetFeeBps(feeBps: number | bigint): Hex {
      return encodeFunctionData({
        abi: storefrontAbi,
        functionName: "setFeeBps",
        args: [assertBpsArg(feeBps, "feeBps", MAX_FEE_BPS)],
      });
    },

    prepareSetRoyaltyBps(royaltyBps: number | bigint): Hex {
      return encodeFunctionData({
        abi: storefrontAbi,
        functionName: "setRoyaltyBps",
        args: [assertBpsArg(royaltyBps, "royaltyBps", MAX_ROYALTY_BPS)],
      });
    },

    prepareSetTreasury(treasury: Address): Hex {
      return encodeFunctionData({
        abi: storefrontAbi,
        functionName: "setTreasury",
        args: [assertNonZeroAddress(treasury, "treasury")],
      });
    },

    prepareSetVoucherSigner(voucherSigner: Address): Hex {
      return encodeFunctionData({
        abi: storefrontAbi,
        functionName: "setVoucherSigner",
        args: [assertNonZeroAddress(voucherSigner, "voucherSigner")],
      });
    },

    prepareSetContractURI(uri: string): Hex {
      return encodeFunctionData({
        abi: storefrontAbi,
        functionName: "setContractURI",
        args: [validateContractURI(uri)],
      });
    },

    async reserve(voucher: Voucher, signature: Hex, options?: WriteOptions): Promise<ReserveResult> {
      const result = await write("reserve", [normalizeVoucher(voucher), assertSignature(signature)], undefined, options);
      if (!result.receipt) return result;
      const rangeReserved = rangeReservedFromReceipt(result.receipt, storefront);
      return rangeReserved === undefined
        ? result
        : { ...result, rangeId: rangeReserved.rangeId, rangeReserved };
    },

    async mintOnPurchase(args: MintOnPurchaseArgs, options?: WriteOptions): Promise<TxResult> {
      // Validate and capture every field exactly once, then write by name so
      // simulate/receipt work. (Re-reading args after validation would let a
      // getter swap in different values than the ones that were checked.)
      if (!args || typeof args !== "object" || Array.isArray(args)) {
        throw new PlucoSdkError("Invalid mintOnPurchase args: expected an object");
      }
      for (const key of Object.keys(args)) {
        if (key !== "rangeId" && key !== "tokenId" && key !== "tokenURI" && key !== "value") {
          throw new PlucoSdkError(`Invalid mintOnPurchase args: unknown field "${key}"`);
        }
      }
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

    async setFeeBps(feeBps: number | bigint, options?: WriteOptions): Promise<TxResult> {
      client.prepareSetFeeBps(feeBps);
      return write("setFeeBps", [assertBpsArg(feeBps, "feeBps", MAX_FEE_BPS)], undefined, options);
    },

    async setRoyaltyBps(royaltyBps: number | bigint, options?: WriteOptions): Promise<TxResult> {
      client.prepareSetRoyaltyBps(royaltyBps);
      return write("setRoyaltyBps", [assertBpsArg(royaltyBps, "royaltyBps", MAX_ROYALTY_BPS)], undefined, options);
    },

    async setTreasury(treasury: Address, options?: WriteOptions): Promise<TxResult> {
      client.prepareSetTreasury(treasury);
      return write("setTreasury", [assertNonZeroAddress(treasury, "treasury")], undefined, options);
    },

    async setVoucherSigner(voucherSigner: Address, options?: WriteOptions): Promise<TxResult> {
      client.prepareSetVoucherSigner(voucherSigner);
      return write("setVoucherSigner", [assertNonZeroAddress(voucherSigner, "voucherSigner")], undefined, options);
    },

    async setContractURI(uri: string, options?: WriteOptions): Promise<TxResult> {
      client.prepareSetContractURI(uri);
      return write("setContractURI", [validateContractURI(uri)], undefined, options);
    },

    rangeIdFromReceipt(receipt: TransactionReceipt): bigint | undefined {
      return rangeIdFromReceipt(receipt, storefront);
    },

    rangeReservedFromReceipt(receipt: TransactionReceipt): RangeReservedEvent | undefined {
      return rangeReservedFromReceipt(receipt, storefront);
    },

    contractURIUpdatedFromReceipt(receipt: TransactionReceipt): ContractURIUpdatedEvent | undefined {
      return contractURIUpdatedFromReceipt(receipt, storefront);
    },
  };

  return client;
}
