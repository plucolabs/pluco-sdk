import { describe, expect, it } from "vitest";
import { createPublicClient, createWalletClient, http, keccak256, toHex, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  createStorefront,
  hashVoucher,
  validateVoucher,
  voucherDomain,
  voucherTypedData,
  VOUCHER_TYPEHASH,
  normalizeVoucher,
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
    expect(() => validateVoucher({ ...valid, buyer: "not-an-address" })).toThrow(/buyer address/);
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
      { ...valid, price: valid.price + 1n },
      { ...valid, expiresAt: valid.expiresAt + 1n },
      { ...valid, nonce: valid.nonce + 1n },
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
    const b = voucherDomain(8453, "0x00000000000000000000000000000000000000BB");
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
    const signature = ("0x" + "11".repeat(65)) as const;
    expect(() => storefront.prepareReserve(valid, signature)).not.toThrow();
    expect(() => storefront.prepareReserve(valid, "not-hex")).toThrow(/signature/);
    expect(() => storefront.prepareReserve({ ...valid, price: 0n }, signature)).toThrow(/price/);
    expect(() => storefront.prepareInvalidateVouchers(["0x1234"])).toThrow(/voucherHashes\[0\]/);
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
    expect(() => storefront.prepareReserve(valid, "0x1234")).toThrow(/signature/);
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
