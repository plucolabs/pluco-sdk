import { describe, expect, it } from "vitest";
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  type Address,
  type Hex,
  type TransactionReceipt,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  INTERFACE_IDS,
  PlucoSdkError,
  contractURIUpdatedFromReceipt,
  createStorefront,
  hashVoucher,
  rangeIdFromReceipt,
  storefrontAbi,
  validateVoucher,
} from "../src/index.js";
import type { Voucher } from "../src/types.js";

const PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const account = privateKeyToAccount(PK);
const STOREFRONT = "0x00000000000000000000000000000000000000AA" as Address;
const OTHER = "0x2222222222222222222222222222222222222222" as Address;
const ZERO = "0x0000000000000000000000000000000000000000" as Address;

const voucher: Voucher = {
  creator: account.address,
  rangeStart: 10n,
  rangeEnd: 20n,
  price: 100000000000000000n,
  expiresAt: 2000000000n,
  nonce: 7n,
  buyer: ZERO,
};

interface Call {
  functionName: string;
  args?: readonly unknown[];
}

/** Fake viem clients recording every read/write, with canned read results. */
function fakeClients(readResults: Record<string, unknown> = {}) {
  const reads: Call[] = [];
  const writes: Call[] = [];
  const hash = `0x${"ab".repeat(32)}` as Hex;
  const receipt = { status: "success", transactionHash: hash, logs: [] } as unknown as TransactionReceipt;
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
      return hash;
    },
    signTypedData: async () => `0x${"11".repeat(65)}`,
  };
  const client = createStorefront(publicClient as never, walletClient as never, STOREFRONT);
  return { client, reads, writes, hash, receipt };
}

