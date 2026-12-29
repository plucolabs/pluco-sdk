import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import solc from "solc";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  parseEther,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createStorefront, hashVoucher, voucherDomain } from "../src/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const RPC_URL = process.env.ANVIL_RPC_URL ?? "http://127.0.0.1:8545";
const ANVIL_PK = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

const anvil = defineChain({
  id: 31337,
  name: "anvil",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
});

function compileFixture(): { abi: any; bytecode: Hex } {
  const source = readFileSync(resolve(__dirname, "fixtures/MockStorefront.sol"), "utf8");
  const input = {
    language: "Solidity",
    sources: { "MockStorefront.sol": { content: source } },
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: "cancun",
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
    },
  };
  const output = JSON.parse(solc.compile(JSON.stringify(input)));
  if (output.errors?.some((e: any) => e.severity === "error")) {
    throw new Error(JSON.stringify(output.errors));
  }
  const compiled = output.contracts["MockStorefront.sol"].MockStorefront;
  return { abi: compiled.abi, bytecode: `0x${compiled.evm.bytecode.object}` as Hex };
}

describe("PLUCO Storefront SDK against local anvil", () => {
  const account = privateKeyToAccount(ANVIL_PK);
  const publicClient = createPublicClient({ chain: anvil, transport: http(RPC_URL) });
  const walletClient = createWalletClient({ chain: anvil, account, transport: http(RPC_URL) });
  let storefrontAddress: Address;
  let storefront: ReturnType<typeof createStorefront>;
  let chainId: number;

  beforeAll(async () => {
    chainId = await publicClient.getChainId();
    if (chainId !== 31337) {
      throw new Error(`Expected local anvil chain id 31337, got ${chainId}. Start anvil on ${RPC_URL}.`);
    }
    const { abi, bytecode } = compileFixture();
    const deployHash = await walletClient.deployContract({ abi, bytecode });
    const receipt = await publicClient.waitForTransactionReceipt({ hash: deployHash });
    if (!receipt.contractAddress) throw new Error("deploy failed");
    storefrontAddress = receipt.contractAddress;
    storefront = createStorefront(publicClient, walletClient, storefrontAddress);
  });

  it("computes the same voucher hash as the contract", async () => {
    const voucher = {
      creator: account.address,
      rangeStart: 1n,
      rangeEnd: 3n,
      price: parseEther("0.1"),
      expiresAt: BigInt(Math.floor(Date.now() / 1000) + 86400),
      nonce: 1n,
      buyer: "0x0000000000000000000000000000000000000000" as Address,
    };
    const local = hashVoucher(voucher);
    const onchain = await storefront.hashVoucher(voucher);
    expect(local).toBe(onchain);
    expect(voucherDomain(31337, storefrontAddress).name).toBe("PLUCOStorefrontV2");
    expect(await storefront.domainSeparator()).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("reserves a signed voucher range, mints on purchase, reports royaltyInfo and invalidates vouchers", async () => {
    const voucher = {
      creator: account.address,
      rangeStart: 1n,
      rangeEnd: 3n,
      price: parseEther("0.1"),
      expiresAt: BigInt(Math.floor(Date.now() / 1000) + 86400),
      nonce: 1n,
      buyer: "0x0000000000000000000000000000000000000000" as Address,
    };
    const signature = await storefront.signVoucher(voucher);
    const reserveHash = await walletClient.sendTransaction({
      account,
      chain: anvil,
      to: storefrontAddress,
      data: storefront.prepareReserve(voucher, signature),
    });
    await publicClient.waitForTransactionReceipt({ hash: reserveHash });

    const voucherHash = hashVoucher(voucher);
    expect(await storefront.getVoucherRange(voucherHash)).toBe(1n);
    expect(await storefront.isVoucherUsed(voucherHash)).toBe(true);
    expect(await storefront.isNonceUsed(1n)).toBe(true);

    const range = await storefront.getRange(1n);
    expect(range.creator.toLowerCase()).toBe(account.address.toLowerCase());
    expect(range.start).toBe(1n);
    expect(range.end).toBe(3n);
    expect(range.price).toBe(parseEther("0.1"));

    const mintHash = await walletClient.sendTransaction({
      account,
      chain: anvil,
      to: storefrontAddress,
      ...storefront.prepareMintOnPurchase({
        rangeId: 1n,
        tokenId: 1n,
        tokenURI: "ipfs://piece-1",
        value: parseEther("0.1"),
      }),
    });
    await publicClient.waitForTransactionReceipt({ hash: mintHash });
    expect(await storefront.getTokenCreator(1n)).toBe(account.address);

    const royalty = await storefront.royaltyInfo(1n, parseEther("1"));
    expect(royalty.receiver.toLowerCase()).toBe(account.address.toLowerCase());
    expect(royalty.royaltyAmount).toBe(parseEther("0.075"));

    const secondVoucher = { ...voucher, rangeStart: 4n, rangeEnd: 5n, nonce: 2n };
    const secondHash = hashVoucher(secondVoucher);
    const invalidationData = storefront.prepareInvalidateVouchers([secondHash]);
    const invalidateHash = await walletClient.sendTransaction({
      account,
      chain: anvil,
      to: storefrontAddress,
      data: invalidationData,
    });
    await publicClient.waitForTransactionReceipt({ hash: invalidateHash });
    expect(await storefront.isVoucherInvalidated(secondHash)).toBe(true);
  });
});
