import {
  encodeFunctionData,
  zeroAddress,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
  type Transport,
  type WalletClient,
} from "viem";
import { marketplaceAbi } from "./abi.js";
import { PlucoSdkError } from "./errors.js";
import {
  assertAddress,
  assertArgsObject,
  assertBps,
  assertKnownFields,
  assertNonZeroAddress,
  assertPositiveUint,
  assertUint,
  assertUint64,
  bindClients,
  eventsFromReceipt,
  readBpsCapped,
  readContract,
  sendWrite,
  type BoundClients,
} from "./internal.js";
import { MARKETPLACE_MAX_FEE_BPS, validatePageLimit } from "./limits.js";
import type {
  AcceptOfferResult,
  BuyResult,
  DelistedEvent,
  GuardedBuyArgs,
  Listing,
  MakeOfferArgs,
  MakeOfferResult,
  Offer,
  OfferAcceptedEvent,
  OfferMadeEvent,
  SoldEvent,
  TxResult,
  WriteOptions,
} from "./types.js";

/**
 * Typed client bound to one deployed PlucoMarketplace (core 9a7c378).
 *
 * Buying: prefer the guarded {@link MarketplaceClient.buy} /
 * {@link MarketplaceClient.prepareBuy} — they call
 * `buy(listingId, maxPrice, expectedPaymentToken)`, so a front-run price
 * increase reverts `PriceAboveMax` and a payment-token change reverts
 * `PaymentTokenMismatch` instead of settling at terms the buyer never saw.
 * The legacy unguarded `buy(listingId)` is exposed only as the explicitly
 * named `buyUnguarded` / `prepareBuyUnguarded`.
 *
 * `Delisted` fires on every listing close (cancel, buy, acceptOffer closing
 * the token's listing, re-listing over an existing listing) — see
 * {@link DelistedEvent}. `renounceOwnership()` always reverts
 * `RenounceDisabled` on-chain and is deliberately not wrapped.
 */
