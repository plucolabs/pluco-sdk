import type { Address, Hash, Hex, TransactionReceipt } from "viem";

/**
 * Voucher fields as accepted by the SDK. Numeric fields may be `bigint`
 * (required above 2^53 — token ids and wei amounts routinely are) or a safe
 * integer `number`; floats, unsafe numbers and strings are rejected.
 * `buyer: zeroAddress` leaves the range open to any buyer.
 */
export interface Voucher {
  creator: Address;
  rangeStart: bigint | number;
  rangeEnd: bigint | number;
  price: bigint | number;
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

/** `ContractURIUpdated` event args (storefront, core 81006f9). Empty `uri` = cleared. */
export interface ContractURIUpdatedEvent {
  uri: string;
}

/**
 * `CollectionNameCategoryUpdated` event args (registry, core 81006f9).
 * `setNameCategory` emits this plus the existing `CollectionMetadataUpdated`
 * refresh signal, so indexers can update name/category without a re-read.
 */
export interface CollectionNameCategoryUpdatedEvent {
  collection: Address;
  name: string;
  category: string;
}

export interface RoyaltyInfo {
  receiver: Address;
  royaltyAmount: bigint;
}

/** ERC-5267 `eip712Domain()` fields of the storefront. */
export interface Eip712Domain {
  /** Bitmask of the domain fields present (`0x0f` for PlucoStorefront). */
  fields: Hex;
  name: string;
  version: string;
  chainId: number;
  verifyingContract: Address;
  salt: Hex;
  extensions: bigint[];
}

export interface ReserveArgs {
  voucher: Voucher;
  signature: Hex;
}

export interface MintOnPurchaseArgs {
  rangeId: bigint | number;
  tokenId: bigint | number;
  tokenURI: string;
  /** Exact range price in wei; must equal the reserved range's price. */
  value: bigint | number;
}

/** Options accepted by every SDK write. */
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
  /**
   * Present only when `waitForReceipt` (or `confirmations`) was requested.
   * A reverted receipt is never returned: the write throws
   * `TransactionRevertedError` instead.
   */
  receipt?: TransactionReceipt;
}

/**
 * Result of `reserve`. `rangeId` is parsed from the receipt's
 * `RangeReserved` log, so it is present only when `waitForReceipt` (or
 * `confirmations`) was requested and the log was found; without a receipt
 * the id is not knowable from the hash alone (read `getVoucherRange` with
 * the voucher hash once the transaction lands, or parse a receipt later
 * with `rangeIdFromReceipt`).
 */
export interface ReserveResult extends TxResult {
  rangeId?: bigint;
  /** Full `RangeReserved` event (incl. the voucher `buyer`), when a receipt was waited for. */
  rangeReserved?: RangeReservedEvent;
}

/**
 * `RangeReserved` event args (core 9a7c378): `buyer` is the voucher's buyer
 * restriction (zero address = open to any buyer), emitted non-indexed right
 * after the indexed `creator`.
 */
export interface RangeReservedEvent {
  rangeId: bigint;
  voucherHash: Hex;
  creator: Address;
  buyer: Address;
  rangeStart: bigint;
  rangeEnd: bigint;
  price: bigint;
  expiresAt: bigint;
}

/** A marketplace listing (`listings(id)`); `paymentToken: zeroAddress` = ETH. */
export interface Listing {
  seller: Address;
  collection: Address;
  tokenId: bigint;
  price: bigint;
  paymentToken: Address;
  active: boolean;
}

/** A marketplace offer (`offers(id)`); `paymentToken: zeroAddress` = ETH. */
export interface Offer {
  bidder: Address;
  collection: Address;
  tokenId: bigint;
  amount: bigint;
  paymentToken: Address;
  expiresAt: bigint;
  active: boolean;
}

/**
 * Guarded-buy arguments — the preferred way to buy. The contract reverts
 * `PriceAboveMax(price, maxPrice)` if a front-run `updatePrice` raised the
 * price past `maxPrice`, and `PaymentTokenMismatch(expected, actual)` if the
 * listing settles in a different token than `expectedPaymentToken`
 * (zero address = ETH). `value` is the exact ETH sent: required and
 * `<= maxPrice` for ETH listings, must be 0/omitted for ERC-20 listings
 * (the contract pulls `price` from the buyer instead).
 */
export interface GuardedBuyArgs {
  listingId: bigint | number;
  maxPrice: bigint | number;
  expectedPaymentToken: Address;
  value?: bigint | number;
}

/** `Sold` event args. Emitted after `Delisted` for the same listing. */
export interface SoldEvent {
  listingId: bigint;
  buyer: Address;
  price: bigint;
  royalty: bigint;
  fee: bigint;
  paymentToken: Address;
}

