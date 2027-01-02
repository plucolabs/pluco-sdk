# pluco-sdk

[![CI](https://img.shields.io/badge/CI-GitHub%20Actions-2088FF?logo=github)](https://github.com/plucolabs/pluco-sdk/actions)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript)](tsconfig.json)
[![viem](https://img.shields.io/badge/viem-typed%20reads%20%26%20writes-F5A623)](https://viem.sh)

TypeScript client for pluco-core `81006f9`: typed viem reads and writes for the Storefront (voucher range reservations, mint-on-purchase, voucher invalidation, credits, owner admin setters, EIP-2981 `royaltyInfo`; EIP-712 domain `PLUCOStorefront` version `1`), the Marketplace (guarded buy — see below), Factory, Registry and Creator Attestation, plus EIP-712 voucher hashing and signing that match the contract. All six contract ABIs are exported.

Scope: per-creator collections are not wrapped in a client (use `collectionAbi` with viem plus the exported `validate*` cap helpers). Generic inherited surfaces — ERC-721 transfers/approvals (`transferFrom`, `approve`, …) and Ownable ownership transfer — are plain viem calls against the exported ABIs. `renounceOwnership()` always reverts `RenounceDisabled` on every core contract and is deliberately not wrapped.

## Install

```bash
npm install @plucolabs/pluco-sdk viem
```

Until it is published on npm, install it straight from this repo — `prepare` builds `dist/` during install:

```bash
npm install github:plucolabs/pluco-sdk#main viem
```

Or pack it (`npm pack` runs `prepare` first) and depend on the tarball.

Node 22.18 or newer. `viem` is a peer dependency (`^2.21.0`), so the SDK shares your app's viem instance.

## Usage

```ts
import { createPublicClient, createWalletClient, http, parseEther } from "viem";
import { base } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { createStorefront, hashVoucher } from "@plucolabs/pluco-sdk";

const account = privateKeyToAccount(process.env.PRIVATE_KEY as `0x${string}`);
const publicClient = createPublicClient({ chain: base, transport: http(process.env.RPC_URL) });
const walletClient = createWalletClient({ account, chain: base, transport: http(process.env.RPC_URL) });

const storefront = createStorefront(publicClient, walletClient, "0x1111111111111111111111111111111111111111"); // your deployed PlucoStorefront

// Voucher fields; buyer: zero address leaves the range open to any buyer.
const voucher = {
  creator: account.address,
  rangeStart: 1n,
  rangeEnd: 3n,
  price: parseEther("0.1"),
  expiresAt: BigInt(Math.floor(Date.now() / 1000) + 86400),
  nonce: 1n,
  buyer: "0x0000000000000000000000000000000000000000" as `0x${string}`,
};

const voucherHash = hashVoucher(voucher);
const signature = await storefront.signVoucher(voucher);

// With waitForReceipt, reserve also returns the reserved range id parsed
// from the RangeReserved log.
const reserved = await storefront.reserve(voucher, signature, { simulate: true, waitForReceipt: true });
const range = await storefront.getRange(reserved.rangeId!);

await storefront.mintOnPurchase(
  { rangeId: reserved.rangeId!, tokenId: range.start, tokenURI: "ipfs://piece-1", value: range.price },
  { simulate: true, waitForReceipt: true },
);
console.log("owner", await storefront.ownerOf(range.start), "voucher hash", voucherHash);
```

A fuller typechecked version lives in [`examples/basic.ts`](examples/basic.ts) (kept compiling by `npm run typecheck`/`lint`; not shipped in the npm tarball).

## API

- Voucher helpers: `hashVoucher`, `validateVoucher`, `normalizeVoucher`, `voucherDomain`, `voucherTypedData`, `signVoucher`, `VOUCHER_TYPEHASH`, `STOREFRONT_NAME` (`"PLUCOStorefront"`), `STOREFRONT_VERSION` (`"1"`)
- Fee math: `quoteFee`, `splitPrice`, `quoteRoyalty`, `DEFAULT_FEE_BPS` (250 = 2.5%, the deployment default), `MAX_FEE_BPS` (1000), `MAX_ROYALTY_BPS` (2000), `BPS_DENOMINATOR`. Quotes truncate exactly like the contract's `Math.mulDiv`. The default is only a default — a deployed storefront's fee is `getFeeBps()` on-chain and the owner can change it, so quote against that when the exact split matters.
- Errors: client-side validation throws `PlucoSdkError` (with a stable `code`) before any RPC; a write that waits for its receipt and reverts throws `TransactionRevertedError` with the hash and receipt attached, instead of resolving like a success.
- Contract client (`createStorefront(publicClient, walletClient, address)`): reads `getRange`, `getVoucherRange`, `isVoucherUsed`, `isVoucherInvalidated`, `isNonceUsed`, `getTokenRange`, `getTokenCreator`, `getCredits`, `royaltyInfo`, `domainSeparator`, `eip712Domain`, `hashVoucher`, `getFeeBps`, `getRoyaltyBps`, `getTreasury`, `getVoucherSigner`, `getOwner`, `getTotalSupply`, `getRangeCount`, `getMaxSupply`, `getMaxRangeSize`, `isMinted`, `getTokenURI`, `getName`, `getSymbol`, `getContractURI`, `balanceOf`, `ownerOf`, `getApproved`, `isApprovedForAll`, `supportsInterface` (with `INTERFACE_IDS` for ERC-165/721/721-metadata/2981 detection); writes `reserve`, `mintOnPurchase`, `invalidateVouchers`, `withdraw`, `withdrawTo`, plus owner-only `setFeeBps`, `setRoyaltyBps`, `setTreasury`, `setVoucherSigner`, `setContractURI` (empty clears, ≤512 bytes); calldata encoders `prepareReserve`, `prepareMintOnPurchase`, `prepareInvalidateVouchers`, `prepareWithdraw`, `prepareWithdrawTo`, `prepareSetFeeBps`, `prepareSetRoyaltyBps`, `prepareSetTreasury`, `prepareSetVoucherSigner`, `prepareSetContractURI` (every wrapped write can be encoded for an external signer/multisig). `reserve` with a waited receipt returns the `rangeId` parsed from the `RangeReserved` log; `rangeIdFromReceipt(receipt, address)` does the same for receipts obtained elsewhere; `contractURIUpdatedFromReceipt` decodes `ContractURIUpdated`
- Marketplace client (`createMarketplace(publicClient, walletClient, address)`): **guarded buy is the preferred path** — `buy({ listingId, maxPrice, expectedPaymentToken, value })` / `prepareBuy` call `buy(listingId, maxPrice, expectedPaymentToken)`, so a front-run price increase reverts `PriceAboveMax` and a payment-token change reverts `PaymentTokenMismatch` instead of settling at unseen terms (`expectedPaymentToken: zeroAddress` = ETH, `value` is the exact ETH price; ERC-20 listings send 0 and the contract pulls). The legacy unguarded `buy(listingId)` exists only as `buyUnguarded` / `prepareBuyUnguarded`. Also `list` / `updatePrice` / `cancel`, offers end-to-end (`makeOffer` ETH-escrow or ERC-20-pulled with future-expiry validation and `offerId` parsed from a waited receipt, `cancelOffer`, `expireOffer`, `acceptOffer`), credit withdrawals `withdraw` / `withdrawTo`, owner admin `pause` / `unpause` / `setFee` (cap 500) / `setPaymentToken` / `setRegistry` / `setTreasury` (all + `prepare*` encoders), `getListing` / `getOffer` / `getActiveListingId` / `creditsOf` / `getFeeBps` / `isPaused` / `getOffers` (page ≤100) reads, and `delistedFromReceipt` / `soldFromReceipt` / `offerAcceptedFromReceipt` / `offerMadeFromReceipt` decoders. Note `Delisted` fires on **every** listing close — cancel, buy, `acceptOffer` closing the token's listing, re-listing — not only cancel; waited buy/acceptOffer results parse `sold`/`offerAccepted` + `delisted` from the receipt
- Factory / registry / attestation clients: `createFactory` (`collectionsPage`, `collectionsByCreatorPage`, `create` / `createSimple` + encoders, `CollectionCreated` parsing; simple-launch defaults supply 200 and `FACTORY_DEFAULT_MAX_PER_WALLET` 10), `createRegistry` (`getCollection`, `page`, `register`, `registerFor`, `setNameCategory` — emits `CollectionNameCategoryUpdated`, decoded by `collectionNameCategoryUpdatedFromReceipt` — `setMetadataURI`, `setActive`, `forceDelist`, `setRegistrar`, permissionless `syncArtist` + encoders), `createAttestation` (`CLAIM_TYPEHASH`, `claimTypehash()`, latest `claimId` and chain/domain-scoped versioned `claimIdForNonce`, `claimDigest`, claim reads, `attest`, `reportClaim`, `revoke` + encoders)
- Caps mirrored client-side (UTF-8 byte lengths, rejected before RPC): name ≤128, symbol ≤32, tokenURI ≤512, category ≤64, metadata/contract/evidence URI ≤512, voucher range length ≤1000, `invalidateVouchers` batch ≤256, page limit ≤100 — constants (`MAX_NAME_LENGTH`, `MAX_RANGE_SIZE`, …) and `validateName` / `validateTokenURI` / `validateEvidenceURI` / … helpers exported. Storefront and collection `royaltyInfo` for unminted tokens returns `(zeroAddress, 0)` (collection also exposes `royaltyReceiver()`/`royaltyBps()`; `setDefaultRoyalty(zeroAddress, 0)` clears, zero receiver with non-zero bps reverts `InvalidRoyaltyReceiver`); offers on nonexistent (zero-owner) tokens revert `NotOwnerOfToken`; `RangeReserved` carries the voucher `buyer` (`rangeReservedFromReceipt`, and waited `reserve` returns `rangeReserved`)
- ABI exports: `storefrontAbi`, `marketplaceAbi`, `collectionAbi`, `factoryAbi`, `registryAbi`, `creatorAttestationAbi` (plus `pluco*` generated names; full ABIs generated from the pluco-core artifacts — see below), `voucherTuple`, plus the types in `src/types.ts`
- Every write accepts `WriteOptions`: `{ simulate: true }` runs `eth_call` first so a reverting write throws before gas is spent, `{ waitForReceipt: true }` (or `{ confirmations: n }`) waits and returns the receipt on the result:

```ts
const { hash, receipt } = await storefront.reserve(voucher, signature, {
  simulate: true,
  waitForReceipt: true,
});
```

Voucher, mint-args and hash arguments are validated before use — unknown/typo'd object fields are rejected instead of silently dropped; invalid addresses (including a zero creator, a zero storefront/verifying contract, and mixed-case addresses with a bad EIP-55 checksum), hashes, signatures (length, `v`, and `r`/`s` range including malleable high-`s`), ranges, prices, ids/amounts outside uint256, and non-integer or unsafe numerics throw a `PlucoSdkError` naming the field. Token ids and wei amounts above 2^53 must be `bigint`. Public/wallet clients bound to different chains are rejected at construction.

## ABI generation

`src/abi.generated.ts` is generated from the unified pluco-core build artifacts (`out/<Contract>.sol/<Contract>.json` for all six contracts, core `81006f9`), never hand-edited. With a sibling `../pluco-core` checkout built via `forge build` (or `PLUCO_CORE_OUT=/path/to/pluco-core/out`; the legacy `PLUCO_CORE_ARTIFACT=/path/to/PlucoStorefront.json` also works):

```bash
npm run generate:abi   # regenerate src/abi.generated.ts
npm run check:abi      # fail if it has drifted from the core artifact
```

`test/abi-drift.test.ts` enforces the same check inside the test suite whenever the core artifacts are present. The generator asserts the 81006f9 surface (guarded buy, `RangeReserved` buyer, removed marketplace errors, caps constants, `collectionsPage`, `setNameCategory`, `syncArtist`, public `CLAIM_TYPEHASH`, storefront `contractURI`/`setContractURI`, registry `CollectionNameCategoryUpdated`, collection `royaltyReceiver`/`royaltyBps`) so a stale core build cannot regenerate an old ABI.

## Scripts

- `npm run build` — ESM + CJS + `.d.ts`/`.d.cts` via tsup and `tsc`
- `npm run lint` — oxlint
- `npm run typecheck` — `tsc --noEmit` over `src`, `test` and the config files
- `npm test` — vitest; the storefront suite runs against anvil at `ANVIL_RPC_URL` (default `http://127.0.0.1:8545`), deploying the real `PlucoStorefront` when the pluco-core artifact is present and the mock fixture otherwise, plus a real registry/collection/marketplace guarded-buy flow when the core artifacts are present
- `npm run test:package` — smoke test importing the built ESM and CJS bundles (run `npm run build` first)
- `npm run test:coverage` — vitest with v8 coverage
- `npm run test:unit` — vitest without the anvil storefront suite
- `npm run pack:check` — offline tarball/metadata verification (`npm pack --dry-run`): required files present, nothing forbidden, publish metadata sane
- `npm publish` runs `prepublishOnly` (typecheck, lint, build, unit tests, `pack:check`) automatically

## Publishing

Status: **not yet on npm.** `@plucolabs/pluco-sdk` (and the `plucolabs` scope) are unclaimed; the package is publish-shaped and `pack:check` passes, but publishing needs an npm account/org, which is a one-time manual step:

1. Create a free npm account (npmjs.com) and enable 2FA.
2. Create the free `plucolabs` organization (npmjs.com/org/create — free for public packages).
3. `npm login` (or create a granular access token scoped to `@plucolabs/*` with publish permission and use it in CI).
4. From a clean checkout of the release commit: `npm ci && npm publish` — `prepublishOnly` gates it. Scoped packages publish private by default; `publishConfig.access: "public"` in `package.json` already handles that.
5. Verify: `npm view @plucolabs/pluco-sdk` and a scratch `npm install @plucolabs/pluco-sdk viem`.

Once publishing from CI, add `--provenance` to the release workflow's publish step (needs `id-token: write`); do not put `provenance: true` back in `publishConfig`, it breaks manual publishes.

## Licence

MIT