export interface MarketplaceClient {
  /** Checksummed marketplace contract address. */
  address: Address;
  /** Read a listing by id (inactive/never-created ids read as zeroed + `active: false`). */
  getListing(listingId: bigint | number): Promise<Listing>;
  /** Read an offer by id. */
  getOffer(offerId: bigint | number): Promise<Offer>;
  /** Active listing id for a token, or 0 when none (`activeListing` stores id + 1). */
  getActiveListingId(collection: Address, tokenId: bigint | number): Promise<bigint>;
  /** Withdrawable credit of `account` in `paymentToken` (zero address = ETH). */
  creditsOf(paymentToken: Address, account: Address): Promise<bigint>;
  /** Current protocol fee in bps (250 at deployment; owner-adjustable, cap 500). */
  getFeeBps(): Promise<number>;
  /** Treasury address credited with protocol fees. */
  getTreasury(): Promise<Address>;
  /** Registry the marketplace checks collection activity against. */
  getRegistry(): Promise<Address>;
  /** Contract owner. */
  getOwner(): Promise<Address>;
  /** Listings ever created; also the latest listing id. */
  getListingCount(): Promise<bigint>;
  /** Offers ever created; also the latest offer id. */
  getOfferCount(): Promise<bigint>;
  /** True when an ERC-20 is whitelisted for new listings/offers. */
  isPaymentTokenAllowed(paymentToken: Address): Promise<boolean>;
  /** True while the owner has paused listing/buying/offers (withdrawals stay open). */
  isPaused(): Promise<boolean>;
  /** Paginated offer ids for a token (limit ≤100; filter inactive/expired). */
  getOffers(collection: Address, tokenId: bigint | number, offset: bigint | number, limit: bigint | number): Promise<bigint[]>;
  /** Encode calldata + value for the guarded buy (preferred). */
  prepareBuy(args: GuardedBuyArgs): { data: Hex; value: bigint };
  /** Encode calldata + value for the legacy unguarded buy. Prefer `prepareBuy`. */
  prepareBuyUnguarded(listingId: bigint | number, value?: bigint | number): { data: Hex; value: bigint };
  /** Encode calldata for `list` (ETH when `paymentToken` omitted/zero, else whitelisted ERC-20). */
  prepareList(args: ListArgs): Hex;
  /** Encode calldata for `updatePrice`. */
  prepareUpdatePrice(listingId: bigint | number, price: bigint | number): Hex;
  /** Encode calldata for `cancel`. */
  prepareCancel(listingId: bigint | number): Hex;
  /** Encode calldata for `acceptOffer`. */
  prepareAcceptOffer(offerId: bigint | number): Hex;
  /** Encode calldata + value for `makeOffer` (value = amount for ETH, 0 for ERC-20). */
  prepareMakeOffer(args: MakeOfferArgs): { data: Hex; value: bigint };
  /** Encode calldata for `cancelOffer` (bidder-only; escrow becomes a credit). */
  prepareCancelOffer(offerId: bigint | number): Hex;
  /** Encode calldata for `expireOffer` (anyone, after expiry; escrow returns to bidder as a credit). */
  prepareExpireOffer(offerId: bigint | number): Hex;
  /** Encode `withdraw` (omit/zero `paymentToken` = ETH credits). */
  prepareWithdraw(paymentToken?: Address): Hex;
  /** Encode `withdrawTo` (omit/zero `paymentToken` = ETH credits). */
  prepareWithdrawTo(recipient: Address, paymentToken?: Address): Hex;
  /** Encode owner-only `pause`. */
  preparePause(): Hex;
  /** Encode owner-only `unpause`. */
  prepareUnpause(): Hex;
  /** Encode owner-only `setFee` (bps, cap 500). */
  prepareSetFee(feeBps: bigint | number): Hex;
  /** Encode owner-only `setPaymentToken` whitelist toggle. */
  prepareSetPaymentToken(paymentToken: Address, allowed: boolean): Hex;
  /** Encode owner-only `setRegistry`. */
  prepareSetRegistry(registry: Address): Hex;
  /** Encode owner-only `setTreasury`. */
  prepareSetTreasury(treasury: Address): Hex;
  /**
   * Guarded buy (preferred): reverts on-chain if the live price exceeds
   * `maxPrice` or the payment token differs from `expectedPaymentToken`.
   * With a waited receipt, `sold` and `delisted` are parsed from the logs.
   */
  buy(args: GuardedBuyArgs, options?: WriteOptions): Promise<BuyResult>;
  /** Legacy unguarded buy: settles at whatever price/token is live. Prefer `buy`. */
  buyUnguarded(listingId: bigint | number, value?: bigint | number, options?: WriteOptions): Promise<BuyResult>;
  /** List a token (seller must own it and have approved the marketplace). */
  list(args: ListArgs, options?: WriteOptions): Promise<TxResult>;
  /** Seller-only price update. */
  updatePrice(listingId: bigint | number, price: bigint | number, options?: WriteOptions): Promise<TxResult>;
  /** Seller-only cancel; emits `Delisted`. */
  cancel(listingId: bigint | number, options?: WriteOptions): Promise<TxResult>;
  /**
   * Accept a funded offer as the token's current owner. Also closes any
   * active listing for the token (`Delisted` before `OfferAccepted`).
   */
  acceptOffer(offerId: bigint | number, options?: WriteOptions): Promise<AcceptOfferResult>;
  /**
   * Place a fully escrowed offer (ETH: `amount` sent as value; ERC-20:
   * pulled exactly, approve the marketplace first). With a waited receipt,
   * `offerId` and `offerMade` are parsed from the `OfferMade` log.
   */
  makeOffer(args: MakeOfferArgs, options?: WriteOptions): Promise<MakeOfferResult>;
  /** Bidder-only cancel; escrow becomes a withdrawable credit. */
  cancelOffer(offerId: bigint | number, options?: WriteOptions): Promise<TxResult>;
  /** Anyone may expire an offer past `expiresAt`; escrow credits back to the bidder. */
  expireOffer(offerId: bigint | number, options?: WriteOptions): Promise<TxResult>;
  /** Withdraw your credits (omit/zero `paymentToken` = ETH). */
  withdraw(paymentToken?: Address, options?: WriteOptions): Promise<TxResult>;
  /** Withdraw your credits to `recipient` (omit/zero `paymentToken` = ETH). */
  withdrawTo(recipient: Address, paymentToken?: Address, options?: WriteOptions): Promise<TxResult>;
  /** Owner-only: pause listing/buying/offers (withdrawals stay open). */
  pause(options?: WriteOptions): Promise<TxResult>;
  /** Owner-only: unpause. */
  unpause(options?: WriteOptions): Promise<TxResult>;
  /** Owner-only: set protocol fee bps (cap 500; deployment default 250 = 2.5%). */
  setFee(feeBps: bigint | number, options?: WriteOptions): Promise<TxResult>;
  /** Owner-only: whitelist/de-whitelist an ERC-20 payment token. */
  setPaymentToken(paymentToken: Address, allowed: boolean, options?: WriteOptions): Promise<TxResult>;
  /** Owner-only: point the marketplace at a registry contract. */
  setRegistry(registry: Address, options?: WriteOptions): Promise<TxResult>;
  /** Owner-only: set the fee treasury. */
  setTreasury(treasury: Address, options?: WriteOptions): Promise<TxResult>;
  /** `Delisted` events from a receipt (any close reason; see {@link DelistedEvent}). */
  delistedFromReceipt(receipt: TransactionReceipt): DelistedEvent[];
  /** `Sold` event from a receipt, if present. */
  soldFromReceipt(receipt: TransactionReceipt): SoldEvent | undefined;
  /** `OfferAccepted` event from a receipt, if present. */
  offerAcceptedFromReceipt(receipt: TransactionReceipt): OfferAcceptedEvent | undefined;
  /** `OfferMade` event from a receipt, if present. */
  offerMadeFromReceipt(receipt: TransactionReceipt): OfferMadeEvent | undefined;
}

