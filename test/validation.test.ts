import { describe, expect, it } from "vitest";
import { createPublicClient, createWalletClient, decodeFunctionData, http, keccak256, toHex, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base as baseChain, mainnet } from "viem/chains";
import {
  PlucoSdkError,
  signVoucher,
  TransactionRevertedError,
  createStorefront,
  hashVoucher,
  validateVoucher,
  voucherDomain,
  voucherTypedData,
  VOUCHER_TYPEHASH,
  normalizeVoucher,
  storefrontAbi,
} from "../src/index.js";
import type { Voucher } from "../src/types.js";

const PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const account = privateKeyToAccount(PK);
const STOREFRONT = "0x00000000000000000000000000000000000000AA" as Address;

const valid: Voucher = {
  creator: account.address,
  rangeStart: 10n,
  rangeEnd: 20n,
  price: 100000000000000000n,
  expiresAt: 2000000000n,
  nonce: 7n,
  buyer: "0x0000000000000000000000000000000000000000",
};

const publicClient = createPublicClient({ transport: http("http://127.0.0.1:8545") });
const walletClient = createWalletClient({ account, transport: http("http://127.0.0.1:8545") });
const storefront = createStorefront(publicClient, walletClient, STOREFRONT);

describe("voucher validation edge cases", () => {
  it("accepts numeric expiresAt and nonce", () => {
    const hash = hashVoucher({ ...valid, expiresAt: 2000000000, nonce: 7 });
    expect(hash).toBe(hashVoucher(valid));
    expect(voucherTypedData({ ...valid, expiresAt: 2000000000, nonce: 7 }, 8453, STOREFRONT).message.expiresAt).toBe(
      2000000000n,
    );
  });

  it("rejects a zero rangeStart", () => {
    expect(() => validateVoucher({ ...valid, rangeStart: 0n })).toThrow(/rangeStart/);
  });

  it("rejects an inverted range", () => {
    expect(() => validateVoucher({ ...valid, rangeStart: 20n, rangeEnd: 10n })).toThrow(/rangeEnd/);
  });

  it("rejects a zero price", () => {
    expect(() => validateVoucher({ ...valid, price: 0n })).toThrow(/price/);
  });

  it("rejects addresses that are not 20-byte hex", () => {
    expect(() => validateVoucher({ ...valid, creator: "0x1234" })).toThrow(/creator address/);
    expect(() => validateVoucher({ ...valid, buyer: "not-an-address" as never })).toThrow(/buyer address/);
  });

  it("rejects an expiresAt outside uint64", () => {
    expect(() => validateVoucher({ ...valid, expiresAt: 2n ** 64n })).toThrow(/uint64/);
    expect(() => validateVoucher({ ...valid, expiresAt: -1n })).toThrow(/uint64/);
  });

  it("rejects a negative nonce", () => {
    expect(() => validateVoucher({ ...valid, nonce: -1n })).toThrow(/nonce/);
  });

  it("changes the hash for every field", () => {
    const base = hashVoucher(valid);
    const variants: Voucher[] = [
      { ...valid, creator: "0x2222222222222222222222222222222222222222" },
      { ...valid, rangeStart: 11n },
      { ...valid, rangeEnd: 21n },
      { ...valid, price: 100000000000000001n },
      { ...valid, expiresAt: 2000000001n },
      { ...valid, nonce: 8n },
      { ...valid, buyer: "0x2222222222222222222222222222222222222222" },
    ];
    for (const variant of variants) {
      expect(hashVoucher(variant)).not.toBe(base);
    }
  });

  it("derives the typehash from the canonical Voucher type string", () => {
    expect(VOUCHER_TYPEHASH).toBe(
      keccak256(
        toHex(
          "Voucher(address creator,uint256 rangeStart,uint256 rangeEnd,uint256 price,uint64 expiresAt,uint256 nonce,address buyer)",
        ),
      ),
    );
  });

  it("derives a different domain per chain and verifying contract", () => {
    expect(voucherDomain(8453, STOREFRONT).chainId).toBe(8453);
    expect(voucherDomain(84532, STOREFRONT).chainId).toBe(84532);
    const a = voucherDomain(8453, STOREFRONT);
    const b = voucherDomain(8453, "0x00000000000000000000000000000000000000bb");
    expect(a.verifyingContract).not.toBe(b.verifyingContract);
    expect(a.name).toBe("PLUCOStorefront");
    expect(a.version).toBe("1");
  });
});

