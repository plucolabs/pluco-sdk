import { describe, expect, it } from "vitest";
import { parseEther } from "viem";
import {
  BPS_DENOMINATOR,
  DEFAULT_FEE_BPS,
  MAX_FEE_BPS,
  MAX_ROYALTY_BPS,
  quoteFee,
  quoteRoyalty,
  splitPrice,
} from "../src/index.js";

describe("fee math (2.5% deployment default)", () => {
  it("quotes the 250 bps default exactly", () => {
    expect(DEFAULT_FEE_BPS).toBe(250);
    expect(BPS_DENOMINATOR).toBe(10_000n);
    expect(quoteFee(parseEther("0.1"))).toBe(parseEther("0.0025"));
    expect(quoteFee(parseEther("1"))).toBe(parseEther("0.025"));
    expect(splitPrice(parseEther("0.1"))).toEqual({
      fee: parseEther("0.0025"),
      proceeds: parseEther("0.0975"),
    });
  });

  it("truncates like Math.mulDiv, never rounds up", () => {
    expect(quoteFee(1n)).toBe(0n);
    expect(quoteFee(399n)).toBe(9n); // 399 * 250 / 10000 = 9.975 -> 9
    expect(quoteFee(400n)).toBe(10n);
    expect(splitPrice(399n)).toEqual({ fee: 9n, proceeds: 390n });
  });

  it("stays exact above 2^53 and at uint256 max", () => {
    const price = 2n ** 200n + 12345n;
    expect(quoteFee(price, 250)).toBe((price * 250n) / 10_000n);
    const max = 2n ** 256n - 1n;
    expect(quoteFee(max, MAX_FEE_BPS)).toBe((max * 1_000n) / 10_000n);
    expect(splitPrice(max, MAX_FEE_BPS).fee + splitPrice(max, MAX_FEE_BPS).proceeds).toBe(max);
  });

  it("honours an on-chain feeBps other than the default, including zero", () => {
    expect(quoteFee(parseEther("1"), 0)).toBe(0n);
    expect(quoteFee(parseEther("1"), 500)).toBe(parseEther("0.05"));
    expect(quoteFee(parseEther("1"), MAX_FEE_BPS)).toBe(parseEther("0.1"));
  });

  it("quotes royalties with the 2000 bps contract cap", () => {
    expect(MAX_ROYALTY_BPS).toBe(2_000);
    expect(quoteRoyalty(parseEther("1"), 750)).toBe(parseEther("0.075"));
    expect(quoteRoyalty(parseEther("1"), 2_000)).toBe(parseEther("0.2"));
    expect(() => quoteRoyalty(parseEther("1"), 2_001)).toThrow(/royaltyBps/);
  });

  it("rejects invalid prices and bps", () => {
    expect(() => quoteFee(-1n)).toThrow(/price/);
    expect(() => quoteFee(2n ** 256n)).toThrow(/uint256/);
    expect(() => quoteFee(1.5 as never)).toThrow(/price/);
    expect(() => quoteFee("100" as never)).toThrow(/price/);
    expect(() => quoteFee(100n, -1)).toThrow(/feeBps/);
    expect(() => quoteFee(100n, 1_001)).toThrow(/feeBps/);
    expect(() => quoteFee(100n, 2.5)).toThrow(/feeBps/);
    expect(() => splitPrice(100n, Number.NaN)).toThrow(/feeBps/);
    expect(quoteFee(400 as never)).toBe(10n); // safe-integer number price
  });
});
