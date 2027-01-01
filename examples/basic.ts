/**
 * End-to-end storefront flow: sign a voucher, reserve its range, mint on
 * purchase, then read the split back.
 *
 * In your app, import from "@plucolabs/pluco-sdk" instead of "../src/index.js"
 * (the relative import keeps this example typechecked against the source in
 * this repo, with no build step first). Set RPC_URL, PRIVATE_KEY (the
 * voucher signer + buyer for this demo) and STOREFRONT_ADDRESS, then run it
 * with your TypeScript runner. Nothing here runs on import.
 */
import { createPublicClient, createWalletClient, http, isAddress, parseEther, zeroAddress, type Address, type Hex } from "viem";
import { base } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { createStorefront, hashVoucher, splitPrice } from "../src/index.js";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} before running this example`);
  return value;
}

export async function main(): Promise<void> {
  const account = privateKeyToAccount(requireEnv("PRIVATE_KEY") as Hex);
  const storefrontAddress = requireEnv("STOREFRONT_ADDRESS");
  if (!isAddress(storefrontAddress)) throw new Error("STOREFRONT_ADDRESS is not an address");

  const transport = http(requireEnv("RPC_URL"));
  const publicClient = createPublicClient({ chain: base, transport });
  const walletClient = createWalletClient({ account, chain: base, transport });
  const storefront = createStorefront(publicClient, walletClient, storefrontAddress as Address);

  // Voucher fields; buyer: zero address leaves the range open to any buyer.
  const voucher = {
    creator: account.address,
    rangeStart: 1n,
    rangeEnd: 3n,
    price: parseEther("0.1"),
    expiresAt: BigInt(Math.floor(Date.now() / 1000) + 86_400),
    nonce: 1n,
    buyer: zeroAddress,
  };

  console.log("voucher hash", hashVoucher(voucher));
  const signature = await storefront.signVoucher(voucher);

  // With waitForReceipt, reserve also returns the reserved range id parsed
  // from the RangeReserved log.
  const reserved = await storefront.reserve(voucher, signature, { simulate: true, waitForReceipt: true });
  if (reserved.rangeId === undefined) throw new Error("reserve receipt carried no RangeReserved log");
  console.log("reserved range", reserved.rangeId, "in", reserved.hash);

  const range = await storefront.getRange(reserved.rangeId);
  const minted = await storefront.mintOnPurchase(
    { rangeId: reserved.rangeId, tokenId: range.start, tokenURI: "ipfs://piece-1", value: range.price },
    { simulate: true, waitForReceipt: true },
  );
  console.log("minted token", range.start, "in", minted.hash);
  console.log("owner", await storefront.ownerOf(range.start));

  // The mint split the price between treasury fee and creator proceeds;
  // both sit as withdrawable credits until withdraw()/withdrawTo().
  const split = splitPrice(range.price, await storefront.getFeeBps());
  console.log("fee", split.fee, "proceeds", split.proceeds);
  console.log("creator credits", await storefront.getCredits(range.creator));
}