/** Arguments for `list` / `prepareList`. */
export interface ListArgs {
  collection: Address;
  tokenId: bigint | number;
  price: bigint | number;
  /** Omit or zero address for an ETH listing; otherwise a whitelisted ERC-20. */
  paymentToken?: Address;
}

function normalizeGuardedBuy(args: GuardedBuyArgs): {
  listingId: bigint;
  maxPrice: bigint;
  expectedPaymentToken: Address;
  value: bigint;
} {
  assertArgsObject(args, "buy args");
  assertKnownFields(args, ["listingId", "maxPrice", "expectedPaymentToken", "value"], "buy args");
  const listingId = assertPositiveUint(args.listingId, "listingId");
  // Listing prices are always > 0, so maxPrice 0 can only revert PriceAboveMax.
  const maxPrice = assertPositiveUint(args.maxPrice, "maxPrice");
  const expectedPaymentToken = assertAddress(args.expectedPaymentToken, "expectedPaymentToken");
  const value = args.value === undefined ? 0n : assertUint(args.value, "value");
  if (expectedPaymentToken === zeroAddress) {
    // ETH: msg.value must equal the live price, which is ≤ maxPrice.
    if (value === 0n) {
      throw new PlucoSdkError("Invalid value: an ETH buy must send the exact listing price as value");
    }
    if (value > maxPrice) {
      throw new PlucoSdkError("Invalid value: exceeds maxPrice (the contract requires value == price ≤ maxPrice)");
    }
  } else if (value !== 0n) {
    throw new PlucoSdkError("Invalid value: an ERC-20 buy must send 0 ETH (the contract pulls the price)");
  }
  return { listingId, maxPrice, expectedPaymentToken, value };
}

function normalizeList(args: ListArgs): {
  collection: Address;
  tokenId: bigint;
  price: bigint;
  paymentToken: Address;
} {
  assertArgsObject(args, "list args");
  assertKnownFields(args, ["collection", "tokenId", "price", "paymentToken"], "list args");
  return {
    collection: assertNonZeroAddress(args.collection, "collection"),
    tokenId: assertUint(args.tokenId, "tokenId"),
    price: assertPositiveUint(args.price, "price"),
    paymentToken: args.paymentToken === undefined ? zeroAddress : assertAddress(args.paymentToken, "paymentToken"),
  };
}

function normalizeMakeOffer(args: MakeOfferArgs): {
  collection: Address;
  tokenId: bigint;
  amount: bigint;
  paymentToken: Address;
  expiresAt: bigint;
} {
  assertArgsObject(args, "makeOffer args");
  assertKnownFields(args, ["collection", "tokenId", "amount", "paymentToken", "expiresAt"], "makeOffer args");
  const expiresAt = assertUint64(args.expiresAt, "expiresAt");
  if (expiresAt <= BigInt(Math.floor(Date.now() / 1000))) {
    throw new PlucoSdkError("Invalid expiresAt: must be a future unix timestamp (the contract reverts InvalidExpiry)");
  }
  return {
    collection: assertNonZeroAddress(args.collection, "collection"),
    tokenId: assertUint(args.tokenId, "tokenId"),
    amount: assertPositiveUint(args.amount, "amount"),
    paymentToken: args.paymentToken === undefined ? zeroAddress : assertAddress(args.paymentToken, "paymentToken"),
    expiresAt,
  };
}

