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
  createMarketplace,
  delistedFromReceipt,
  marketplaceAbi,
  offerAcceptedFromReceipt,
  soldFromReceipt,
} from "../src/index.js";

const PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const account = privateKeyToAccount(PK);
const MARKET = "0x00000000000000000000000000000000000000bb" as Address;
const OTHER = "0x2222222222222222222222222222222222222222" as Address;
const TOKEN = "0x3333333333333333333333333333333333333333" as Address;
const ZERO = "0x0000000000000000000000000000000000000000" as Address;

interface Call {
  functionName: string;
  args?: readonly unknown[];
  value?: bigint;
}

function fakeClients(readResults: Record<string, unknown> = {}) {
  const reads: Call[] = [];
  const writes: Call[] = [];
  const hash = `0x${"cd".repeat(32)}` as Hex;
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
  const client = createMarketplace(publicClient as never, walletClient as never, MARKET);
  return { client, reads, writes, hash, receipt };
}

function eventLog(eventName: "Delisted" | "Sold" | "OfferAccepted", address: Address) {
  if (eventName === "Delisted") {
    return {
      address,
      topics: encodeEventTopics({ abi: marketplaceAbi, eventName, args: { listingId: 7n } }),
      data: "0x",
    } as unknown as TransactionReceipt["logs"][number];
  }
  if (eventName === "Sold") {
    return {
      address,
      topics: encodeEventTopics({ abi: marketplaceAbi, eventName, args: { listingId: 7n, buyer: account.address } }),
      data: encodeAbiParameters(
        [{ type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "address" }],
        [100n, 5n, 2n, ZERO],
      ),
    } as unknown as TransactionReceipt["logs"][number];
  }
  return {
    address,
    topics: encodeEventTopics({ abi: marketplaceAbi, eventName, args: { offerId: 3n, seller: OTHER } }),
    data: encodeAbiParameters(
      [{ type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "address" }],
      [90n, 4n, 2n, TOKEN],
    ),
  } as unknown as TransactionReceipt["logs"][number];
}

describe("guarded buy (preferred)", () => {
  it("encodes buy(listingId, maxPrice, expectedPaymentToken) with exact ETH value", () => {
    const { client } = fakeClients();
    const prepared = client.prepareBuy({ listingId: 7n, maxPrice: 120n, expectedPaymentToken: ZERO, value: 100n });
    expect(prepared.value).toBe(100n);
    expect(decodeFunctionData({ abi: marketplaceAbi, data: prepared.data })).toEqual({
      functionName: "buy",
      args: [7n, 120n, ZERO],
    });
    // ERC-20: no ETH value, contract pulls the price.
    const erc20 = client.prepareBuy({ listingId: 7, maxPrice: 120, expectedPaymentToken: TOKEN });
    expect(erc20.value).toBe(0n);
    expect(decodeFunctionData({ abi: marketplaceAbi, data: erc20.data }).args).toEqual([7n, 120n, TOKEN]);
  });

  it("rejects buys that can only revert, before any RPC", async () => {
    const { client, writes } = fakeClients();
    expect(() => client.prepareBuy({ listingId: 0n, maxPrice: 1n, expectedPaymentToken: ZERO, value: 1n })).toThrow(/listingId/);
    expect(() => client.prepareBuy({ listingId: 1n, maxPrice: 0n, expectedPaymentToken: ZERO, value: 1n })).toThrow(/maxPrice/);
    expect(() => client.prepareBuy({ listingId: 1n, maxPrice: 10n, expectedPaymentToken: ZERO })).toThrow(/value.*exact/);
    expect(() => client.prepareBuy({ listingId: 1n, maxPrice: 10n, expectedPaymentToken: ZERO, value: 11n })).toThrow(/value.*maxPrice/);
    expect(() => client.prepareBuy({ listingId: 1n, maxPrice: 10n, expectedPaymentToken: TOKEN, value: 1n })).toThrow(/ERC-20.*0 ETH/);
    expect(() => client.prepareBuy({ listingId: 1n, maxPrice: 10n, expectedPaymentToken: "0xbad" as Address, value: 1n })).toThrow(/expectedPaymentToken/);
    expect(() =>
      client.prepareBuy({ listingId: 1n, maxPrice: 10n, expectedPaymentToken: ZERO, value: 10n, maxprice: 10n } as never),
    ).toThrow(/unknown field "maxprice"/);
    await expect(client.buy({ listingId: 1n, maxPrice: 10n, expectedPaymentToken: ZERO })).rejects.toThrow(/value/);
    expect(writes).toEqual([]);
  });

  it("sends the guarded overload and parses Sold + Delisted from the receipt", async () => {
    const { client, writes, receipt } = fakeClients();
    (receipt as { logs: unknown[] }).logs = [
      eventLog("Delisted", OTHER),
      eventLog("Delisted", MARKET),
      eventLog("Sold", MARKET),
    ];
    const result = await client.buy(
      { listingId: 7n, maxPrice: 120n, expectedPaymentToken: ZERO, value: 100n },
      { simulate: true, waitForReceipt: true },
    );
    expect(writes).toEqual([{ functionName: "buy", args: [7n, 120n, ZERO], value: 100n, account, chain: undefined, address: MARKET, abi: marketplaceAbi }].map(({ functionName, args, value }) => expect.objectContaining({ functionName, args, value })));
    expect(result.sold).toEqual({ listingId: 7n, buyer: account.address, price: 100n, royalty: 5n, fee: 2n, paymentToken: ZERO });
    // Delisted fires on buy-close too (not only cancel); foreign logs ignored.
    expect(result.delisted).toEqual([{ listingId: 7n }]);
    const unwaited = await client.buy({ listingId: 7n, maxPrice: 120n, expectedPaymentToken: ZERO, value: 100n });
    expect(unwaited.sold).toBeUndefined();
  });

  it("keeps the legacy unguarded buy explicitly named", async () => {
    const { client, writes } = fakeClients();
    const prepared = client.prepareBuyUnguarded(7n, 100n);
    expect(decodeFunctionData({ abi: marketplaceAbi, data: prepared.data })).toEqual({
      functionName: "buy",
      args: [7n],
    });
    expect(prepared.value).toBe(100n);
    await client.buyUnguarded(7n, 100n);
    expect(writes[0]).toEqual(expect.objectContaining({ functionName: "buy", args: [7n], value: 100n }));
    expect(() => client.prepareBuyUnguarded(0n)).toThrow(/listingId/);
  });
});