describe("storefront client input validation", () => {
  it("rejects an invalid storefront address", () => {
    expect(() => createStorefront(publicClient, walletClient, "0x1234" as Address)).toThrow(
      /Invalid storefront address/,
    );
  });

  it("rejects malformed voucher hashes", async () => {
    await expect(storefront.getVoucherRange("0x1234")).rejects.toThrow(/voucherHash/);
    await expect(storefront.isVoucherUsed("0x" as never)).rejects.toThrow(/voucherHash/);
    await expect(storefront.isVoucherInvalidated("0xzz")).rejects.toThrow(/voucherHash/);
  });

  it("rejects malformed signatures and hashes in prepare helpers", () => {
    const signature = ("0x" + "11".repeat(64) + "1b") as `0x${string}`;
    expect(() => storefront.prepareReserve(valid, signature)).not.toThrow();
    expect(() => storefront.prepareReserve(valid, "not-hex" as never)).toThrow(/signature/);
    expect(() => storefront.prepareReserve({ ...valid, price: 0n }, signature)).toThrow(/price/);
    expect(() => storefront.prepareInvalidateVouchers(["0x1234" as never])).toThrow(/voucherHashes\[0\]/);
    expect(() => storefront.prepareMintOnPurchase({ rangeId: 1n, tokenId: 1n, tokenURI: "", value: 1n })).toThrow(
      /tokenURI/,
    );
  });

  it("rejects a malformed credits account before any RPC", async () => {
    await expect(storefront.getCredits("0xbad" as Address)).rejects.toThrow(/account address/);
  });
});

describe("unified-core validation fixes", () => {
  it("rejects a zero creator, zero expiry and non-integer numerics by field name", () => {
    expect(() => validateVoucher({ ...valid, creator: "0x0000000000000000000000000000000000000000" })).toThrow(/creator/);
    expect(() => validateVoucher({ ...valid, expiresAt: 0n })).toThrow(/uint64/);
    expect(() => validateVoucher({ ...valid, nonce: 1.5 })).toThrow(/nonce/);
    expect(() => validateVoucher({ ...valid, price: "100" as never })).toThrow(/price/);
    expect(() => validateVoucher({ ...valid, rangeStart: Number.MAX_SAFE_INTEGER + 1 as never })).toThrow(/rangeStart/);
  });

  it("normalises numeric fields and checksums addresses", () => {
    const n = normalizeVoucher({ ...valid, expiresAt: 2000000000, nonce: 7 });
    expect(n.expiresAt).toBe(2000000000n);
    expect(n.nonce).toBe(7n);
    expect(n.creator).toBe(account.address);
  });

  it("validates the EIP-712 domain inputs", () => {
    expect(() => voucherDomain(0, STOREFRONT)).toThrow(/chainId/);
    expect(() => voucherDomain(8453.5, STOREFRONT)).toThrow(/chainId/);
    expect(() => voucherDomain(8453, "0x1234" as Address)).toThrow(/verifyingContract/);
  });

  it("rejects bad signatures, empty invalidation and negative ids before any RPC", async () => {
    expect(() => storefront.prepareReserve(valid, "0x1234" as never)).toThrow(/signature/);
    expect(() => storefront.prepareReserve(valid, ("0x" + "11".repeat(64)) as never)).not.toThrow();
    expect(() => storefront.prepareInvalidateVouchers([])).toThrow(/non-empty/);
    expect(() => storefront.prepareMintOnPurchase({ rangeId: -1n, tokenId: 1n, tokenURI: "ipfs://x", value: 1n })).toThrow(/rangeId/);
    expect(() => storefront.prepareMintOnPurchase({ rangeId: 1n, tokenId: -1n, tokenURI: "ipfs://x", value: 1n })).toThrow(/tokenId/);
    await expect(storefront.getRange(-1n)).rejects.toThrow(/rangeId/);
    await expect(storefront.royaltyInfo(-1n, 1n)).rejects.toThrow(/tokenId/);
    await expect(storefront.withdraw({ confirmations: 0 })).rejects.toThrow(/confirmations/);
    await expect(storefront.withdraw({ simulate: "yes" as never })).rejects.toThrow(/simulate/);
  });
});