/**
 * `Delisted` event args. Since core 9a7c378 this fires on **every** listing
 * close — `cancel`, a guarded/unguarded `buy`, `acceptOffer` closing the
 * token's active listing, and re-listing over an existing listing — not
 * only on cancel. Indexers must treat it as "listing no longer active",
 * and use `Sold`/`OfferAccepted` to tell a sale from a cancel.
 */
export interface DelistedEvent {
  listingId: bigint;
}

/** `OfferAccepted` event args. A `Delisted` for the token's listing may precede it. */
export interface OfferAcceptedEvent {
  offerId: bigint;
  seller: Address;
  amount: bigint;
  royalty: bigint;
  fee: bigint;
  paymentToken: Address;
}

/** Result of a marketplace buy; `sold`/`delisted` parsed when a receipt was waited for. */
export interface BuyResult extends TxResult {
  sold?: SoldEvent;
  delisted?: DelistedEvent[];
}

/**
 * `makeOffer` arguments. Omit `paymentToken` (or zero address) for an ETH
 * offer: `amount` is escrowed as `msg.value`. With a whitelisted ERC-20
 * `paymentToken`, the contract pulls exactly `amount` (approve first).
 * `expiresAt` is a unix timestamp (uint64) and must be in the future —
 * the contract reverts `InvalidExpiry` otherwise. Offering on a token you
 * own — or on a nonexistent (zero-owner) token — reverts
 * `NotOwnerOfToken` instead of escrowing against an unsettleable id
 * (core 81006f9); the collection must be registry-active.
 */
export interface MakeOfferArgs {
  collection: Address;
  tokenId: bigint | number;
  amount: bigint | number;
  paymentToken?: Address;
  expiresAt: bigint | number;
}

/** `OfferMade` event args. */
export interface OfferMadeEvent {
  offerId: bigint;
  collection: Address;
  tokenId: bigint;
  bidder: Address;
  amount: bigint;
  expiresAt: bigint;
  paymentToken: Address;
}

/** Result of `makeOffer`; `offerId`/`offerMade` parsed when a receipt was waited for. */
export interface MakeOfferResult extends TxResult {
  offerId?: bigint;
  offerMade?: OfferMadeEvent;
}

/** Result of `acceptOffer`; parsed events present when a receipt was waited for. */
export interface AcceptOfferResult extends TxResult {
  offerAccepted?: OfferAcceptedEvent;
  delisted?: DelistedEvent[];
}

/** Factory `create(CreateParams)` arguments (full launch terms). */
export interface CreateCollectionParams {
  name: string;
  symbol: string;
  category: string;
  metadataURI: string;
  maxSupply: bigint | number;
  mintPrice: bigint | number;
  /** 0 = no per-wallet limit below max supply. */
  maxPerWallet: bigint | number;
  royaltyBps: number | bigint;
  /** Non-empty mints token 1 to the creator in the same transaction. */
  firstTokenURI: string;
}

/** Factory simple-launch arguments (defaults: supply 200, per-wallet 10). */
export interface CreateSimpleParams {
  name: string;
  symbol: string;
  royaltyBps: number | bigint;
  /** Required non-empty: token 1 is minted to the creator. */
  firstTokenURI: string;
}

/** `CollectionCreated` event args. */
export interface CollectionCreatedEvent {
  collection: Address;
  creator: Address;
  name: string;
  symbol: string;
}

/** Result of a factory create; `collection` parsed when a receipt was waited for. */
export interface CreateResult extends TxResult {
  collection?: Address;
}

/** A registry record (`get(collection)` / `page(offset, limit)` entries). */
export interface RegistryCollection {
  collection: Address;
  artist: Address;
  name: string;
  category: string;
  metadataURI: string;
  registeredAt: bigint;
  active: boolean;
}

/** Creator-attestation authorization (EIP-712 `CreatorClaim` struct). */
export interface ClaimAuthorization {
  collection: Address;
  /** `COLLECTION_WIDE` (uint256 max) scopes the claim to the whole collection. */
  tokenId: bigint | number;
  creator: Address;
  statementHash: Hex;
  contentHash: Hex;
  evidenceURI: string;
  nonce: bigint | number;
  deadline: bigint | number;
  /** 0 = never expires. */
  validUntil: bigint | number;
}

/** A stored creator claim (`getClaim` / `getClaimById`). */
export interface CreatorClaim {
  collection: Address;
  tokenId: bigint;
  creator: Address;
  statementHash: Hex;
  contentHash: Hex;
  evidenceURI: string;
  createdAt: bigint;
  validUntil: bigint;
  revoked: boolean;
  superseded: boolean;
}
