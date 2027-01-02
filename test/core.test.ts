import { describe, expect, it } from "vitest";
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  keccak256,
  toHex,
  type Address,
  type Hex,
  type TransactionReceipt,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  CLAIM_TYPEHASH,
  COLLECTION_WIDE,
  FACTORY_DEFAULT_MAX_PER_WALLET,
  MAX_INVALIDATE_BATCH,
  MAX_NAME_LENGTH,
  MAX_PAGE_SIZE,
  MAX_RANGE_SIZE,
  MAX_SYMBOL_LENGTH,
  MAX_TOKEN_URI_LENGTH,
  collectionCreatedFromReceipt,
  collectionNameCategoryUpdatedFromReceipt,
  createAttestation,
  createFactory,
  createRegistry,
  createStorefront,
  creatorAttestationAbi,
  factoryAbi,
  rangeReservedFromReceipt,
  registryAbi,
  storefrontAbi,
  utf8ByteLength,
  validateCategory,
  validateEvidenceURI,
  validateMetadataURI,
  validateName,
  validatePageLimit,
  validateProvenance,
  validateContractURI,
  validateSymbol,
  validateTokenURI,
  validateVoucher,
} from "../src/index.js";

const PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const account = privateKeyToAccount(PK);
const CONTRACT = "0x00000000000000000000000000000000000000cc" as Address;
const OTHER = "0x2222222222222222222222222222222222222222" as Address;
const ZERO = "0x0000000000000000000000000000000000000000" as Address;
const HASH = `0x${"ab".repeat(32)}` as Hex;

interface Call {
  functionName: string;
  args?: readonly unknown[];
}

function fakeClients(readResults: Record<string, unknown> = {}) {
  const reads: Call[] = [];
  const writes: Call[] = [];
  const receipt = { status: "success", transactionHash: HASH, logs: [] } as unknown as TransactionReceipt;
  const publicClient = {
    chain: undefined,
    readContract: async (call: Call) => {
      reads.push(call);
      return readResults[call.functionName];
    },
    simulateContract: async () => ({}),
    waitForTransactionReceipt: async () => receipt,
    getChainId: async () => 8453,
  };
  const walletClient = {
    account,
    chain: undefined,
    writeContract: async (call: Call) => {
      writes.push(call);
      return HASH;
    },
    signTypedData: async () => `0x${"11".repeat(65)}`,
  };
  return { publicClient: publicClient as never, walletClient: walletClient as never, reads, writes, receipt };
}

