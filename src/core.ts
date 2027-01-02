import {
  encodeFunctionData,
  keccak256,
  toHex,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
  type Transport,
  type WalletClient,
} from "viem";
import { creatorAttestationAbi, factoryAbi, registryAbi } from "./abi.js";
import { PlucoSdkError } from "./errors.js";
import { MAX_ROYALTY_BPS } from "./fees.js";
import {
  assertAddress,
  assertArgsObject,
  assertBps,
  assertBytes32,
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
import {
  validateCategory,
  validateEvidenceURI,
  validateMetadataURI,
  validateName,
  validatePageLimit,
  validateSymbol,
  validateTokenURI,
} from "./limits.js";
import type {
  ClaimAuthorization,
  CollectionCreatedEvent,
  CollectionNameCategoryUpdatedEvent,
  CreateCollectionParams,
  CreateResult,
  CreateSimpleParams,
  CreatorClaim,
  RegistryCollection,
  TxResult,
  WriteOptions,
} from "./types.js";

/**
 * Lean typed clients for the remaining pluco-core 81006f9 contracts:
 * factory, registry and creator attestation. (Collections are per-creator
 * deployments; use `collectionAbi` with viem plus the `validate*` cap
 * helpers — core 81006f9 adds `royaltyReceiver()`/`royaltyBps()` getters,
 * `royaltyInfo` returns `(zeroAddress, 0)` for unminted ids and never
 * overflows on huge sale prices, and `setDefaultRoyalty(zeroAddress, 0)`
 * clears the royalty while a zero receiver with non-zero bps reverts
 * `InvalidRoyaltyReceiver`.) `renounceOwnership()` reverts
 * `RenounceDisabled` on factory,
 * registry, collection, storefront and marketplace alike and is
 * deliberately not wrapped anywhere.
 */

type Clients<TPublicChain extends Chain | undefined, TWalletChain extends Chain | undefined> = [
  PublicClient<Transport, TPublicChain>,
  WalletClient<Transport, TWalletChain, Account>,
  Address,
];

function bind<TPublicChain extends Chain | undefined, TWalletChain extends Chain | undefined>(
  args: Clients<TPublicChain, TWalletChain>,
  what: string,
): BoundClients {
  return bindClients(
    args[0] as unknown as PublicClient<Transport, Chain | undefined>,
    args[1] as unknown as WalletClient<Transport, Chain | undefined, Account>,
    args[2],
    what,
  );
}

// ------------------------------------------------------------------ factory

export interface FactoryClient {
  address: Address;
  /** Total collections created. */
  collectionCount(): Promise<bigint>;
  /** Paginated global collection list (limit ≤100, creation order). */
  collectionsPage(offset: bigint | number, limit: bigint | number): Promise<Address[]>;
  /** Paginated collections by creator (limit ≤100). */
  collectionsByCreatorPage(creator: Address, offset: bigint | number, limit: bigint | number): Promise<Address[]>;
  /** Registry new collections are registered in. */
  getRegistry(): Promise<Address>;
  /** Treasury for collections created from now on. */
  getTreasury(): Promise<Address>;
  /** Primary-mint fee for new collections in bps (cap 1000). */
  getFeeBps(): Promise<number>;
  /** Encode calldata for full-terms `create(params)`; caps validated client-side. */
  prepareCreate(params: CreateCollectionParams): Hex;
  /** Encode calldata for the simple launch (supply 200, per-wallet 10). */
  prepareCreateSimple(params: CreateSimpleParams): Hex;
  /** Launch + register a collection with full terms. */
  create(params: CreateCollectionParams, options?: WriteOptions): Promise<CreateResult>;
  /** Launch + register with factory defaults. */
  createSimple(params: CreateSimpleParams, options?: WriteOptions): Promise<CreateResult>;
  /** `CollectionCreated` event from a receipt, if present. */
  collectionCreatedFromReceipt(receipt: TransactionReceipt): CollectionCreatedEvent | undefined;
}

function normalizeCreateParams(params: CreateCollectionParams) {
  assertArgsObject(params, "create params");
  assertKnownFields(
    params,
    ["name", "symbol", "category", "metadataURI", "maxSupply", "mintPrice", "maxPerWallet", "royaltyBps", "firstTokenURI"],
    "create params",
  );
  return {
    name: validateName(params.name),
    symbol: validateSymbol(params.symbol),
    category: validateCategory(params.category),
    metadataURI: validateMetadataURI(params.metadataURI),
    maxSupply: assertPositiveUint(params.maxSupply, "maxSupply"),
    mintPrice: assertUint(params.mintPrice, "mintPrice"),
    maxPerWallet: assertUint(params.maxPerWallet, "maxPerWallet"),
    royaltyBps: assertBps(params.royaltyBps, "royaltyBps", MAX_ROYALTY_BPS),
    // Empty firstTokenURI = no first mint; non-empty is a token URI (≤512).
    firstTokenURI: params.firstTokenURI === "" ? "" : validateTokenURI(params.firstTokenURI),
  };
}

function normalizeCreateSimple(params: CreateSimpleParams) {
  assertArgsObject(params, "create params");
  assertKnownFields(params, ["name", "symbol", "royaltyBps", "firstTokenURI"], "create params");
  return {
    name: validateName(params.name),
    symbol: validateSymbol(params.symbol),
    royaltyBps: assertBps(params.royaltyBps, "royaltyBps", MAX_ROYALTY_BPS),
    firstTokenURI: validateTokenURI(params.firstTokenURI),
  };
}

/** `CollectionCreated` event emitted by `factoryAddress` in a receipt, if any. */
export function collectionCreatedFromReceipt(
  receipt: TransactionReceipt,
  factoryAddress: Address,
): CollectionCreatedEvent | undefined {
  const [event] = eventsFromReceipt<CollectionCreatedEvent>(
    factoryAbi,
    "CollectionCreated",
    receipt,
    factoryAddress,
    "factory",
  );
  return (
    event && {
      ...event,
      collection: assertAddress(event.collection, "created collection"),
      creator: assertAddress(event.creator, "collection creator"),
    }
  );
}

export function createFactory<
  TPublicChain extends Chain | undefined = Chain | undefined,
  TWalletChain extends Chain | undefined = Chain | undefined,
>(...args: Clients<TPublicChain, TWalletChain>): FactoryClient {
  const clients = bind(args, "factory");

  async function createResult(callArgs: readonly unknown[], options?: WriteOptions): Promise<CreateResult> {
    const result = await sendWrite(clients, factoryAbi, "create", callArgs, undefined, options);
    if (!result.receipt) return result;
    const created = collectionCreatedFromReceipt(result.receipt, clients.address);
    return created ? { ...result, collection: created.collection } : result;
  }

  return {
    address: clients.address,
    collectionCount: () => readContract<bigint>(clients, factoryAbi, "collectionCount"),
    async collectionsPage(offset, limit) {
      const page = await readContract<readonly Address[]>(clients, factoryAbi, "collectionsPage", [
        assertUint(offset, "offset"),
        validatePageLimit(limit),
      ]);
      return page.map((a) => assertAddress(a, "collection"));
    },
    async collectionsByCreatorPage(creator, offset, limit) {
      const page = await readContract<readonly Address[]>(clients, factoryAbi, "collectionsByCreatorPage", [
        assertAddress(creator, "creator"),
        assertUint(offset, "offset"),
        validatePageLimit(limit),
      ]);
      return page.map((a) => assertAddress(a, "collection"));
    },
    async getRegistry() {
      return assertAddress(await readContract<Address>(clients, factoryAbi, "registry"), "registry");
    },
    async getTreasury() {
      return assertAddress(await readContract<Address>(clients, factoryAbi, "treasury"), "treasury");
    },
    getFeeBps: () => readBpsCapped(clients, factoryAbi, "feeBps", 1_000),
    prepareCreate(params) {
      return encodeFunctionData({ abi: factoryAbi, functionName: "create", args: [normalizeCreateParams(params)] });
    },
    prepareCreateSimple(params) {
      const p = normalizeCreateSimple(params);
      return encodeFunctionData({
        abi: factoryAbi,
        functionName: "create",
        args: [p.name, p.symbol, p.royaltyBps, p.firstTokenURI],
      });
    },
    create: async (params, options) => createResult([normalizeCreateParams({ ...params })], options),
    async createSimple(params, options) {
      const p = normalizeCreateSimple({ ...params });
      return createResult([p.name, p.symbol, p.royaltyBps, p.firstTokenURI], options);
    },
    collectionCreatedFromReceipt: (receipt) => collectionCreatedFromReceipt(receipt, clients.address),
  };
}

// ----------------------------------------------------------------- registry

export interface RegistryClient {
  address: Address;
  /** Full registry record for a collection (zeroed when unregistered). */
  getCollection(collection: Address): Promise<RegistryCollection>;
  isRegistered(collection: Address): Promise<boolean>;
  isActive(collection: Address): Promise<boolean>;
  /** Recorded artist (snapshot; `syncArtist` refreshes it from live `owner()`). */
  artistOf(collection: Address): Promise<Address>;
  collectionCount(): Promise<bigint>;
  /** Paginated collections by artist (limit ≤100). */
  collectionsByArtistPage(artist: Address, offset: bigint | number, limit: bigint | number): Promise<Address[]>;
  /** Paged records, newest first (limit ≤100). */
  page(offset: bigint | number, limit: bigint | number): Promise<RegistryCollection[]>;
  /** Encode `register(collection, name, category, metadataURI)`; caps validated. */
  prepareRegister(collection: Address, name: string, category: string, metadataURI: string): Hex;
  /** Encode `setNameCategory(collection, name, category)`; caps validated. */
  prepareSetNameCategory(collection: Address, name: string, category: string): Hex;
  /** Encode `setMetadataURI(collection, metadataURI)`; cap validated. */
  prepareSetMetadataURI(collection: Address, metadataURI: string): Hex;
  /** Encode permissionless `syncArtist(collection)`. */
  prepareSyncArtist(collection: Address): Hex;
  /** Encode `registerFor(collection, artist, …)` (registrar/owner; caps validated). */
  prepareRegisterFor(collection: Address, artist: Address, name: string, category: string, metadataURI: string): Hex;
  /** Encode `setActive(collection, active)` (live artist or registry owner). */
  prepareSetActive(collection: Address, active: boolean): Hex;
  /** Encode owner-only `forceDelist(collection)`. */
  prepareForceDelist(collection: Address): Hex;
  /** Encode owner-only `setRegistrar(registrar, authorized)`. */
  prepareSetRegistrar(registrar: Address, authorized: boolean): Hex;
  /** Register a collection the caller owns. */
  register(collection: Address, name: string, category: string, metadataURI: string, options?: WriteOptions): Promise<TxResult>;
  /**
   * Correct name/category (live artist or registry owner). Emits
   * `CollectionNameCategoryUpdated` plus `CollectionMetadataUpdated`
   * (core 81006f9).
   */
  setNameCategory(collection: Address, name: string, category: string, options?: WriteOptions): Promise<TxResult>;
  /** Update metadata URI (live artist or registry owner). */
  setMetadataURI(collection: Address, metadataURI: string, options?: WriteOptions): Promise<TxResult>;
  /**
   * Permissionless: refresh the recorded artist from the collection's live
   * `owner()` after an ownership change. Anyone may call it.
   */
  syncArtist(collection: Address, options?: WriteOptions): Promise<TxResult>;
  /** Register a collection for an artist (authorized registrar or registry owner). */
  registerFor(
    collection: Address,
    artist: Address,
    name: string,
    category: string,
    metadataURI: string,
    options?: WriteOptions,
  ): Promise<TxResult>;
  /** Activate/deactivate a registered collection (live artist or registry owner). */
  setActive(collection: Address, active: boolean, options?: WriteOptions): Promise<TxResult>;
  /** Owner-only: force a collection inactive. */
  forceDelist(collection: Address, options?: WriteOptions): Promise<TxResult>;
  /** Owner-only: authorize/deauthorize a registrar. */
  setRegistrar(registrar: Address, authorized: boolean, options?: WriteOptions): Promise<TxResult>;
  /** `CollectionNameCategoryUpdated` event from a receipt, if present. */
  collectionNameCategoryUpdatedFromReceipt(
    receipt: TransactionReceipt,
  ): CollectionNameCategoryUpdatedEvent | undefined;
}

function assertBoolean(value: boolean, name: string): boolean {
  if (typeof value !== "boolean") throw new PlucoSdkError(`Invalid ${name}: expected a boolean`);
  return value;
}

function normalizeRegistryRecord(raw: RegistryCollection): RegistryCollection {
  return {
    collection: assertAddress(raw.collection, "collection"),
    artist: assertAddress(raw.artist, "artist"),
    name: raw.name,
    category: raw.category,
    metadataURI: raw.metadataURI,
    registeredAt: BigInt(raw.registeredAt),
    active: raw.active,
  };
}

/** `CollectionNameCategoryUpdated` event emitted by `registryAddress` in a receipt, if any. */
export function collectionNameCategoryUpdatedFromReceipt(
  receipt: TransactionReceipt,
  registryAddress: Address,
): CollectionNameCategoryUpdatedEvent | undefined {
  const [event] = eventsFromReceipt<CollectionNameCategoryUpdatedEvent>(
    registryAbi,
    "CollectionNameCategoryUpdated",
    receipt,
    registryAddress,
    "registry",
  );
  return (
    event && {
      collection: assertAddress(event.collection, "collection"),
      name: event.name,
      category: event.category,
    }
  );
}

export function createRegistry<
  TPublicChain extends Chain | undefined = Chain | undefined,
  TWalletChain extends Chain | undefined = Chain | undefined,
>(...args: Clients<TPublicChain, TWalletChain>): RegistryClient {
  const clients = bind(args, "registry");
  const write = (fn: string, callArgs: readonly unknown[], options?: WriteOptions) =>
    sendWrite(clients, registryAbi, fn, callArgs, undefined, options);

  const client: RegistryClient = {
    address: clients.address,
    async getCollection(collection) {
      const raw = await readContract<RegistryCollection>(clients, registryAbi, "get", [
        assertNonZeroAddress(collection, "collection"),
      ]);
      return normalizeRegistryRecord(raw);
    },
    isRegistered: (collection) =>
      readContract<boolean>(clients, registryAbi, "isRegistered", [assertNonZeroAddress(collection, "collection")]),
    isActive: (collection) =>
      readContract<boolean>(clients, registryAbi, "isActive", [assertNonZeroAddress(collection, "collection")]),
    async artistOf(collection) {
      return assertAddress(
        await readContract<Address>(clients, registryAbi, "artistOf", [
          assertNonZeroAddress(collection, "collection"),
        ]),
        "artist",
      );
    },
    collectionCount: () => readContract<bigint>(clients, registryAbi, "collectionCount"),
    async collectionsByArtistPage(artist, offset, limit) {
      const page = await readContract<readonly Address[]>(clients, registryAbi, "collectionsByArtistPage", [
        assertAddress(artist, "artist"),
        assertUint(offset, "offset"),
        validatePageLimit(limit),
      ]);
      return page.map((a) => assertAddress(a, "collection"));
    },
    async page(offset, limit) {
      const records = await readContract<readonly RegistryCollection[]>(clients, registryAbi, "page", [
        assertUint(offset, "offset"),
        validatePageLimit(limit),
      ]);
      return records.map(normalizeRegistryRecord);
    },
    prepareRegister(collection, name, category, metadataURI) {
      return encodeFunctionData({
        abi: registryAbi,
        functionName: "register",
        args: [
          assertNonZeroAddress(collection, "collection"),
          validateName(name),
          validateCategory(category),
          validateMetadataURI(metadataURI),
        ],
      });
    },
    prepareSetNameCategory(collection, name, category) {
      return encodeFunctionData({
        abi: registryAbi,
        functionName: "setNameCategory",
        args: [assertNonZeroAddress(collection, "collection"), validateName(name), validateCategory(category)],
      });
    },
    prepareSetMetadataURI(collection, metadataURI) {
      return encodeFunctionData({
        abi: registryAbi,
        functionName: "setMetadataURI",
        args: [assertNonZeroAddress(collection, "collection"), validateMetadataURI(metadataURI)],
      });
    },
    prepareSyncArtist(collection) {
      return encodeFunctionData({
        abi: registryAbi,
        functionName: "syncArtist",
        args: [assertNonZeroAddress(collection, "collection")],
      });
    },
    prepareRegisterFor(collection, artist, name, category, metadataURI) {
      return encodeFunctionData({
        abi: registryAbi,
        functionName: "registerFor",
        args: [
          assertNonZeroAddress(collection, "collection"),
          assertNonZeroAddress(artist, "artist"),
          validateName(name),
          validateCategory(category),
          validateMetadataURI(metadataURI),
        ],
      });
    },
    prepareSetActive(collection, active) {
      return encodeFunctionData({
        abi: registryAbi,
        functionName: "setActive",
        args: [assertNonZeroAddress(collection, "collection"), assertBoolean(active, "active")],
      });
    },
    prepareForceDelist(collection) {
      return encodeFunctionData({
        abi: registryAbi,
        functionName: "forceDelist",
        args: [assertNonZeroAddress(collection, "collection")],
      });
    },
    prepareSetRegistrar(registrar, authorized) {
      return encodeFunctionData({
        abi: registryAbi,
        functionName: "setRegistrar",
        args: [assertNonZeroAddress(registrar, "registrar"), assertBoolean(authorized, "authorized")],
      });
    },
    async register(collection, name, category, metadataURI, options) {
      client.prepareRegister(collection, name, category, metadataURI);
      return write(
        "register",
        [assertNonZeroAddress(collection, "collection"), name, category, metadataURI],
        options,
      );
    },
    async setNameCategory(collection, name, category, options) {
      client.prepareSetNameCategory(collection, name, category);
      return write("setNameCategory", [assertNonZeroAddress(collection, "collection"), name, category], options);
    },
    async setMetadataURI(collection, metadataURI, options) {
      client.prepareSetMetadataURI(collection, metadataURI);
      return write("setMetadataURI", [assertNonZeroAddress(collection, "collection"), metadataURI], options);
    },
    async syncArtist(collection, options) {
      return write("syncArtist", [assertNonZeroAddress(collection, "collection")], options);
    },
    async registerFor(collection, artist, name, category, metadataURI, options) {
      client.prepareRegisterFor(collection, artist, name, category, metadataURI);
      return write(
        "registerFor",
        [assertNonZeroAddress(collection, "collection"), assertNonZeroAddress(artist, "artist"), name, category, metadataURI],
        options,
      );
    },
    async setActive(collection, active, options) {
      return write("setActive", [assertNonZeroAddress(collection, "collection"), assertBoolean(active, "active")], options);
    },
    async forceDelist(collection, options) {
      return write("forceDelist", [assertNonZeroAddress(collection, "collection")], options);
    },
    async setRegistrar(registrar, authorized, options) {
      return write(
        "setRegistrar",
        [assertNonZeroAddress(registrar, "registrar"), assertBoolean(authorized, "authorized")],
        options,
      );
    },
    collectionNameCategoryUpdatedFromReceipt: (receipt) =>
      collectionNameCategoryUpdatedFromReceipt(receipt, clients.address),
  };
  return client;
}

// -------------------------------------------------------------- attestation

/** EIP-712 domain name of PlucoCreatorAttestation. */
export const ATTESTATION_NAME = "PLUCO Creator Attestation";
/** EIP-712 domain version of PlucoCreatorAttestation. */
export const ATTESTATION_VERSION = "1";
/** Token id scoping a claim to the whole collection (`COLLECTION_WIDE`). */
export const COLLECTION_WIDE = 2n ** 256n - 1n;
/**
 * keccak256 of the canonical CreatorClaim type string; matches the public
 * `PlucoCreatorAttestation.CLAIM_TYPEHASH` getter (core 81006f9).
 */
export const CLAIM_TYPEHASH = keccak256(
  toHex(
    "CreatorClaim(address collection,uint256 tokenId,address creator,bytes32 statementHash,bytes32 contentHash,string evidenceURI,uint256 nonce,uint64 deadline,uint64 validUntil)",
  ),
);

export interface AttestationClient {
  address: Address;
  /** On-chain `CLAIM_TYPEHASH` (cross-check for the local constant). */
  claimTypehash(): Promise<Hex>;
  /** Latest claim id for a collection/token/creator tuple (zero hash if none). */
  claimId(collection: Address, tokenId: bigint | number, creator: Address): Promise<Hex>;
  /**
   * Versioned claim id for a specific creator nonce. Chain- and
   * domain-scoped on-chain: `keccak256(abi.encode(block.chainid,
   * address(this), collection, tokenId, creator, nonce))`, so ids never
   * collide across chains or attestation deployments.
   */
  claimIdForNonce(
    collection: Address,
    tokenId: bigint | number,
    creator: Address,
    nonce: bigint | number,
  ): Promise<Hex>;
  /** EIP-712 digest a creator signs for an authorization. */
  claimDigest(authorization: ClaimAuthorization): Promise<Hex>;
  /** Latest claim for a tuple. */
  getClaim(collection: Address, tokenId: bigint | number, creator: Address): Promise<CreatorClaim>;
  /** Claim by exact (versioned) id. */
  getClaimById(id: Hex): Promise<CreatorClaim>;
  /** True when the latest claim for a tuple is active. */
  isActive(collection: Address, tokenId: bigint | number, creator: Address): Promise<boolean>;
  /** True when an exact claim id is active. */
  isClaimActive(id: Hex): Promise<boolean>;
  /** Next expected authorization nonce for a creator. */
  nonceOf(creator: Address): Promise<bigint>;
  /** Encode `attest(authorization, signature)`; authorization validated client-side. */
  prepareAttest(authorization: ClaimAuthorization, signature: Hex): Hex;
  /** Submit a creator-signed claim (anyone may relay). */
  attest(authorization: ClaimAuthorization, signature: Hex, options?: WriteOptions): Promise<TxResult>;
  /** Encode `reportClaim(id, reasonHash, evidenceURI)`; non-zero hashes + evidence URI validated. */
  prepareReportClaim(id: Hex, reasonHash: Hex, evidenceURI: string): Hex;
  /** Encode `revoke(collection, tokenId)` (claim creator only). */
  prepareRevoke(collection: Address, tokenId: bigint | number): Hex;
  /** Report a claim once per reporter (reason hash + evidence URI required on-chain). */
  reportClaim(id: Hex, reasonHash: Hex, evidenceURI: string, options?: WriteOptions): Promise<TxResult>;
  /** Revoke your own latest claim for a collection/token. */
  revoke(collection: Address, tokenId: bigint | number, options?: WriteOptions): Promise<TxResult>;
}

function normalizeReport(id: Hex, reasonHash: Hex, evidenceURI: string) {
  const claimId = assertBytes32(id, "id");
  const reason = assertBytes32(reasonHash, "reasonHash");
  const zeroHash = `0x${"0".repeat(64)}`;
  if (claimId.toLowerCase() === zeroHash) throw new PlucoSdkError("Invalid id: must not be the zero hash");
  if (reason.toLowerCase() === zeroHash) throw new PlucoSdkError("Invalid reasonHash: must not be the zero hash");
  return [claimId, reason, validateEvidenceURI(evidenceURI)] as const;
}

function normalizeAuthorization(authorization: ClaimAuthorization) {
  assertArgsObject(authorization, "claim authorization");
  assertKnownFields(
    authorization,
    ["collection", "tokenId", "creator", "statementHash", "contentHash", "evidenceURI", "nonce", "deadline", "validUntil"],
    "claim authorization",
  );
  const statementHash = assertBytes32(authorization.statementHash, "statementHash");
  const contentHash = assertBytes32(authorization.contentHash, "contentHash");
  const zeroHash = `0x${"0".repeat(64)}`;
  if (statementHash.toLowerCase() === zeroHash || contentHash.toLowerCase() === zeroHash) {
    throw new PlucoSdkError("Invalid claim authorization: statementHash and contentHash must not be zero");
  }
  return {
    collection: assertNonZeroAddress(authorization.collection, "collection"),
    tokenId: assertUint(authorization.tokenId, "tokenId"),
    creator: assertNonZeroAddress(authorization.creator, "creator"),
    statementHash,
    contentHash,
    evidenceURI: validateEvidenceURI(authorization.evidenceURI),
    nonce: assertUint(authorization.nonce, "nonce"),
    deadline: assertUint64(authorization.deadline, "deadline"),
    validUntil: assertUint64(authorization.validUntil, "validUntil"),
  };
}

function assertClaimSignature(signature: Hex): Hex {
  if (typeof signature !== "string" || !/^0x(?:[0-9a-fA-F]{2})+$/.test(signature) || signature.length < 130) {
    throw new PlucoSdkError("Invalid signature: expected a 64/65-byte ECDSA or longer ERC-1271 signature");
  }
  return signature;
}

function normalizeClaim(raw: CreatorClaim): CreatorClaim {
  return {
    collection: assertAddress(raw.collection, "claim collection"),
    tokenId: BigInt(raw.tokenId),
    creator: assertAddress(raw.creator, "claim creator"),
    statementHash: raw.statementHash,
    contentHash: raw.contentHash,
    evidenceURI: raw.evidenceURI,
    createdAt: BigInt(raw.createdAt),
    validUntil: BigInt(raw.validUntil),
    revoked: raw.revoked,
    superseded: raw.superseded,
  };
}

function claimTuple(collection: Address, tokenId: bigint | number, creator: Address) {
  return [
    assertNonZeroAddress(collection, "collection"),
    assertUint(tokenId, "tokenId"),
    assertNonZeroAddress(creator, "creator"),
  ] as const;
}

export function createAttestation<
  TPublicChain extends Chain | undefined = Chain | undefined,
  TWalletChain extends Chain | undefined = Chain | undefined,
>(...args: Clients<TPublicChain, TWalletChain>): AttestationClient {
  const clients = bind(args, "attestation");

  return {
    address: clients.address,
    claimTypehash: () => readContract<Hex>(clients, creatorAttestationAbi, "CLAIM_TYPEHASH"),
    claimId: (collection, tokenId, creator) =>
      readContract<Hex>(clients, creatorAttestationAbi, "claimId", claimTuple(collection, tokenId, creator)),
    claimIdForNonce: (collection, tokenId, creator, nonce) =>
      readContract<Hex>(clients, creatorAttestationAbi, "claimId", [
        ...claimTuple(collection, tokenId, creator),
        assertUint(nonce, "nonce"),
      ]),
    claimDigest: (authorization) =>
      readContract<Hex>(clients, creatorAttestationAbi, "claimDigest", [normalizeAuthorization(authorization)]),
    async getClaim(collection, tokenId, creator) {
      return normalizeClaim(
        await readContract<CreatorClaim>(clients, creatorAttestationAbi, "getClaim", claimTuple(collection, tokenId, creator)),
      );
    },
    async getClaimById(id) {
      return normalizeClaim(
        await readContract<CreatorClaim>(clients, creatorAttestationAbi, "getClaimById", [assertBytes32(id, "id")]),
      );
    },
    isActive: (collection, tokenId, creator) =>
      readContract<boolean>(clients, creatorAttestationAbi, "isActive", claimTuple(collection, tokenId, creator)),
    isClaimActive: (id) =>
      readContract<boolean>(clients, creatorAttestationAbi, "isClaimActive", [assertBytes32(id, "id")]),
    nonceOf: (creator) =>
      readContract<bigint>(clients, creatorAttestationAbi, "nonces", [assertNonZeroAddress(creator, "creator")]),
    prepareAttest(authorization, signature) {
      return encodeFunctionData({
        abi: creatorAttestationAbi,
        functionName: "attest",
        args: [normalizeAuthorization(authorization), assertClaimSignature(signature)],
      });
    },
    prepareReportClaim(id, reasonHash, evidenceURI) {
      return encodeFunctionData({
        abi: creatorAttestationAbi,
        functionName: "reportClaim",
        args: [...normalizeReport(id, reasonHash, evidenceURI)],
      });
    },
    prepareRevoke(collection, tokenId) {
      return encodeFunctionData({
        abi: creatorAttestationAbi,
        functionName: "revoke",
        args: [assertNonZeroAddress(collection, "collection"), assertUint(tokenId, "tokenId")],
      });
    },
    async attest(authorization, signature, options) {
      return sendWrite(
        clients,
        creatorAttestationAbi,
        "attest",
        [normalizeAuthorization({ ...authorization }), assertClaimSignature(signature)],
        undefined,
        options,
      );
    },
    async reportClaim(id, reasonHash, evidenceURI, options) {
      return sendWrite(
        clients,
        creatorAttestationAbi,
        "reportClaim",
        [...normalizeReport(id, reasonHash, evidenceURI)],
        undefined,
        options,
      );
    },
    async revoke(collection, tokenId, options) {
      return sendWrite(
        clients,
        creatorAttestationAbi,
        "revoke",
        [assertNonZeroAddress(collection, "collection"), assertUint(tokenId, "tokenId")],
        undefined,
        options,
      );
    },
  };
}