function assertBoolean(value: boolean, name: string): boolean {
  if (typeof value !== "boolean") throw new PlucoSdkError(`Invalid ${name}: expected a boolean`);
  return value;
}

/** `Delisted` events emitted by `marketplaceAddress` in a receipt (every close reason). */
export function delistedFromReceipt(receipt: TransactionReceipt, marketplaceAddress: Address): DelistedEvent[] {
  return eventsFromReceipt<DelistedEvent>(marketplaceAbi, "Delisted", receipt, marketplaceAddress, "marketplace");
}

/** First `Sold` event emitted by `marketplaceAddress` in a receipt, if any. */
export function soldFromReceipt(
  receipt: TransactionReceipt,
  marketplaceAddress: Address,
): SoldEvent | undefined {
  const [event] = eventsFromReceipt<SoldEvent>(marketplaceAbi, "Sold", receipt, marketplaceAddress, "marketplace");
  return event && { ...event, buyer: assertAddress(event.buyer, "sold buyer"), paymentToken: assertAddress(event.paymentToken, "sold paymentToken") };
}

/** First `OfferAccepted` event emitted by `marketplaceAddress` in a receipt, if any. */
export function offerAcceptedFromReceipt(
  receipt: TransactionReceipt,
  marketplaceAddress: Address,
): OfferAcceptedEvent | undefined {
  const [event] = eventsFromReceipt<OfferAcceptedEvent>(
    marketplaceAbi,
    "OfferAccepted",
    receipt,
    marketplaceAddress,
    "marketplace",
  );
  return (
    event && {
      ...event,
      seller: assertAddress(event.seller, "offer seller"),
      paymentToken: assertAddress(event.paymentToken, "offer paymentToken"),
    }
  );
}

/** First `OfferMade` event emitted by `marketplaceAddress` in a receipt, if any. */
export function offerMadeFromReceipt(
  receipt: TransactionReceipt,
  marketplaceAddress: Address,
): OfferMadeEvent | undefined {
  const [event] = eventsFromReceipt<OfferMadeEvent>(marketplaceAbi, "OfferMade", receipt, marketplaceAddress, "marketplace");
  return (
    event && {
      ...event,
      collection: assertAddress(event.collection, "offer collection"),
      bidder: assertAddress(event.bidder, "offer bidder"),
      paymentToken: assertAddress(event.paymentToken, "offer paymentToken"),
    }
  );
}

/**
 * Create a marketplace client for `address` on the clients' chain.
 * Throws if `address` is not a valid non-zero Ethereum address.
 */
export function createMarketplace<
  TPublicChain extends Chain | undefined = Chain | undefined,
  TWalletChain extends Chain | undefined = Chain | undefined,