describe("caps mirrored client-side (core 81006f9)", () => {
  it("exports the on-chain cap values", () => {
    expect(MAX_NAME_LENGTH).toBe(128);
    expect(MAX_SYMBOL_LENGTH).toBe(32);
    expect(MAX_TOKEN_URI_LENGTH).toBe(512);
    expect(MAX_RANGE_SIZE).toBe(1000);
    expect(MAX_INVALIDATE_BATCH).toBe(256);
    expect(MAX_PAGE_SIZE).toBe(100);
    expect(FACTORY_DEFAULT_MAX_PER_WALLET).toBe(10n);
  });

  it("measures string caps in UTF-8 bytes, not characters", () => {
    expect(utf8ByteLength("é".repeat(64))).toBe(128);
    expect(validateName("é".repeat(64))).toBe("é".repeat(64));
    expect(() => validateName("é".repeat(65))).toThrow(/name: 130 bytes exceeds.*128/);
    expect(() => validateName("")).toThrow(/name.*empty/);
    expect(() => validateSymbol("S".repeat(33))).toThrow(/symbol.*32/);
    expect(validateSymbol("S".repeat(32))).toHaveLength(32);
    expect(() => validateTokenURI(`ipfs://${"x".repeat(506)}`)).toThrow(/tokenURI.*512/);
    expect(() => validateTokenURI("ipfs://a b")).toThrow(/tokenURI/);
    expect(validateCategory("")).toBe("");
    expect(() => validateCategory("c".repeat(65))).toThrow(/category.*64/);
    expect(validateMetadataURI("")).toBe("");
    expect(() => validateMetadataURI("x".repeat(513))).toThrow(/metadataURI.*512/);
    expect(validateContractURI("")).toBe("");
    expect(() => validateProvenance("")).toThrow(/provenance.*empty/);
    expect(validatePageLimit(100)).toBe(100n);
    expect(() => validatePageLimit(101)).toThrow(/limit.*100/);
    expect(() => validatePageLimit(-1)).toThrow(/limit/);
  });

  it("validates evidence URIs like the attestation contract", () => {
    expect(validateEvidenceURI("https://example.com/proof")).toBe("https://example.com/proof");
    expect(validateEvidenceURI("ipfs://bafy123")).toBe("ipfs://bafy123");
    expect(validateEvidenceURI("ar://abc123")).toBe("ar://abc123");
    for (const bad of ["http://example.com", "https://", "https:///x", "https://?x", "ipfs://", "ipfs:///x", "ar://", "data:text/plain,hi"]) {
      expect(() => validateEvidenceURI(bad), bad).toThrow(/evidenceURI/);
    }
  });

  it("rejects voucher ranges longer than the 1000 maxRangeSize cap", () => {
    const voucher = {
      creator: account.address, rangeStart: 1n, rangeEnd: 1000n, price: 1n,
      expiresAt: 2000000000n, nonce: 1n, buyer: ZERO,
    };
    expect(() => validateVoucher(voucher)).not.toThrow();
    expect(() => validateVoucher({ ...voucher, rangeEnd: 1001n })).toThrow(/range length.*1000/);
  });

  it("rejects tokenURI >512 bytes and invalidate batches >256 in the storefront", () => {
    const { publicClient, walletClient } = fakeClients();
    const storefront = createStorefront(publicClient, walletClient, CONTRACT);
    expect(() =>
      storefront.prepareMintOnPurchase({ rangeId: 1n, tokenId: 1n, tokenURI: `ipfs://${"x".repeat(506)}`, value: 1n }),
    ).toThrow(/tokenURI.*512/);
    const hashes = Array.from({ length: 257 }, (_, i) => `0x${(i + 1).toString(16).padStart(64, "0")}` as Hex);
    expect(() => storefront.prepareInvalidateVouchers(hashes)).toThrow(/batch cap of 256/);
    expect(storefront.prepareInvalidateVouchers(hashes.slice(0, 256))).toMatch(/^0x/);
  });

  it("decodes RangeReserved with the buyer field and royaltyInfo zero for unminted", async () => {
    const voucherHash = HASH;
    const log = {
      address: CONTRACT,
      topics: encodeEventTopics({
        abi: storefrontAbi, eventName: "RangeReserved",
        args: { rangeId: 5n, voucherHash, creator: account.address },
      }),
      data: encodeAbiParameters(
        [{ type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint64" }],
        [OTHER, 10n, 20n, 100n, 2000000000n],
      ),
    } as unknown as TransactionReceipt["logs"][number];
    const receipt = { logs: [log] } as unknown as TransactionReceipt;
    expect(rangeReservedFromReceipt(receipt, CONTRACT)).toEqual({
      rangeId: 5n, voucherHash, creator: account.address, buyer: OTHER,
      rangeStart: 10n, rangeEnd: 20n, price: 100n, expiresAt: 2000000000n,
    });
    const { publicClient, walletClient } = fakeClients({ royaltyInfo: [ZERO, 0n], maxRangeSize: 1001n });
    const storefront = createStorefront(publicClient, walletClient, CONTRACT);
    expect(storefront.rangeReservedFromReceipt(receipt)?.buyer).toBe(OTHER);
    expect(await storefront.royaltyInfo(999n, 1000n)).toEqual({ receiver: ZERO, royaltyAmount: 0n });
    await expect(storefront.getMaxRangeSize()).rejects.toThrow(/maxRangeSize 1001.*1\.\.1000/);
  });
});

describe("factory client", () => {
  it("reads pages/config and validates page limits", async () => {
    const fakes = fakeClients({
      collectionCount: 2n, collectionsPage: [OTHER], collectionsByCreatorPage: [OTHER],
      registry: OTHER, treasury: account.address, feeBps: 250n,
    });
    const factory = createFactory(fakes.publicClient, fakes.walletClient, CONTRACT);
    expect(factory.address).toBe(CONTRACT);
    expect(await factory.collectionCount()).toBe(2n);
    expect(await factory.collectionsPage(0n, 100)).toEqual([OTHER]);
    expect(await factory.collectionsByCreatorPage(account.address, 0, 10)).toEqual([OTHER]);
    expect(await factory.getRegistry()).toBe(OTHER);
    expect(await factory.getTreasury()).toBe(account.address);
    expect(await factory.getFeeBps()).toBe(250);
    await expect(factory.collectionsPage(0n, 101)).rejects.toThrow(/limit/);
  });

  it("encodes/sends create + createSimple with cap validation and parses CollectionCreated", async () => {
    const fakes = fakeClients();
    const factory = createFactory(fakes.publicClient, fakes.walletClient, CONTRACT);
    const params = {
      name: "Sovereigns", symbol: "SOV", category: "pixel", metadataURI: "ipfs://meta",
      maxSupply: 51n, mintPrice: 0n, maxPerWallet: 2n, royaltyBps: 1000, firstTokenURI: "ipfs://1",
    };
    const decoded = decodeFunctionData({ abi: factoryAbi, data: factory.prepareCreate(params) });
    expect(decoded.functionName).toBe("create");
    expect(decoded.args?.[0]).toEqual({ ...params, royaltyBps: 1000n });
    expect(decodeFunctionData({
      abi: factoryAbi,
      data: factory.prepareCreateSimple({ name: "Sovereigns", symbol: "SOV", royaltyBps: 1000, firstTokenURI: "ipfs://1" }),
    }).args).toEqual(["Sovereigns", "SOV", 1000n, "ipfs://1"]);
    expect(() => factory.prepareCreate({ ...params, name: "n".repeat(129) })).toThrow(/name.*128/);
    expect(() => factory.prepareCreate({ ...params, category: "c".repeat(65) })).toThrow(/category/);
    expect(() => factory.prepareCreate({ ...params, royaltyBps: 2001 })).toThrow(/royaltyBps.*2000/);
    expect(() => factory.prepareCreateSimple({ name: "S", symbol: "SOV", royaltyBps: 0, firstTokenURI: "" })).toThrow(/tokenURI/);
    // Empty firstTokenURI is allowed on full create (no first mint).
    expect(factory.prepareCreate({ ...params, firstTokenURI: "" })).toMatch(/^0x/);

    const log = {
      address: CONTRACT,
      topics: encodeEventTopics({
        abi: factoryAbi, eventName: "CollectionCreated",
        args: { collection: OTHER, creator: account.address },
      }),
      data: encodeAbiParameters([{ type: "string" }, { type: "string" }], ["Sovereigns", "SOV"]),
    } as unknown as TransactionReceipt["logs"][number];
    (fakes.receipt as { logs: unknown[] }).logs = [log];
    const created = await factory.create(params, { waitForReceipt: true });
    expect(created.collection).toBe(OTHER);
    expect(factory.collectionCreatedFromReceipt(fakes.receipt)).toEqual({
      collection: OTHER, creator: account.address, name: "Sovereigns", symbol: "SOV",
    });
    expect(collectionCreatedFromReceipt({ logs: [] } as unknown as TransactionReceipt, CONTRACT)).toBeUndefined();
    await factory.createSimple({ name: "Sovereigns", symbol: "SOV", royaltyBps: 1000, firstTokenURI: "ipfs://1" });
    expect(fakes.writes.map((w) => w.functionName)).toEqual(["create", "create"]);
  });
});

describe("registry client", () => {
  const record = {
    collection: OTHER, artist: account.address, name: "Sovereigns", category: "pixel",
    metadataURI: "ipfs://meta", registeredAt: 1700000000n, active: true,
  };

  it("reads records/pages and encodes the new writes", async () => {
    const fakes = fakeClients({
      get: record, isRegistered: true, isActive: true, artistOf: account.address,
      collectionCount: 1n, collectionsByArtistPage: [OTHER], page: [record],
    });
    const registry = createRegistry(fakes.publicClient, fakes.walletClient, CONTRACT);
    expect(await registry.getCollection(OTHER)).toEqual(record);
    expect(await registry.isRegistered(OTHER)).toBe(true);
    expect(await registry.isActive(OTHER)).toBe(true);
    expect(await registry.artistOf(OTHER)).toBe(account.address);
    expect(await registry.collectionCount()).toBe(1n);
    expect(await registry.collectionsByArtistPage(account.address, 0n, 100)).toEqual([OTHER]);
    expect(await registry.page(0n, 100)).toEqual([record]);
    await expect(registry.page(0n, 101)).rejects.toThrow(/limit/);

    expect(decodeFunctionData({
      abi: registryAbi, data: registry.prepareSetNameCategory(OTHER, "New Name", "art"),
    })).toEqual({ functionName: "setNameCategory", args: [OTHER, "New Name", "art"] });
    expect(decodeFunctionData({ abi: registryAbi, data: registry.prepareSyncArtist(OTHER) })).toEqual({
      functionName: "syncArtist", args: [OTHER],
    });
    expect(decodeFunctionData({
      abi: registryAbi, data: registry.prepareRegister(OTHER, "Sovereigns", "pixel", "ipfs://meta"),
    }).functionName).toBe("register");
    expect(decodeFunctionData({
      abi: registryAbi, data: registry.prepareSetMetadataURI(OTHER, "ipfs://new"),
    }).args).toEqual([OTHER, "ipfs://new"]);
    expect(() => registry.prepareSetNameCategory(OTHER, "", "art")).toThrow(/name.*empty/);
    expect(() => registry.prepareSetNameCategory(OTHER, "n".repeat(129), "art")).toThrow(/name.*128/);
    expect(() => registry.prepareSyncArtist(ZERO)).toThrow(/collection/);
  });

  it("sends register/setNameCategory/setMetadataURI/syncArtist", async () => {
    const fakes = fakeClients();
    const registry = createRegistry(fakes.publicClient, fakes.walletClient, CONTRACT);
    await registry.register(OTHER, "Sovereigns", "pixel", "ipfs://meta");
    await registry.setNameCategory(OTHER, "New Name", "art");
    await registry.setMetadataURI(OTHER, "ipfs://new");
    await registry.syncArtist(OTHER);
    expect(fakes.writes.map((w) => w.functionName)).toEqual([
      "register", "setNameCategory", "setMetadataURI", "syncArtist",
    ]);
    await expect(registry.setNameCategory(OTHER, "n".repeat(129), "art")).rejects.toThrow(/name/);
    expect(fakes.writes).toHaveLength(4);
  });

  it("parses CollectionNameCategoryUpdated from a receipt and ignores other contracts", () => {
    const fakes = fakeClients();
    const registry = createRegistry(fakes.publicClient, fakes.walletClient, CONTRACT);
    const log = (address: Address) => ({
      address,
      topics: encodeEventTopics({
        abi: registryAbi, eventName: "CollectionNameCategoryUpdated", args: { collection: OTHER },
      }),
      data: encodeAbiParameters([{ type: "string" }, { type: "string" }], ["New Name", "art"]),
    }) as unknown as TransactionReceipt["logs"][number];
    const receipt = { logs: [log(OTHER), log(CONTRACT)] } as unknown as TransactionReceipt;
    const expected = { collection: OTHER, name: "New Name", category: "art" };
    expect(registry.collectionNameCategoryUpdatedFromReceipt(receipt)).toEqual(expected);
    expect(collectionNameCategoryUpdatedFromReceipt(receipt, CONTRACT)).toEqual(expected);
    expect(
      collectionNameCategoryUpdatedFromReceipt({ logs: [log(OTHER)] } as unknown as TransactionReceipt, CONTRACT),
    ).toBeUndefined();
    expect(
      collectionNameCategoryUpdatedFromReceipt({ logs: [] } as unknown as TransactionReceipt, CONTRACT),
    ).toBeUndefined();
  });
});

describe("attestation client", () => {
  const authorization = {
    collection: OTHER, tokenId: COLLECTION_WIDE, creator: account.address,
    statementHash: HASH, contentHash: HASH, evidenceURI: "ipfs://proof",
    nonce: 0n, deadline: 2000000000n, validUntil: 0n,
  };
  const claim = {
    collection: OTHER, tokenId: COLLECTION_WIDE, creator: account.address,
    statementHash: HASH, contentHash: HASH, evidenceURI: "ipfs://proof",
    createdAt: 1700000000n, validUntil: 0n, revoked: false, superseded: false,
  };

  it("exports CLAIM_TYPEHASH matching the contract definition", () => {
    expect(CLAIM_TYPEHASH).toBe(
      keccak256(toHex("CreatorClaim(address collection,uint256 tokenId,address creator,bytes32 statementHash,bytes32 contentHash,string evidenceURI,uint256 nonce,uint64 deadline,uint64 validUntil)")),
    );
    expect(COLLECTION_WIDE).toBe(2n ** 256n - 1n);
  });

  it("reads typehash/claimIds/claims and encodes attest", async () => {
    const fakes = fakeClients({
      CLAIM_TYPEHASH, claimId: HASH, claimDigest: HASH, getClaim: claim, getClaimById: claim,
      isActive: true, isClaimActive: true, nonces: 1n,
    });
    const attestation = createAttestation(fakes.publicClient, fakes.walletClient, CONTRACT);
    expect(await attestation.claimTypehash()).toBe(CLAIM_TYPEHASH);
    expect(await attestation.claimId(OTHER, COLLECTION_WIDE, account.address)).toBe(HASH);
    expect(await attestation.claimIdForNonce(OTHER, COLLECTION_WIDE, account.address, 0n)).toBe(HASH);
    // Overloads distinguished by arg count.
    expect(fakes.reads.filter((r) => r.functionName === "claimId").map((r) => r.args?.length)).toEqual([3, 4]);
    expect(await attestation.claimDigest(authorization)).toBe(HASH);
    expect(await attestation.getClaim(OTHER, COLLECTION_WIDE, account.address)).toEqual(claim);
    expect(await attestation.getClaimById(HASH)).toEqual(claim);
    expect(await attestation.isActive(OTHER, 1n, account.address)).toBe(true);
    expect(await attestation.isClaimActive(HASH)).toBe(true);
    expect(await attestation.nonceOf(account.address)).toBe(1n);

    const signature = `0x${"11".repeat(65)}` as Hex;
    const decoded = decodeFunctionData({
      abi: creatorAttestationAbi, data: attestation.prepareAttest(authorization, signature),
    });
    expect(decoded.functionName).toBe("attest");
    expect(decoded.args?.[1]).toBe(signature);
    expect(() => attestation.prepareAttest({ ...authorization, evidenceURI: "http://x" }, signature)).toThrow(/evidenceURI/);
    expect(() => attestation.prepareAttest({ ...authorization, statementHash: `0x${"0".repeat(64)}` as Hex }, signature)).toThrow(/statementHash/);
    expect(() => attestation.prepareAttest(authorization, "0x1234")).toThrow(/signature/);
    await attestation.attest(authorization, signature);
    expect(fakes.writes.map((w) => w.functionName)).toEqual(["attest"]);
  });
});