describe("adversarial comb regressions", () => {
  it("rejects the zero storefront address (a payable mint there would burn value)", () => {
    expect(() =>
      createStorefront(publicClient, walletClient, "0x0000000000000000000000000000000000000000"),
    ).toThrow(/zero address/);
    expect(() => voucherDomain(8453, "0x0000000000000000000000000000000000000000")).toThrow(/zero address/);
  });

  it("rejects mixed-case addresses with a bad EIP-55 checksum", () => {
    // Checksummed form is 0x52908400098527886E0F7030069857D2E4169EE7.
    const badChecksum = "0x52908400098527886e0F7030069857D2E4169EE7" as Address;
    expect(() => validateVoucher({ ...valid, creator: badChecksum })).toThrow(/creator address/);
    expect(() => createStorefront(publicClient, walletClient, badChecksum)).toThrow(/storefront address/);
    // All-lowercase (no checksum to verify) stays accepted.
    expect(() =>
      validateVoucher({ ...valid, creator: "0x52908400098527886e0f7030069857d2e4169ee7" }),
    ).not.toThrow();
  });

  it("rejects ids/amounts above uint256 and ranges above the uint128 supply cap", async () => {
    const tooBig = 2n ** 256n;
    await expect(storefront.getRange(tooBig)).rejects.toThrow(/uint256/);
    await expect(storefront.royaltyInfo(1n, tooBig)).rejects.toThrow(/uint256/);
    expect(() =>
      storefront.prepareMintOnPurchase({ rangeId: 1n, tokenId: tooBig, tokenURI: "ipfs://x", value: 1n }),
    ).toThrow(/uint256/);
    expect(() => validateVoucher({ ...valid, rangeEnd: 2n ** 128n })).toThrow(/maxSupply cap/);
    expect(() => validateVoucher({ ...valid, rangeStart: 2n ** 128n - 1n, rangeEnd: 2n ** 128n - 1n })).not.toThrow();
  });

  it("keeps tokenIds above 2^53 exact", () => {
    const bigId = 2n ** 60n + 12345n;
    const data = storefront.prepareMintOnPurchase({ rangeId: 1n, tokenId: bigId, tokenURI: "ipfs://x", value: 1n });
    expect(data.data).toContain(bigId.toString(16).padStart(64, "0"));
    expect(() =>
      storefront.prepareMintOnPurchase({ rangeId: 1n, tokenId: Number(bigId), tokenURI: "ipfs://x", value: 1n }),
    ).toThrow(/tokenId/);
  });

  it("rejects signatures ECDSA recovery would revert on, but passes ERC-1271 lengths through", () => {
    const r = "11".repeat(32);
    const lowS = "11".repeat(32);
    expect(() => storefront.prepareReserve(valid, `0x${r}${lowS}1b`)).not.toThrow();
    expect(() => storefront.prepareReserve(valid, `0x${r}${lowS}1c`)).not.toThrow();
    // v = 0x11
    expect(() => storefront.prepareReserve(valid, `0x${r}${lowS}11`)).toThrow(/v must be/);
    // r = 0
    expect(() => storefront.prepareReserve(valid, `0x${"00".repeat(32)}${lowS}1b`)).toThrow(/r out of range/);
    // s = 0
    expect(() => storefront.prepareReserve(valid, `0x${r}${"00".repeat(32)}1b`)).toThrow(/s out of range/);
    // malleable high-s (n - 1)
    const highS = "fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364140";
    expect(() => storefront.prepareReserve(valid, `0x${r}${highS}1b`)).toThrow(/s out of range/);
    // compact EIP-2098 with high-s bits set beyond parity
    expect(() => storefront.prepareReserve(valid, `0x${r}${"ff".repeat(32)}`)).toThrow(/s out of range/);
    expect(() => storefront.prepareReserve(valid, `0x${r}${lowS}`)).not.toThrow();
    // Longer than 65 bytes can only be an ERC-1271 contract-wallet signature
    // (core verifies via SignatureChecker); the signer contract decides.
    expect(() => storefront.prepareReserve(valid, `0x${"ab".repeat(96)}`)).not.toThrow();
    // Shorter than 64 bytes is neither ECDSA nor a plausible ERC-1271 blob.
    expect(() => storefront.prepareReserve(valid, `0x${"ab".repeat(63)}`)).toThrow(/signature/);
  });

  it("rejects a zero or malformed withdrawTo recipient before any RPC", async () => {
    const zero = "0x0000000000000000000000000000000000000000" as Address;
    await expect(storefront.withdrawTo(zero)).rejects.toThrow(/recipient address: must not be the zero address/);
    await expect(storefront.withdrawTo("0xbad" as Address)).rejects.toThrow(/recipient address/);
    await expect(storefront.withdrawTo(account.address, { confirmations: 0 })).rejects.toThrow(/confirmations/);
  });

  it("encodes withdraw / withdrawTo calldata and validates the recipient", () => {
    const withdrawData = storefront.prepareWithdraw();
    expect(decodeFunctionData({ abi: storefrontAbi, data: withdrawData })).toEqual({
      functionName: "withdraw",
      args: undefined,
    });
    const toData = storefront.prepareWithdrawTo(account.address);
    expect(decodeFunctionData({ abi: storefrontAbi, data: toData })).toEqual({
      functionName: "withdrawTo",
      args: [account.address],
    });
    // Lowercase recipient is checksummed in the encoded calldata.
    expect(storefront.prepareWithdrawTo(account.address.toLowerCase() as Address)).toBe(toData);
    expect(() => storefront.prepareWithdrawTo("0x0000000000000000000000000000000000000000")).toThrow(
      /recipient address: must not be the zero address/,
    );
    expect(() => storefront.prepareWithdrawTo("0xbad" as Address)).toThrow(/recipient address/);
  });

  it("rejects mint args that can only revert and URIs with whitespace", () => {
    const mintArgs = { rangeId: 1n, tokenId: 1n, tokenURI: "ipfs://x", value: 1n };
    expect(() => storefront.prepareMintOnPurchase({ ...mintArgs, rangeId: 0n })).toThrow(/rangeId/);
    expect(() => storefront.prepareMintOnPurchase({ ...mintArgs, tokenId: 0n })).toThrow(/tokenId/);
    expect(() => storefront.prepareMintOnPurchase({ ...mintArgs, value: 0n })).toThrow(/value/);
    expect(() => storefront.prepareMintOnPurchase({ ...mintArgs, tokenURI: "ipfs://a b" })).toThrow(/tokenURI/);
    expect(() => storefront.prepareMintOnPurchase({ ...mintArgs, tokenURI: "  " })).toThrow(/tokenURI/);
  });

  it("rejects zero/duplicate invalidation hashes and typo'd write options", async () => {
    const hash = hashVoucher(valid);
    const zero = `0x${"0".repeat(64)}` as `0x${string}`;
    expect(() => storefront.prepareInvalidateVouchers([zero])).toThrow(/zero hash/);
    expect(() => storefront.prepareInvalidateVouchers([hash, hash])).toThrow(/duplicate/);
    await expect(storefront.withdraw({ waitForReciept: true } as never)).rejects.toThrow(/unknown option/);
  });

  it("throws PlucoSdkError (an Error subclass) for validation failures", () => {
    try {
      validateVoucher({ ...valid, price: 0n });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(PlucoSdkError);
      expect(error).toBeInstanceOf(Error);
      expect((error as PlucoSdkError).code).toBe("VALIDATION");
    }
  });

  it("rejects public/wallet chain mismatch at construction", () => {
    const basePublic = createPublicClient({ chain: baseChain, transport: http("http://127.0.0.1:8545") });
    const otherWallet = createWalletClient({ account, chain: mainnet, transport: http("http://127.0.0.1:8545") });
    expect(() => createStorefront(basePublic, otherWallet, STOREFRONT)).toThrow(/different networks/);
  });
});