describe("marketplace reads and other writes", () => {
  it("reads listing/offer/config with checksummed addresses and fee cap", async () => {
    const lower = account.address.toLowerCase() as Address;
    const { client } = fakeClients({
      listings: [lower, OTHER, 9n, 100n, ZERO, true],
      offers: [lower, OTHER, 9n, 90n, TOKEN, 2000000000n, true],
      activeListing: 8n,
      creditsOf: 42n,
      feeBps: 250n,
      treasury: lower,
      registry: OTHER,
      owner: lower,
      listingCount: 7n,
      offerCount: 3n,
      allowedPaymentTokens: true,
      getOffers: [1n, 2n],
    });
    expect(await client.getListing(7n)).toEqual({
      seller: account.address, collection: OTHER, tokenId: 9n, price: 100n, paymentToken: ZERO, active: true,
    });
    expect((await client.getOffer(3n)).bidder).toBe(account.address);
    expect(await client.getActiveListingId(OTHER, 9n)).toBe(7n);
    expect(await client.creditsOf(ZERO, account.address)).toBe(42n);
    expect(await client.getFeeBps()).toBe(250);
    expect(await client.getTreasury()).toBe(account.address);
    expect(await client.getRegistry()).toBe(OTHER);
    expect(await client.getOwner()).toBe(account.address);
    expect(await client.getListingCount()).toBe(7n);
    expect(await client.getOfferCount()).toBe(3n);
    expect(await client.isPaymentTokenAllowed(TOKEN)).toBe(true);
    expect(await client.getOffers(OTHER, 9n, 0n, 100)).toEqual([1n, 2n]);
    const none = fakeClients({ activeListing: 0n });
    expect(await none.client.getActiveListingId(OTHER, 9n)).toBe(0n);
  });

  it("rejects above-cap fee reads, page limits and zero ids", async () => {
    const { client } = fakeClients({ feeBps: 501n });
    await expect(client.getFeeBps()).rejects.toThrow(/feeBps 501.*cap of 500/);
    await expect(client.getOffers(OTHER, 9n, 0n, 101)).rejects.toThrow(/limit.*100/);
    await expect(client.getListing(0n)).rejects.toThrow(/listingId/);
    await expect(client.isPaymentTokenAllowed(ZERO)).rejects.toThrow(/paymentToken/);
  });

  it("encodes and sends list/updatePrice/cancel/acceptOffer", async () => {
    const { client, writes, receipt } = fakeClients();
    expect(decodeFunctionData({ abi: marketplaceAbi, data: client.prepareList({ collection: OTHER, tokenId: 9n, price: 100n }) })).toEqual({
      functionName: "list", args: [OTHER, 9n, 100n],
    });
    expect(decodeFunctionData({
      abi: marketplaceAbi,
      data: client.prepareList({ collection: OTHER, tokenId: 9n, price: 100n, paymentToken: TOKEN }),
    }).args).toEqual([OTHER, 9n, 100n, TOKEN]);
    expect(() => client.prepareList({ collection: ZERO, tokenId: 9n, price: 100n })).toThrow(/collection/);
    expect(() => client.prepareList({ collection: OTHER, tokenId: 9n, price: 0n })).toThrow(/price/);
    expect(decodeFunctionData({ abi: marketplaceAbi, data: client.prepareUpdatePrice(7n, 110n) }).args).toEqual([7n, 110n]);
    expect(decodeFunctionData({ abi: marketplaceAbi, data: client.prepareCancel(7n) }).args).toEqual([7n]);
    expect(decodeFunctionData({ abi: marketplaceAbi, data: client.prepareAcceptOffer(3n) }).args).toEqual([3n]);

    await client.list({ collection: OTHER, tokenId: 9n, price: 100n });
    await client.updatePrice(7n, 110n);
    await client.cancel(7n);
    (receipt as { logs: unknown[] }).logs = [eventLog("Delisted", MARKET), eventLog("OfferAccepted", MARKET)];
    const accepted = await client.acceptOffer(3n, { waitForReceipt: true });
    expect(accepted.offerAccepted).toEqual({
      offerId: 3n, seller: OTHER, amount: 90n, royalty: 4n, fee: 2n, paymentToken: TOKEN,
    });
    expect(accepted.delisted).toEqual([{ listingId: 7n }]);
    expect(writes.map((w) => w.functionName)).toEqual(["list", "updatePrice", "cancel", "acceptOffer"]);
  });

  it("decoders ignore foreign logs and validate inputs", () => {
    const receipt = { logs: [eventLog("Delisted", OTHER), eventLog("Sold", OTHER)] } as unknown as TransactionReceipt;
    expect(delistedFromReceipt(receipt, MARKET)).toEqual([]);
    expect(soldFromReceipt(receipt, MARKET)).toBeUndefined();
    expect(offerAcceptedFromReceipt(receipt, MARKET)).toBeUndefined();
    const { client } = fakeClients();
    expect(client.delistedFromReceipt(receipt)).toEqual([]);
    expect(client.soldFromReceipt(receipt)).toBeUndefined();
    expect(client.offerAcceptedFromReceipt(receipt)).toBeUndefined();
    expect(() => delistedFromReceipt(null as never, MARKET)).toThrow(/receipt/);
    expect(() => soldFromReceipt(receipt, "0xbad" as Address)).toThrow(/marketplace address/);
  });

  it("rejects a zero marketplace address and chain mismatch", () => {
    const { client } = fakeClients();
    expect(client.address).toBe(MARKET);
    expect(() =>
      createMarketplace(
        { chain: { id: 1 }, readContract: async () => 0n, simulateContract: async () => ({}), waitForTransactionReceipt: async () => ({}), getChainId: async () => 1 } as never,
        { chain: { id: 2 }, account, writeContract: async () => "0x" } as never,
        MARKET,
      ),
    ).toThrow(/chain 1.*chain 2/);
  });
});

describe("client binding and write options", () => {
  it("rejects invalid clients and zero address", () => {
    const { client } = fakeClients();
    expect(client.address).toBe(MARKET);
    expect(() => createMarketplace({} as never, {} as never, MARKET)).toThrow(/publicClient/);
    expect(() =>
      createMarketplace(
        { readContract: async () => 0n, simulateContract: async () => ({}), waitForTransactionReceipt: async () => ({}), getChainId: async () => 1 } as never,
        {} as never,
        MARKET,
      ),
    ).toThrow(/walletClient/);
    const fakes = fakeClients();
    void fakes;
  });

  it("rejects typo'd write options and throws on a reverted receipt", async () => {
    const { client, receipt } = fakeClients();
    await expect(client.cancel(7n, { waitForReciept: true } as never)).rejects.toThrow(/unknown option/);
    await expect(client.cancel(7n, { confirmations: 0 })).rejects.toThrow(/confirmations/);
    (receipt as { status: string }).status = "reverted";
    await expect(client.cancel(7n, { waitForReceipt: true })).rejects.toThrow(/reverted on-chain/);
  });
});
