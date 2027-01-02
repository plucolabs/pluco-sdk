import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import solc from "solc";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  getAddress,
  http,
  parseEther,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { INTERFACE_IDS, collectionAbi, createMarketplace, createRegistry, createStorefront, hashVoucher, marketplaceAbi, quoteFee, registryAbi, splitPrice, voucherDomain } from "../src/index.js";

const testDir = dirname(fileURLToPath(import.meta.url));
const RPC_URL = process.env.ANVIL_RPC_URL ?? "http://127.0.0.1:8545";
const ANVIL_PK = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
// Anvil's well-known local test accounts 1 and 2 (never real funds).
const SIGNER_PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const TREASURY_PK = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a";

const anvil = defineChain({
  id: 31337,
  name: "anvil",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
});

function compileFixture(): { abi: any; bytecode: Hex } {
  const source = readFileSync(resolve(testDir, "fixtures/MockStorefront.sol"), "utf8");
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

const CORE_ARTIFACT = resolve(
  testDir,
  process.env.PLUCO_CORE_ARTIFACT ?? "../../pluco-core/out/PlucoStorefront.sol/PlucoStorefront.json",
);

/**
 * Deploy the real unified PlucoStorefront when a sibling pluco-core build
 * exists; otherwise fall back to the renamed mock fixture (standalone CI).
 * Constructor: (name, symbol, owner, voucherSigner, treasury, feeBps,
 * royaltyBps, maxSupply, maxRangeSize). Owner/creator, voucher signer and
 * treasury are distinct accounts so the 2.5% fee split is observable;
 * the mock fixture takes the identical constructor.
 */
function deployment(owner: Address, signer: Address, treasury: Address): { abi: any; bytecode: Hex; args: unknown[]; real: boolean } {
  const args = ["Pluco Storefront", "PLUCO", owner, signer, treasury, 250, 750, 10n, 5n];
  if (existsSync(CORE_ARTIFACT)) {
    const artifact = JSON.parse(readFileSync(CORE_ARTIFACT, "utf8"));
    return { abi: artifact.abi, bytecode: artifact.bytecode.object as Hex, args, real: true };
  }
  const { abi, bytecode } = compileFixture();
  return { abi, bytecode, args, real: false };
}

describe("PLUCO Storefront SDK against local anvil", () => {
  const account = privateKeyToAccount(ANVIL_PK);
  const signerAccount = privateKeyToAccount(SIGNER_PK);
  const treasuryAccount = privateKeyToAccount(TREASURY_PK);
  const publicClient = createPublicClient({ chain: anvil, transport: http(RPC_URL) });
  const walletClient = createWalletClient({ chain: anvil, account, transport: http(RPC_URL) });
  const signerWallet = createWalletClient({ chain: anvil, account: signerAccount, transport: http(RPC_URL) });
  const treasuryWallet = createWalletClient({ chain: anvil, account: treasuryAccount, transport: http(RPC_URL) });
  let storefrontAddress: Address;
  let storefront: ReturnType<typeof createStorefront>;
  let signerStorefront: ReturnType<typeof createStorefront>;
  let treasuryStorefront: ReturnType<typeof createStorefront>;
  let chainId: number;

  beforeAll(async () => {
    chainId = await publicClient.getChainId();
    if (chainId !== 31337) {
      throw new Error(`Expected local anvil chain id 31337, got ${chainId}. Start anvil on ${RPC_URL}.`);
    }
    const { abi, bytecode, args } = deployment(account.address, signerAccount.address, treasuryAccount.address);
    const deployHash = await walletClient.deployContract({ abi, bytecode, args } as never);
    const receipt = await publicClient.waitForTransactionReceipt({ hash: deployHash });
    if (!receipt.contractAddress) throw new Error("deploy failed");
    // Receipt contractAddress may be lowercase; the SDK speaks checksummed.
    storefrontAddress = getAddress(receipt.contractAddress);
    storefront = createStorefront(publicClient, walletClient, storefrontAddress);
    signerStorefront = createStorefront(publicClient, signerWallet, storefrontAddress);
    treasuryStorefront = createStorefront(publicClient, treasuryWallet, storefrontAddress);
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
    expect(voucherDomain(31337, storefrontAddress).name).toBe("PLUCOStorefront");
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
    const signature = await signerStorefront.signVoucher(voucher);
    const reserved = await storefront.reserve(voucher, signature, { simulate: true, waitForReceipt: true });
    expect(reserved.hash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(reserved.receipt?.status).toBe("success");
    // The range id is parsed from the receipt's RangeReserved log.
    expect(reserved.rangeId).toBe(1n);
    expect(storefront.rangeIdFromReceipt(reserved.receipt!)).toBe(1n);
    // RangeReserved carries the voucher buyer (zero = open) since core 9a7c378.
    expect(reserved.rangeReserved?.buyer).toBe("0x0000000000000000000000000000000000000000");
    expect(reserved.rangeReserved?.creator).toBe(account.address);
    expect(storefront.rangeReservedFromReceipt(reserved.receipt!)?.rangeStart).toBe(1n);
    // royaltyInfo for an unminted token is (zero, 0), never a fallback receiver.
    expect(await storefront.royaltyInfo(9n, parseEther("1"))).toEqual({
      receiver: "0x0000000000000000000000000000000000000000",
      royaltyAmount: 0n,
    });

    const voucherHash = hashVoucher(voucher);
    expect(await storefront.getVoucherRange(voucherHash)).toBe(1n);
    expect(await storefront.isVoucherUsed(voucherHash)).toBe(true);
    expect(await storefront.isNonceUsed(1n)).toBe(true);

    const range = await storefront.getRange(1n);
    expect(range.creator).toBe(account.address);
    expect(range.start).toBe(1n);
    expect(range.end).toBe(3n);
    expect(range.price).toBe(parseEther("0.1"));

    const minted = await storefront.mintOnPurchase(
      { rangeId: 1n, tokenId: 1n, tokenURI: "ipfs://piece-1", value: parseEther("0.1") },
      { simulate: true, confirmations: 1 },
    );
    expect(minted.receipt?.status).toBe("success");
    expect(await storefront.getTokenCreator(1n)).toBe(account.address);

    const royalty = await storefront.royaltyInfo(1n, parseEther("1"));
    expect(royalty.receiver).toBe(account.address);
    expect(royalty.royaltyAmount).toBe(parseEther("0.075"));

    const secondVoucher = { ...voucher, rangeStart: 4n, rangeEnd: 5n, nonce: 2n };
    const secondHash = hashVoucher(secondVoucher);
    expect(storefront.prepareInvalidateVouchers([secondHash])).toMatch(/^0x/);
    const invalidated = await storefront.invalidateVouchers([secondHash], { waitForReceipt: true });
    expect(invalidated.receipt?.status).toBe("success");
    expect(await storefront.isVoucherInvalidated(secondHash)).toBe(true);

    // Simulate must surface a revert before sending: re-reserving the same
    // voucher would revert VoucherAlreadyUsed on the real contract and
    // "used" on the mock, so either way it throws and sends nothing.
    await expect(storefront.reserve(voucher, signature, { simulate: true })).rejects.toThrow();

    // Config reads match deployment (250 bps = 2.5% fee, 750 bps royalty).
    expect(await storefront.getFeeBps()).toBe(250);
    expect(await storefront.getRoyaltyBps()).toBe(750);
    expect(await storefront.getTreasury()).toBe(treasuryAccount.address);
    expect(await storefront.getVoucherSigner()).toBe(signerAccount.address);
    expect(await storefront.getOwner()).toBe(account.address);
    expect(await storefront.getName()).toBe("Pluco Storefront");
    expect(await storefront.getSymbol()).toBe("PLUCO");
    expect(await storefront.getMaxSupply()).toBe(10n);
    expect(await storefront.getMaxRangeSize()).toBe(5n);
    expect(await storefront.getRangeCount()).toBe(1n);
    expect(await storefront.getTotalSupply()).toBe(1n);
    expect(await storefront.isMinted(1n)).toBe(true);
    expect(await storefront.isMinted(2n)).toBe(false);
    expect(await storefront.getTokenURI(1n)).toBe("ipfs://piece-1");
    expect(await storefront.getTokenRange(1n)).toBe(1n);
    expect(await storefront.ownerOf(1n)).toBe(account.address);
    expect(await storefront.balanceOf(account.address)).toBe(1n);
    expect(await storefront.getApproved(1n)).toBe("0x0000000000000000000000000000000000000000");
    expect(await storefront.isApprovedForAll(account.address, signerAccount.address)).toBe(false);
    expect(await storefront.supportsInterface(INTERFACE_IDS.erc721)).toBe(true);
    expect(await storefront.supportsInterface(INTERFACE_IDS.erc2981)).toBe(true);
    expect(await storefront.supportsInterface("0xffffffff")).toBe(false);
    const domain = await storefront.eip712Domain();
    expect(domain.name).toBe("PLUCOStorefront");
    expect(domain.version).toBe("1");
    expect(domain.chainId).toBe(31337);
    expect(domain.verifyingContract).toBe(storefrontAddress);

    // The mint split exactly 2.5% to treasury, the rest to the creator,
    // matching the SDK's pure quote helpers.
    const split = splitPrice(parseEther("0.1"), await storefront.getFeeBps());
    expect(split.fee).toBe(quoteFee(parseEther("0.1")));
    expect(await storefront.getCredits(treasuryAccount.address)).toBe(parseEther("0.0025"));
    expect(await storefront.getCredits(treasuryAccount.address)).toBe(split.fee);
    expect(await storefront.getCredits(account.address)).toBe(parseEther("0.0975"));
    expect(await storefront.getCredits(account.address)).toBe(split.proceeds);

    const withdrawn = await storefront.withdraw({ simulate: true, waitForReceipt: true });
    expect(withdrawn.receipt?.status).toBe("success");
    expect(await storefront.getCredits(account.address)).toBe(0n);

    // withdrawTo: the treasury sends its fee credits to the signer instead
    // of itself; the signer pays no gas for this, so it gains exactly the fee.
    const signerBefore = await publicClient.getBalance({ address: signerAccount.address });
    const withdrawnTo = await treasuryStorefront.withdrawTo(signerAccount.address, {
      simulate: true,
      waitForReceipt: true,
    });
    expect(withdrawnTo.receipt?.status).toBe("success");
    expect(await storefront.getCredits(treasuryAccount.address)).toBe(0n);
    expect(await publicClient.getBalance({ address: signerAccount.address })).toBe(
      signerBefore + parseEther("0.0025"),
    );

    // A second withdraw reverts; it must never resolve like a success
    // (viem's gas estimation usually surfaces it before sending; the
    // reverted-receipt path itself is unit-tested with fake clients).
    await expect(storefront.withdraw({ waitForReceipt: true })).rejects.toThrow();

    // A voucher signed by the wrong account is refused (simulate surfaces it
    // before any transaction is sent).
    const wrongVoucher = { ...voucher, rangeStart: 6n, rangeEnd: 7n, nonce: 3n };
    const wrongSignature = await storefront.signVoucher(wrongVoucher);
    await expect(storefront.reserve(wrongVoucher, wrongSignature, { simulate: true })).rejects.toThrow();

    // Owner-only admin setters, encoded and sent through the SDK.
    expect(storefront.prepareSetFeeBps(300)).toMatch(/^0x/);
    await storefront.setFeeBps(300, { simulate: true, waitForReceipt: true });
    expect(await storefront.getFeeBps()).toBe(300);
    await storefront.setRoyaltyBps(800n, { waitForReceipt: true });
    expect(await storefront.getRoyaltyBps()).toBe(800);
    await storefront.setTreasury(signerAccount.address, { waitForReceipt: true });
    expect(await storefront.getTreasury()).toBe(signerAccount.address);
    await storefront.setVoucherSigner(treasuryAccount.address, { waitForReceipt: true });
    expect(await storefront.getVoucherSigner()).toBe(treasuryAccount.address);
    // Collection-level contractURI (core 81006f9): unset, set, clear.
    expect(await storefront.getContractURI()).toBe("");
    const uriResult = await storefront.setContractURI("ipfs://collection", { simulate: true, waitForReceipt: true });
    expect(await storefront.getContractURI()).toBe("ipfs://collection");
    expect(uriResult.receipt && storefront.contractURIUpdatedFromReceipt(uriResult.receipt)).toEqual({
      uri: "ipfs://collection",
    });
    await expect(signerStorefront.setContractURI("ipfs://nope", { simulate: true })).rejects.toThrow();
    await storefront.setContractURI("", { waitForReceipt: true });
    expect(await storefront.getContractURI()).toBe("");
    // A non-owner cannot move the fee (simulate surfaces the revert).
    await expect(signerStorefront.setFeeBps(1, { simulate: true })).rejects.toThrow();
  });
});

const CORE_OUT = resolve(CORE_ARTIFACT, "..", "..");
function coreArtifact(name: string): { abi: any; bytecode: Hex } | undefined {
  const path = resolve(CORE_OUT, `${name}.sol`, `${name}.json`);
  if (!existsSync(path)) return undefined;
  const artifact = JSON.parse(readFileSync(path, "utf8"));
  return { abi: artifact.abi, bytecode: artifact.bytecode.object as Hex };
}
const hasCore = ["PlucoRegistry", "PlucoCollection", "PlucoMarketplace"].every((n) => coreArtifact(n));

describe.skipIf(!hasCore)("PLUCO Marketplace guarded buy against local anvil (real pluco-core)", () => {
  const seller = privateKeyToAccount(ANVIL_PK);
  const buyer = privateKeyToAccount(SIGNER_PK);
  const treasury = privateKeyToAccount(TREASURY_PK);
  const publicClient = createPublicClient({ chain: anvil, transport: http(RPC_URL) });
  const sellerWallet = createWalletClient({ chain: anvil, account: seller, transport: http(RPC_URL) });
  const buyerWallet = createWalletClient({ chain: anvil, account: buyer, transport: http(RPC_URL) });

  async function deploy(name: string, args: unknown[]): Promise<Address> {
    const artifact = coreArtifact(name)!;
    const hash = await sellerWallet.deployContract({ abi: artifact.abi, bytecode: artifact.bytecode, args } as never);
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (!receipt.contractAddress) throw new Error(`${name} deploy failed`);
    return getAddress(receipt.contractAddress);
  }

  it("guarded buy settles at/below maxPrice, reverts above it, Delisted on buy and acceptOffer", async () => {
    const registryAddress = await deploy("PlucoRegistry", [seller.address]);
    const collectionAddress = await deploy("PlucoCollection", [
      "Anvil Collection", "ANV", 10n, 0n, 0n, seller.address, seller.address, 500, treasury.address, 250,
    ]);
    const marketplaceAddress = await deploy("PlucoMarketplace", [
      seller.address, registryAddress, treasury.address, 250,
    ]);
    const registry = createRegistry(publicClient, sellerWallet, registryAddress);
    await registry.register(collectionAddress, "Anvil Collection", "test", "ipfs://meta", { waitForReceipt: true });
    expect(await registry.isActive(collectionAddress)).toBe(true);
    // Permissionless syncArtist keeps the live owner as artist.
    await createRegistry(publicClient, buyerWallet, registryAddress).syncArtist(collectionAddress, {
      waitForReceipt: true,
    });
    expect(await registry.artistOf(collectionAddress)).toBe(seller.address);

    const collection = coreArtifact("PlucoCollection")!;
    for (const uri of ["ipfs://one", "ipfs://two"]) {
      const hash = await sellerWallet.writeContract({
        address: collectionAddress, abi: collection.abi, functionName: "ownerMint",
        args: [seller.address, uri],
      } as never);
      await publicClient.waitForTransactionReceipt({ hash });
    }
    const approveHash = await sellerWallet.writeContract({
      address: collectionAddress, abi: collection.abi, functionName: "setApprovalForAll",
      args: [marketplaceAddress, true],
    } as never);
    await publicClient.waitForTransactionReceipt({ hash: approveHash });

    const sellerMarket = createMarketplace(publicClient, sellerWallet, marketplaceAddress);
    const buyerMarket = createMarketplace(publicClient, buyerWallet, marketplaceAddress);
    await sellerMarket.list(
      { collection: collectionAddress, tokenId: 1n, price: parseEther("0.1") },
      { simulate: true, waitForReceipt: true },
    );
    const listing = await buyerMarket.getListing(1n);
    expect(listing.active).toBe(true);
    expect(listing.price).toBe(parseEther("0.1"));
    expect(await buyerMarket.getActiveListingId(collectionAddress, 1n)).toBe(1n);

    // Guard: a maxPrice below the live price reverts PriceAboveMax in simulate.
    await expect(
      buyerMarket.buy(
        { listingId: 1n, maxPrice: parseEther("0.09"), expectedPaymentToken: "0x0000000000000000000000000000000000000000", value: parseEther("0.09") },
        { simulate: true },
      ),
    ).rejects.toThrow();
    // Guard: wrong expected payment token reverts PaymentTokenMismatch.
    await expect(
      buyerMarket.buy(
        { listingId: 1n, maxPrice: parseEther("0.1"), expectedPaymentToken: treasury.address },
        { simulate: true },
      ),
    ).rejects.toThrow();

    const bought = await buyerMarket.buy(
      { listingId: 1n, maxPrice: parseEther("0.1"), expectedPaymentToken: "0x0000000000000000000000000000000000000000", value: parseEther("0.1") },
      { simulate: true, waitForReceipt: true },
    );
    expect(bought.sold?.buyer).toBe(buyer.address);
    expect(bought.sold?.price).toBe(parseEther("0.1"));
    // Delisted fires on buy-close, not only on cancel.
    expect(bought.delisted).toEqual([{ listingId: 1n }]);
    expect((await buyerMarket.getListing(1n)).active).toBe(false);
    const owner = await publicClient.readContract({
      address: collectionAddress, abi: collectionAbi, functionName: "ownerOf", args: [1n],
    });
    expect(owner).toBe(buyer.address);

    // acceptOffer also closes the token's active listing with Delisted.
    await sellerMarket.list(
      { collection: collectionAddress, tokenId: 2n, price: parseEther("0.2") },
      { waitForReceipt: true },
    );
    const expiresAt = BigInt(Math.floor(Date.now() / 1000) + 86400);
    const offerHash = await buyerWallet.writeContract({
      address: marketplaceAddress, abi: marketplaceAbi, functionName: "makeOffer",
      args: [collectionAddress, 2n, expiresAt], value: parseEther("0.15"),
    } as never);
    await publicClient.waitForTransactionReceipt({ hash: offerHash });
    const accepted = await sellerMarket.acceptOffer(1n, { simulate: true, waitForReceipt: true });
    expect(accepted.offerAccepted?.amount).toBe(parseEther("0.15"));
    expect(accepted.delisted).toEqual([{ listingId: 2n }]);
    expect(registryAbi.length).toBeGreaterThan(0);
  });
});