describe("reverted receipt handling", () => {
  it("throws TransactionRevertedError with hash and receipt attached", async () => {
    const hash = `0x${"ab".repeat(32)}` as `0x${string}`;
    const receipt = { status: "reverted", transactionHash: hash };
    const fakePublic = {
      readContract: async () => 0n,
      simulateContract: async () => ({}),
      waitForTransactionReceipt: async () => receipt,
      getChainId: async () => 8453,
    };
    const fakeWallet = {
      account,
      chain: undefined,
      writeContract: async () => hash,
      signTypedData: async () => `0x${"11".repeat(65)}`,
    };
    const client = createStorefront(fakePublic as never, fakeWallet as never, STOREFRONT);
    await expect(client.withdraw({ waitForReceipt: true })).rejects.toBeInstanceOf(TransactionRevertedError);
    try {
      await client.withdraw({ waitForReceipt: true });
      expect.unreachable();
    } catch (error) {
      expect((error as TransactionRevertedError).hash).toBe(hash);
      expect((error as TransactionRevertedError).receipt.status).toBe("reverted");
      expect((error as TransactionRevertedError).code).toBe("TRANSACTION_REVERTED");
    }
    // Without waitForReceipt the hash is returned as soon as it is known.
    await expect(client.withdraw()).resolves.toEqual({ hash });
  });
});

