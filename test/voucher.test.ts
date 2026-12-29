import { describe, expect, it } from "vitest";
import { createWalletClient, http, verifyTypedData, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  STOREFRONT_NAME,
  STOREFRONT_VERSION,
  hashVoucher,
  signVoucher,
  voucherDomain,
  voucherTypedData,
} from "../src/index.js";

const PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const account = privateKeyToAccount(PK);
const STOREFRONT = "0x00000000000000000000000000000000000000AA" as Address;

const voucher = {
  creator: account.address,
  rangeStart: 10n,
  rangeEnd: 20n,
  price: 100000000000000000n,
  expiresAt: 2000000000n,
  nonce: 7n,
  buyer: "0x0000000000000000000000000000000000000000" as Address,
};

describe("voucher helpers", () => {
  it("builds the canonical EIP-712 domain and typed data", () => {
    expect(voucherDomain(8453, STOREFRONT)).toEqual({
      name: STOREFRONT_NAME,
      version: STOREFRONT_VERSION,
      chainId: 8453,
      verifyingContract: STOREFRONT,
    });
    const typed = voucherTypedData(voucher, 8453, STOREFRONT);
    expect(typed.primaryType).toBe("Voucher");
    expect(typed.message.rangeStart).toBe(10n);
    expect(typed.message.rangeEnd).toBe(20n);
    expect(typed.message.nonce).toBe(7n);
    expect(typed.message.buyer).toBe(voucher.buyer);
  });

  it("hashes deterministically and changes when a field changes", () => {
    const hash = hashVoucher(voucher);
    expect(hash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(hashVoucher({ ...voucher })).toBe(hash);
    expect(hashVoucher({ ...voucher, nonce: 8n })).not.toBe(hash);
    expect(hashVoucher({ ...voucher, price: voucher.price + 1n })).not.toBe(hash);
  });

  it("signs typed data that recovers to the signer", async () => {
    const walletClient = createWalletClient({ account, transport: http("http://127.0.0.1:8545") });
    const signature = await signVoucher(walletClient, voucher, 8453, STOREFRONT);
    const typed = voucherTypedData(voucher, 8453, STOREFRONT);
    expect(
      await verifyTypedData({
        address: account.address,
        domain: typed.domain,
        types: typed.types,
        primaryType: typed.primaryType,
        message: typed.message,
        signature,
      }),
    ).toBe(true);
  });
});
