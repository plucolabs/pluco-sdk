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
  PlucoSdkError,
  createAttestation,
  createMarketplace,
  createRegistry,
  marketplaceAbi,
  offerMadeFromReceipt,
} from "../src/index.js";

const PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const account = privateKeyToAccount(PK);
const MARKET = "0x00000000000000000000000000000000000000bb" as Address;
const COLLECTION = "0x1111111111111111111111111111111111111111" as Address;
const TOKEN = "0x3333333333333333333333333333333333333333" as Address;
const ZERO = "0x0000000000000000000000000000000000000000" as Address;
const FUTURE = BigInt(Math.floor(Date.now() / 1000) + 86_400);

interface Call {
  functionName: string;
  args?: readonly unknown[];
  value?: bigint;
}

function fake<T>(create: (pub: never, wallet: never, address: Address) => T, readResults: Record<string, unknown> = {}) {
  const writes: Call[] = [];
  const hash = `0x${"cd".repeat(32)}` as Hex;
  const receipt = { status: "success", transactionHash: hash, logs: [] } as unknown as TransactionReceipt;
  const publicClient = {
    chain: undefined,
    readContract: async (call: Call) => readResults[call.functionName],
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
  return { client: create(publicClient as never, walletClient as never, MARKET), writes, hash, receipt };
}

describe("marketplace offers + credits + admin (0.4.1)", () => {
  it("encodes an ETH makeOffer with value = amount and an ERC-20 one with value 0", () => {
    const { client } = fake(createMarketplace);
    const eth = client.prepareMakeOffer({ collection: COLLECTION, tokenId: 1n, amount: 100n, expiresAt: FUTURE });
    expect(eth.value).toBe(100n);
    expect(decodeFunctionData({ abi: marketplaceAbi, data: eth.data })).toMatchObject({
      functionName: "makeOffer",
      args: [COLLECTION, 1n, FUTURE],
    });
    const erc20 = client.prepareMakeOffer({
      collection: COLLECTION,
      tokenId: 1n,
      amount: 100n,
      paymentToken: TOKEN,
      expiresAt: FUTURE,
    });
    expect(erc20.value).toBe(0n);
    expect(decodeFunctionData({ abi: marketplaceAbi, data: erc20.data }).args).toEqual([
      COLLECTION,
      1n,
      100n,
      TOKEN,
      FUTURE,
    ]);
  });

  it("rejects past expiry, zero amount and unknown fields before any RPC", () => {
    const { client } = fake(createMarketplace);
    expect(() =>
      client.prepareMakeOffer({ collection: COLLECTION, tokenId: 1n, amount: 100n, expiresAt: 1n }),
    ).toThrow(PlucoSdkError);
    expect(() =>
      client.prepareMakeOffer({ collection: COLLECTION, tokenId: 1n, amount: 0n, expiresAt: FUTURE }),
    ).toThrow(PlucoSdkError);
    expect(() =>
      client.prepareMakeOffer({ collection: COLLECTION, tokenId: 1n, amount: 100n, expiresAt: FUTURE, price: 1n } as never),
    ).toThrow(/unknown field/);
  });

  it("writes makeOffer/cancelOffer/expireOffer and parses OfferMade from a waited receipt", async () => {
    const { client, writes, receipt } = fake(createMarketplace);
    const log = {
      address: MARKET,
      topics: encodeEventTopics({
        abi: marketplaceAbi,
        eventName: "OfferMade",
        args: { offerId: 9n, collection: COLLECTION, tokenId: 1n },
      }),
      data: encodeAbiParameters(
        [
          { type: "address" },
          { type: "uint256" },
          { type: "uint64" },
          { type: "address" },
        ],
        [account.address, 100n, FUTURE, ZERO],
      ),
    } as unknown as TransactionReceipt["logs"][number];
    (receipt as { logs: unknown[] }).logs = [log];
    const result = await client.makeOffer(
      { collection: COLLECTION, tokenId: 1n, amount: 100n, expiresAt: FUTURE },
      { waitForReceipt: true },
    );
    expect(writes[0]).toMatchObject({ functionName: "makeOffer", value: 100n });
    expect(result.offerId).toBe(9n);
    expect(result.offerMade).toMatchObject({ amount: 100n, bidder: account.address });
    expect(offerMadeFromReceipt(receipt, MARKET)?.offerId).toBe(9n);
    await client.makeOffer({ collection: COLLECTION, tokenId: 2n, amount: 50n, paymentToken: TOKEN, expiresAt: FUTURE });
    expect(writes[1]).toMatchObject({ functionName: "makeOffer", args: [COLLECTION, 2n, 50n, TOKEN, FUTURE] });
    await client.cancelOffer(9n);
    await client.expireOffer(9n);
    expect(writes.map((w) => w.functionName)).toEqual(["makeOffer", "makeOffer", "cancelOffer", "expireOffer"]);
    expect(() => client.prepareCancelOffer(0n)).toThrow(PlucoSdkError);
  });

  it("withdraws ETH/ERC-20 credits, to self or a recipient", async () => {
    const { client, writes } = fake(createMarketplace);
    await client.withdraw();
    await client.withdraw(TOKEN);
    await client.withdrawTo(COLLECTION);
    await client.withdrawTo(COLLECTION, TOKEN);
    expect(writes.map((w) => [w.functionName, w.args])).toEqual([
      ["withdraw", []],
      ["withdraw", [TOKEN]],
      ["withdrawTo", [COLLECTION]],
      ["withdrawTo", [TOKEN, COLLECTION]],
    ]);
    expect(() => client.prepareWithdrawTo(ZERO)).toThrow(PlucoSdkError);
  });

  it("admin setters validate caps/booleans/zero addresses; isPaused reads paused()", async () => {
    const { client, writes } = fake(createMarketplace, { paused: true });
    expect(await client.isPaused()).toBe(true);
    await client.pause();
    await client.unpause();
    await client.setFee(250);
    await client.setPaymentToken(TOKEN, true);
    await client.setRegistry(COLLECTION);
    await client.setTreasury(COLLECTION);
    expect(writes.map((w) => w.functionName)).toEqual([
      "pause",
      "unpause",
      "setFee",
      "setPaymentToken",
      "setRegistry",
      "setTreasury",
    ]);
    expect(() => client.prepareSetFee(501)).toThrow(PlucoSdkError);
    expect(() => client.prepareSetPaymentToken(ZERO, true)).toThrow(PlucoSdkError);
    expect(() => client.prepareSetPaymentToken(TOKEN, "yes" as never)).toThrow(PlucoSdkError);
    expect(() => client.prepareSetRegistry(ZERO)).toThrow(PlucoSdkError);
  });
});

describe("registry + attestation admin (0.4.1)", () => {
  it("registry registerFor/setActive/forceDelist/setRegistrar write and validate", async () => {
    const { client, writes } = fake(createRegistry);
    await client.registerFor(COLLECTION, account.address, "Sovereigns", "pixel", "ipfs://meta");
    await client.setActive(COLLECTION, false);
    await client.forceDelist(COLLECTION);
    await client.setRegistrar(account.address, true);
    expect(writes.map((w) => w.functionName)).toEqual(["registerFor", "setActive", "forceDelist", "setRegistrar"]);
    expect(() => client.prepareRegisterFor(COLLECTION, ZERO, "x", "", "")).toThrow(PlucoSdkError);
    expect(() => client.prepareSetActive(COLLECTION, 1 as never)).toThrow(PlucoSdkError);
    expect(() => client.prepareSetRegistrar(ZERO, true)).toThrow(PlucoSdkError);
  });

  it("attestation reportClaim/revoke write and validate hashes/evidence", async () => {
    const { client, writes } = fake(createAttestation);
    const id = `0x${"ab".repeat(32)}` as Hex;
    const reason = `0x${"ef".repeat(32)}` as Hex;
    await client.reportClaim(id, reason, "https://example.com/evidence");
    await client.revoke(COLLECTION, 1n);
    expect(writes.map((w) => w.functionName)).toEqual(["reportClaim", "revoke"]);
    const zeroHash = `0x${"0".repeat(64)}` as Hex;
    expect(() => client.prepareReportClaim(zeroHash, reason, "https://example.com")).toThrow(PlucoSdkError);
    expect(() => client.prepareReportClaim(id, zeroHash, "https://example.com")).toThrow(PlucoSdkError);
    expect(() => client.prepareReportClaim(id, reason, "ftp://example.com")).toThrow(PlucoSdkError);
    expect(() => client.prepareRevoke(ZERO, 1n)).toThrow(PlucoSdkError);
  });
});

describe("encoders for every new write (coverage gate: functions 100%)", () => {
  it("marketplace prepare* all encode", () => {
    const { client } = fake(createMarketplace);
    const datas = [
      client.prepareCancelOffer(1n),
      client.prepareExpireOffer(1n),
      client.prepareWithdraw(),
      client.prepareWithdraw(TOKEN),
      client.prepareWithdrawTo(COLLECTION),
      client.prepareWithdrawTo(COLLECTION, TOKEN),
      client.preparePause(),
      client.prepareUnpause(),
      client.prepareSetFee(250),
      client.prepareSetPaymentToken(TOKEN, false),
      client.prepareSetRegistry(COLLECTION),
      client.prepareSetTreasury(COLLECTION),
    ];
    for (const data of datas) expect(data).toMatch(/^0x[0-9a-f]+$/);
    expect(client.offerMadeFromReceipt({ logs: [] } as unknown as TransactionReceipt)).toBeUndefined();
  });

  it("registry + attestation prepare* all encode", () => {
    const registry = fake(createRegistry).client;
    expect(registry.prepareRegisterFor(COLLECTION, account.address, "Sovereigns", "pixel", "")).toMatch(/^0x/);
    expect(registry.prepareSetActive(COLLECTION, true)).toMatch(/^0x/);
    expect(registry.prepareForceDelist(COLLECTION)).toMatch(/^0x/);
    expect(registry.prepareSetRegistrar(account.address, false)).toMatch(/^0x/);
    const attestation = fake(createAttestation).client;
    const id = `0x${"ab".repeat(32)}` as Hex;
    expect(attestation.prepareReportClaim(id, id, "ipfs://evidence")).toMatch(/^0x/);
    expect(attestation.prepareRevoke(COLLECTION, 2n)).toMatch(/^0x/);
  });
});