describe("client construction and signing guards", () => {
  it("rejects non-viem clients and non-object write options", async () => {
    expect(() => createStorefront(null as never, walletClient, STOREFRONT)).toThrow(/publicClient/);
    expect(() => createStorefront(publicClient, null as never, STOREFRONT)).toThrow(/walletClient/);
    expect(() => createStorefront(publicClient, { account } as never, STOREFRONT)).toThrow(/walletClient/);
    await expect(storefront.withdraw(null as never)).rejects.toThrow(/write options/);
    await expect(storefront.withdraw([] as never)).rejects.toThrow(/write options/);
  });

  it("rejects signing with an invalid or wrong-chain wallet", async () => {
    await expect(signVoucher(null as never, valid, 8453, STOREFRONT)).rejects.toThrow(/walletClient/);
    const wrongChainWallet = createWalletClient({ account, chain: mainnet, transport: http("http://127.0.0.1:8545") });
    await expect(signVoucher(wrongChainWallet, valid, 8453, STOREFRONT)).rejects.toThrow(/would not verify/);
  });

  it("falls back to the public client's chain id when signing", async () => {
    let seenDomain: { chainId: number } | undefined;
    const fakePublic = {
      readContract: async () => 0n,
      simulateContract: async () => ({}),
      waitForTransactionReceipt: async () => ({ status: "success" }),
      getChainId: async () => 8453,
    };
    const fakeWallet = {
      account,
      chain: undefined,
      writeContract: async () => `0x${"ab".repeat(32)}`,
      signTypedData: async (typed: { domain: { chainId: number } }) => {
        seenDomain = typed.domain;
        return `0x${"11".repeat(65)}`;
      },
    };
    const client = createStorefront(fakePublic as never, fakeWallet as never, STOREFRONT);
    await client.signVoucher(valid);
    expect(seenDomain?.chainId).toBe(8453);
  });
});