function rangeReservedLog(rangeId: bigint, address: Address) {
  const topics = encodeEventTopics({
    abi: storefrontAbi,
    eventName: "RangeReserved",
    args: { rangeId, voucherHash: hashVoucher(voucher), creator: account.address },
  });
  const data = encodeAbiParameters(
    [{ type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint64" }],
    [voucher.buyer, voucher.rangeStart as bigint, voucher.rangeEnd as bigint, voucher.price as bigint, voucher.expiresAt as bigint],
  );
  return { address, topics, data } as unknown as TransactionReceipt["logs"][number];
}

describe("admin setters and encoders", () => {
  it("encodes every owner-only setter exactly", () => {
    const { client } = fakeClients();
    expect(decodeFunctionData({ abi: storefrontAbi, data: client.prepareSetFeeBps(250) })).toEqual({
      functionName: "setFeeBps",
      args: [250n],
    });
    expect(decodeFunctionData({ abi: storefrontAbi, data: client.prepareSetFeeBps(0n) }).args).toEqual([0n]);
    expect(decodeFunctionData({ abi: storefrontAbi, data: client.prepareSetRoyaltyBps(2_000) })).toEqual({
      functionName: "setRoyaltyBps",
      args: [2000n],
    });
    expect(decodeFunctionData({ abi: storefrontAbi, data: client.prepareSetTreasury(OTHER) })).toEqual({
      functionName: "setTreasury",
      args: [OTHER],
    });
    expect(decodeFunctionData({ abi: storefrontAbi, data: client.prepareSetVoucherSigner(OTHER) })).toEqual({
      functionName: "setVoucherSigner",
      args: [OTHER],
    });
    expect(decodeFunctionData({ abi: storefrontAbi, data: client.prepareSetContractURI("ipfs://collection") })).toEqual({
      functionName: "setContractURI",
      args: ["ipfs://collection"],
    });
    // Empty clears the contract URI on-chain.
    expect(decodeFunctionData({ abi: storefrontAbi, data: client.prepareSetContractURI("") }).args).toEqual([""]);
  });

  it("rejects above-cap bps and zero addresses before any RPC", async () => {
    const { client, writes } = fakeClients();
    expect(() => client.prepareSetFeeBps(1_001)).toThrow(/feeBps.*1000/);
    expect(() => client.prepareSetFeeBps(-1)).toThrow(/feeBps/);
    expect(() => client.prepareSetFeeBps(2.5)).toThrow(/feeBps/);
    expect(() => client.prepareSetRoyaltyBps(2_001n)).toThrow(/royaltyBps.*2000/);
    expect(() => client.prepareSetTreasury(ZERO)).toThrow(/treasury address: must not be the zero address/);
    expect(() => client.prepareSetVoucherSigner("0xbad" as Address)).toThrow(/voucherSigner address/);
    await expect(client.setFeeBps(1_001)).rejects.toThrow(/feeBps/);
    await expect(client.setTreasury(ZERO)).rejects.toThrow(/treasury/);
    expect(() => client.prepareSetContractURI("x".repeat(513))).toThrow(/contractURI.*512/);
    expect(() => client.prepareSetContractURI("ipfs://a b")).toThrow(/contractURI/);
    await expect(client.setContractURI("x".repeat(513))).rejects.toThrow(/contractURI.*512/);
    expect(writes).toEqual([]);
  });

  it("sends setters by name with validated args", async () => {
    const { client, writes, hash } = fakeClients();
    await expect(client.setFeeBps(300)).resolves.toEqual({ hash });
    await client.setRoyaltyBps(800n);
    await client.setTreasury(OTHER);
    await client.setVoucherSigner(OTHER);
    await client.setContractURI("ipfs://collection");
    expect(writes.map((w) => [w.functionName, w.args])).toEqual([
      ["setFeeBps", [300n]],
      ["setRoyaltyBps", [800n]],
      ["setTreasury", [OTHER]],
      ["setVoucherSigner", [OTHER]],
      ["setContractURI", ["ipfs://collection"]],
    ]);
  });
});

describe("completed read surface", () => {
  it("reads balance/owner/approval/interface/domain through the ABI names", async () => {
    const { client, reads } = fakeClients({
      balanceOf: 3n,
      ownerOf: OTHER,
      getApproved: ZERO,
      isApprovedForAll: true,
      supportsInterface: true,
      eip712Domain: ["0x0f", "PLUCOStorefront", "1", 8453n, STOREFRONT, `0x${"0".repeat(64)}`, []],
    });
    expect(await client.balanceOf(account.address)).toBe(3n);
    expect(await client.ownerOf(1n)).toBe(OTHER);
    expect(await client.getApproved(1n)).toBe(ZERO);
    expect(await client.isApprovedForAll(account.address, OTHER)).toBe(true);
    expect(await client.supportsInterface(INTERFACE_IDS.erc721)).toBe(true);
    expect(await client.eip712Domain()).toEqual({
      fields: "0x0f",
      name: "PLUCOStorefront",
      version: "1",
      chainId: 8453,
      verifyingContract: STOREFRONT,
      salt: `0x${"0".repeat(64)}`,
      extensions: [],
    });
    expect(reads.map((r) => r.functionName)).toEqual([
      "balanceOf",
      "ownerOf",
      "getApproved",
      "isApprovedForAll",
      "supportsInterface",
      "eip712Domain",
    ]);
  });

  it("returns every address read EIP-55 checksummed, even from lowercase decodes", async () => {
    const lower = account.address.toLowerCase() as Address;
    const { client } = fakeClients({
      ranges: [`0x${"00".repeat(32)}`, lower, ZERO, 10n, 20n, 100n, 2000000000n],
      tokenCreator: lower,
      royaltyInfo: [lower, 75n],
      treasury: lower,
      voucherSigner: lower,
      owner: lower,
      ownerOf: lower,
      getApproved: lower,
      eip712Domain: ["0x0f", "PLUCOStorefront", "1", 8453n, STOREFRONT.toLowerCase(), `0x${"0".repeat(64)}`, []],
    });
    const range = await client.getRange(1n);
    expect(range.creator).toBe(account.address);
    expect(range.buyer).toBe(ZERO);
    expect(await client.getTokenCreator(1n)).toBe(account.address);
    expect((await client.royaltyInfo(1n, 1000n)).receiver).toBe(account.address);
    expect(await client.getTreasury()).toBe(account.address);
    expect(await client.getVoucherSigner()).toBe(account.address);
    expect(await client.getOwner()).toBe(account.address);
    expect(await client.ownerOf(1n)).toBe(account.address);
    expect(await client.getApproved(1n)).toBe(account.address);
    expect((await client.eip712Domain()).verifyingContract).toBe(STOREFRONT);
  });

  it("rejects inputs that can only revert, before any RPC", async () => {
    const { client, reads } = fakeClients();
    await expect(client.balanceOf(ZERO)).rejects.toThrow(/owner address: must not be the zero address/);
    await expect(client.ownerOf(0n)).rejects.toThrow(/tokenId/);
    await expect(client.getApproved(0n)).rejects.toThrow(/tokenId/);
    await expect(client.getTokenURI(0n)).rejects.toThrow(/tokenId/);
    await expect(client.isApprovedForAll("0xbad" as Address, OTHER)).rejects.toThrow(/owner address/);
    await expect(client.isApprovedForAll(account.address, "0xbad" as Address)).rejects.toThrow(/operator address/);
    await expect(client.supportsInterface("0x1234")).rejects.toThrow(/interfaceId/);
    await expect(client.supportsInterface("80ac58cd" as Hex)).rejects.toThrow(/interfaceId/);
    expect(reads).toEqual([]);
  });

  it("fails loudly when fee/royalty reads exceed the contract caps", async () => {
    const { client } = fakeClients({ feeBps: 1_001n, royaltyBps: 2n ** 96n - 1n });
    await expect(client.getFeeBps()).rejects.toThrow(/feeBps 1001.*cap of 1000/);
    await expect(client.getRoyaltyBps()).rejects.toBeInstanceOf(PlucoSdkError);
    const ok = fakeClients({ feeBps: 250n, royaltyBps: 750n });
    expect(await ok.client.getFeeBps()).toBe(250);
    expect(await ok.client.getRoyaltyBps()).toBe(750);
  });

  it("rejects an eip712Domain chainId that is not a safe positive integer", async () => {
    const { client } = fakeClients({
      eip712Domain: ["0x0f", "PLUCOStorefront", "1", 2n ** 60n, STOREFRONT, `0x${"0".repeat(64)}`, []],
    });
    await expect(client.eip712Domain()).rejects.toThrow(/chainId/);
  });
});

describe("rangeIdFromReceipt", () => {
  it("parses the storefront's RangeReserved log and ignores other contracts", () => {
    const receipt = {
      logs: [rangeReservedLog(99n, OTHER), rangeReservedLog(7n, STOREFRONT)],
    } as unknown as TransactionReceipt;
    expect(rangeIdFromReceipt(receipt, STOREFRONT)).toBe(7n);
    const { client } = fakeClients();
    expect(client.rangeIdFromReceipt(receipt)).toBe(7n);
  });

  it("returns undefined without a matching log and validates its inputs", () => {
    const empty = { logs: [] } as unknown as TransactionReceipt;
    expect(rangeIdFromReceipt(empty, STOREFRONT)).toBeUndefined();
    const foreign = { logs: [rangeReservedLog(7n, OTHER)] } as unknown as TransactionReceipt;
    expect(rangeIdFromReceipt(foreign, STOREFRONT)).toBeUndefined();
    expect(() => rangeIdFromReceipt(null as never, STOREFRONT)).toThrow(/receipt/);
    expect(() => rangeIdFromReceipt(empty, "0xbad" as Address)).toThrow(/storefront address/);
  });

  it("reserve fills rangeId from the waited receipt only", async () => {
    const signature = `0x${"11".repeat(64)}1b` as Hex;
    const { client, receipt } = fakeClients();
    (receipt as { logs: unknown[] }).logs = [rangeReservedLog(42n, STOREFRONT)];
    const waited = await client.reserve(voucher, signature, { waitForReceipt: true });
    expect(waited.rangeId).toBe(42n);
    const unwaited = await client.reserve(voucher, signature);
    expect(unwaited.rangeId).toBeUndefined();
    expect(unwaited.receipt).toBeUndefined();
  });
});

function contractURILog(address: Address, uri: string) {
  return {
    address,
    topics: encodeEventTopics({ abi: storefrontAbi, eventName: "ContractURIUpdated" }),
    data: encodeAbiParameters([{ type: "string" }], [uri]),
  } as unknown as TransactionReceipt["logs"][number];
}

describe("contractURI (core 81006f9)", () => {
  it("reads contractURI through the ABI name", async () => {
    const { client, reads } = fakeClients({ contractURI: "ipfs://collection" });
    expect(await client.getContractURI()).toBe("ipfs://collection");
    expect(reads.map((r) => r.functionName)).toEqual(["contractURI"]);
  });

  it("parses ContractURIUpdated from a receipt and ignores other contracts", () => {
    const receipt = {
      logs: [contractURILog(OTHER, "ipfs://foreign"), contractURILog(STOREFRONT, "ipfs://collection")],
    } as unknown as TransactionReceipt;
    expect(contractURIUpdatedFromReceipt(receipt, STOREFRONT)).toEqual({ uri: "ipfs://collection" });
    const { client } = fakeClients();
    expect(client.contractURIUpdatedFromReceipt(receipt)).toEqual({ uri: "ipfs://collection" });
    expect(
      contractURIUpdatedFromReceipt({ logs: [] } as unknown as TransactionReceipt, STOREFRONT),
    ).toBeUndefined();
    expect(() => contractURIUpdatedFromReceipt(null as never, STOREFRONT)).toThrow(/receipt/);
    expect(() => contractURIUpdatedFromReceipt(receipt, "0xbad" as Address)).toThrow(/storefront address/);
  });
});

describe("strict object fields", () => {
  it("rejects unknown voucher and mint fields instead of dropping them", async () => {
    expect(() => validateVoucher({ ...voucher, buyerr: OTHER } as never)).toThrow(/unknown field "buyerr"/);
    expect(() => validateVoucher([] as never)).toThrow(/expected an object/);
    const { client } = fakeClients();
    const mint = { rangeId: 1n, tokenId: 1n, tokenURI: "ipfs://x", value: 1n };
    expect(() => client.prepareMintOnPurchase({ ...mint, val: 1n } as never)).toThrow(/unknown field "val"/);
    await expect(client.mintOnPurchase({ ...mint, val: 1n } as never)).rejects.toThrow(/unknown field "val"/);
  });
});