>(
  publicClient: PublicClient<Transport, TPublicChain>,
  walletClient: WalletClient<Transport, TWalletChain, Account>,
  address: Address,
): MarketplaceClient {
  const clients: BoundClients = bindClients(
    publicClient as unknown as PublicClient<Transport, Chain | undefined>,
    walletClient as unknown as WalletClient<Transport, Chain | undefined, Account>,
    address,
    "marketplace",
  );

  async function buyResult(
    functionName: string,
    args: readonly unknown[],
    value: bigint,
    options?: WriteOptions,
  ): Promise<BuyResult> {
    const result = await sendWrite(clients, marketplaceAbi, functionName, args, value, options);
    if (!result.receipt) return result;
    const sold = soldFromReceipt(result.receipt, clients.address);
    return {
      ...result,
      ...(sold ? { sold } : {}),
      delisted: delistedFromReceipt(result.receipt, clients.address),
    };
  }

  const client: MarketplaceClient = {
    address: clients.address,

    async getListing(listingId) {
      const [seller, collection, tokenId, price, paymentToken, active] = await readContract<
        readonly [Address, Address, bigint, bigint, Address, boolean]
      >(clients, marketplaceAbi, "listings", [assertPositiveUint(listingId, "listingId")]);
      return {
        seller: assertAddress(seller, "listing seller"),
        collection: assertAddress(collection, "listing collection"),
        tokenId,
        price,
        paymentToken: assertAddress(paymentToken, "listing paymentToken"),
        active,
      };
    },

    async getOffer(offerId) {
      const [bidder, collection, tokenId, amount, paymentToken, expiresAt, active] = await readContract<
        readonly [Address, Address, bigint, bigint, Address, bigint, boolean]
      >(clients, marketplaceAbi, "offers", [assertPositiveUint(offerId, "offerId")]);
      return {
        bidder: assertAddress(bidder, "offer bidder"),
        collection: assertAddress(collection, "offer collection"),
        tokenId,
        amount,
        paymentToken: assertAddress(paymentToken, "offer paymentToken"),
        expiresAt,
        active,
      };
    },

    async getActiveListingId(collection, tokenId) {
      const stored = await readContract<bigint>(clients, marketplaceAbi, "activeListing", [
        assertNonZeroAddress(collection, "collection"),
        assertUint(tokenId, "tokenId"),
      ]);
      return stored === 0n ? 0n : stored - 1n;
    },

    async creditsOf(paymentToken, account) {
      return readContract<bigint>(clients, marketplaceAbi, "creditsOf", [
        assertAddress(paymentToken, "paymentToken"),
        assertAddress(account, "account"),
      ]);
    },

    getFeeBps: () => readBpsCapped(clients, marketplaceAbi, "feeBps", MARKETPLACE_MAX_FEE_BPS),

    async getTreasury() {
      return assertAddress(await readContract<Address>(clients, marketplaceAbi, "treasury"), "treasury");
    },

    async getRegistry() {
      return assertAddress(await readContract<Address>(clients, marketplaceAbi, "registry"), "registry");
    },

    async getOwner() {
      return assertAddress(await readContract<Address>(clients, marketplaceAbi, "owner"), "owner");
    },

    getListingCount: () => readContract<bigint>(clients, marketplaceAbi, "listingCount"),
    getOfferCount: () => readContract<bigint>(clients, marketplaceAbi, "offerCount"),

    async isPaymentTokenAllowed(paymentToken) {
      return readContract<boolean>(clients, marketplaceAbi, "allowedPaymentTokens", [
        assertNonZeroAddress(paymentToken, "paymentToken"),
      ]);
    },

    isPaused: () => readContract<boolean>(clients, marketplaceAbi, "paused"),

    async getOffers(collection, tokenId, offset, limit) {
      const ids = await readContract<readonly bigint[]>(clients, marketplaceAbi, "getOffers", [
        assertNonZeroAddress(collection, "collection"),
        assertUint(tokenId, "tokenId"),
        assertUint(offset, "offset"),
        validatePageLimit(limit),
      ]);
      return [...ids];
    },

    prepareBuy(args) {
      const { listingId, maxPrice, expectedPaymentToken, value } = normalizeGuardedBuy(args);
      return {
        data: encodeFunctionData({
          abi: marketplaceAbi,
          functionName: "buy",
          args: [listingId, maxPrice, expectedPaymentToken],
        }),
        value,
      };
    },

    prepareBuyUnguarded(listingId, value = 0n) {
      return {
        data: encodeFunctionData({
          abi: marketplaceAbi,
          functionName: "buy",
          args: [assertPositiveUint(listingId, "listingId")],
        }),
        value: assertUint(value, "value"),
      };
    },

    prepareList(args) {
      const { collection, tokenId, price, paymentToken } = normalizeList(args);
      return paymentToken === zeroAddress
        ? encodeFunctionData({ abi: marketplaceAbi, functionName: "list", args: [collection, tokenId, price] })
        : encodeFunctionData({
            abi: marketplaceAbi,
            functionName: "list",
            args: [collection, tokenId, price, paymentToken],
          });
    },

    prepareUpdatePrice(listingId, price) {
      return encodeFunctionData({
        abi: marketplaceAbi,
        functionName: "updatePrice",
        args: [assertPositiveUint(listingId, "listingId"), assertPositiveUint(price, "price")],
      });
    },

    prepareCancel(listingId) {
      return encodeFunctionData({
        abi: marketplaceAbi,
        functionName: "cancel",
        args: [assertPositiveUint(listingId, "listingId")],
      });
    },

    prepareAcceptOffer(offerId) {
      return encodeFunctionData({
        abi: marketplaceAbi,
        functionName: "acceptOffer",
        args: [assertPositiveUint(offerId, "offerId")],
      });
    },

    prepareMakeOffer(args) {
      const { collection, tokenId, amount, paymentToken, expiresAt } = normalizeMakeOffer(args);
      return paymentToken === zeroAddress
        ? {
            data: encodeFunctionData({ abi: marketplaceAbi, functionName: "makeOffer", args: [collection, tokenId, expiresAt] }),
            value: amount,
          }
        : {
            data: encodeFunctionData({
              abi: marketplaceAbi,
              functionName: "makeOffer",
              args: [collection, tokenId, amount, paymentToken, expiresAt],
            }),
            value: 0n,
          };
    },

    prepareCancelOffer(offerId) {
      return encodeFunctionData({
        abi: marketplaceAbi,
        functionName: "cancelOffer",
        args: [assertPositiveUint(offerId, "offerId")],
      });
    },

    prepareExpireOffer(offerId) {
      return encodeFunctionData({
        abi: marketplaceAbi,
        functionName: "expireOffer",
        args: [assertPositiveUint(offerId, "offerId")],
      });
    },

    prepareWithdraw(paymentToken) {
      const token = paymentToken === undefined ? zeroAddress : assertAddress(paymentToken, "paymentToken");
      return token === zeroAddress
        ? encodeFunctionData({ abi: marketplaceAbi, functionName: "withdraw", args: [] })
        : encodeFunctionData({ abi: marketplaceAbi, functionName: "withdraw", args: [token] });
    },

    prepareWithdrawTo(recipient, paymentToken) {
      const to = assertNonZeroAddress(recipient, "recipient");
      const token = paymentToken === undefined ? zeroAddress : assertAddress(paymentToken, "paymentToken");
      return token === zeroAddress
        ? encodeFunctionData({ abi: marketplaceAbi, functionName: "withdrawTo", args: [to] })
        : encodeFunctionData({ abi: marketplaceAbi, functionName: "withdrawTo", args: [token, to] });
    },

    preparePause() {
      return encodeFunctionData({ abi: marketplaceAbi, functionName: "pause", args: [] });
    },

    prepareUnpause() {
      return encodeFunctionData({ abi: marketplaceAbi, functionName: "unpause", args: [] });
    },

    prepareSetFee(feeBps) {
      return encodeFunctionData({
        abi: marketplaceAbi,
        functionName: "setFee",
        args: [assertBps(feeBps, "feeBps", MARKETPLACE_MAX_FEE_BPS)],
      });
    },

    prepareSetPaymentToken(paymentToken, allowed) {
      return encodeFunctionData({
        abi: marketplaceAbi,
        functionName: "setPaymentToken",
        args: [assertNonZeroAddress(paymentToken, "paymentToken"), assertBoolean(allowed, "allowed")],
      });
    },

    prepareSetRegistry(registry) {
      return encodeFunctionData({
        abi: marketplaceAbi,
        functionName: "setRegistry",
        args: [assertNonZeroAddress(registry, "registry")],
      });
    },

    prepareSetTreasury(treasury) {
      return encodeFunctionData({
        abi: marketplaceAbi,
        functionName: "setTreasury",
        args: [assertNonZeroAddress(treasury, "treasury")],
      });
    },

    async buy(args, options) {
      const captured: GuardedBuyArgs = { ...args };
      const { listingId, maxPrice, expectedPaymentToken, value } = normalizeGuardedBuy(captured);
      return buyResult("buy", [listingId, maxPrice, expectedPaymentToken], value, options);
    },

    async buyUnguarded(listingId, value = 0n, options) {
      return buyResult(
        "buy",
        [assertPositiveUint(listingId, "listingId")],
        assertUint(value, "value"),
        options,
      );
    },

    async list(args, options) {
      const { collection, tokenId, price, paymentToken } = normalizeList({ ...args });
      const callArgs =
        paymentToken === zeroAddress ? [collection, tokenId, price] : [collection, tokenId, price, paymentToken];
      return sendWrite(clients, marketplaceAbi, "list", callArgs, undefined, options);
    },

    async updatePrice(listingId, price, options) {
      return sendWrite(
        clients,
        marketplaceAbi,
        "updatePrice",
        [assertPositiveUint(listingId, "listingId"), assertPositiveUint(price, "price")],
        undefined,
        options,
      );
    },

    async cancel(listingId, options) {
      return sendWrite(
        clients,
        marketplaceAbi,
        "cancel",
        [assertPositiveUint(listingId, "listingId")],
        undefined,
        options,
      );
    },

    async acceptOffer(offerId, options) {
      const result = await sendWrite(
        clients,
        marketplaceAbi,
        "acceptOffer",
        [assertPositiveUint(offerId, "offerId")],
        undefined,
        options,
      );
      if (!result.receipt) return result;
      const offerAccepted = offerAcceptedFromReceipt(result.receipt, clients.address);
      return {
        ...result,
        ...(offerAccepted ? { offerAccepted } : {}),
        delisted: delistedFromReceipt(result.receipt, clients.address),
      };
    },

    async makeOffer(args, options) {
      const { collection, tokenId, amount, paymentToken, expiresAt } = normalizeMakeOffer({ ...args });
      const result =
        paymentToken === zeroAddress
          ? await sendWrite(clients, marketplaceAbi, "makeOffer", [collection, tokenId, expiresAt], amount, options)
          : await sendWrite(
              clients,
              marketplaceAbi,
              "makeOffer",
              [collection, tokenId, amount, paymentToken, expiresAt],
              undefined,
              options,
            );
      if (!result.receipt) return result;
      const offerMade = offerMadeFromReceipt(result.receipt, clients.address);
      return { ...result, ...(offerMade ? { offerId: offerMade.offerId, offerMade } : {}) };
    },

    async cancelOffer(offerId, options) {
      return sendWrite(clients, marketplaceAbi, "cancelOffer", [assertPositiveUint(offerId, "offerId")], undefined, options);
    },

    async expireOffer(offerId, options) {
      return sendWrite(clients, marketplaceAbi, "expireOffer", [assertPositiveUint(offerId, "offerId")], undefined, options);
    },

    async withdraw(paymentToken, options) {
      const token = paymentToken === undefined ? zeroAddress : assertAddress(paymentToken, "paymentToken");
      return sendWrite(clients, marketplaceAbi, "withdraw", token === zeroAddress ? [] : [token], undefined, options);
    },

    async withdrawTo(recipient, paymentToken, options) {
      const to = assertNonZeroAddress(recipient, "recipient");
      const token = paymentToken === undefined ? zeroAddress : assertAddress(paymentToken, "paymentToken");
      return sendWrite(
        clients,
        marketplaceAbi,
        "withdrawTo",
        token === zeroAddress ? [to] : [token, to],
        undefined,
        options,
      );
    },

    async pause(options) {
      return sendWrite(clients, marketplaceAbi, "pause", [], undefined, options);
    },

    async unpause(options) {
      return sendWrite(clients, marketplaceAbi, "unpause", [], undefined, options);
    },

    async setFee(feeBps, options) {
      return sendWrite(
        clients,
        marketplaceAbi,
        "setFee",
        [assertBps(feeBps, "feeBps", MARKETPLACE_MAX_FEE_BPS)],
        undefined,
        options,
      );
    },

    async setPaymentToken(paymentToken, allowed, options) {
      return sendWrite(
        clients,
        marketplaceAbi,
        "setPaymentToken",
        [assertNonZeroAddress(paymentToken, "paymentToken"), assertBoolean(allowed, "allowed")],
        undefined,
        options,
      );
    },

    async setRegistry(registry, options) {
      return sendWrite(clients, marketplaceAbi, "setRegistry", [assertNonZeroAddress(registry, "registry")], undefined, options);
    },

    async setTreasury(treasury, options) {
      return sendWrite(clients, marketplaceAbi, "setTreasury", [assertNonZeroAddress(treasury, "treasury")], undefined, options);
    },

    delistedFromReceipt: (receipt) => delistedFromReceipt(receipt, clients.address),
    soldFromReceipt: (receipt) => soldFromReceipt(receipt, clients.address),
    offerAcceptedFromReceipt: (receipt) => offerAcceptedFromReceipt(receipt, clients.address),
    offerMadeFromReceipt: (receipt) => offerMadeFromReceipt(receipt, clients.address),
  };

  return client;
}
