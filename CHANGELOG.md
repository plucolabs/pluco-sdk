# Changelog

## 0.3.2

- Calldata encoders completed: `prepareWithdraw()` and `prepareWithdrawTo(recipient)` join `prepareReserve` / `prepareMintOnPurchase` / `prepareInvalidateVouchers`, so every write can be encoded for an external signer, batcher or multisig without sending through the SDK. `prepareWithdrawTo` rejects a zero or malformed recipient client-side, same as `withdrawTo`.
- Aligned to pluco-core 8de1554: regenerated ABI (`mintOnPurchase` now names its `mintedTokenId` return; `EmptyName` / `EmptySymbol` errors in).
- Publish readiness: `npm run pack:check` (`scripts/check-pack.mjs`) verifies the tarball shape and publish metadata offline — required dist/src/docs files present, no tests/scripts/CI/env files, scoped-public access, no runtime dependencies, viem peer present. `publishConfig.provenance` removed (it breaks a first manual publish; enable provenance in the release workflow once publishing from CI). `prepublishOnly` now runs typecheck, lint, build, unit tests and `pack:check`. README documents the exact first-publish steps. Not yet published to npm: `@plucolabs/pluco-sdk` is unclaimed and needs the free `plucolabs` npm org (see README "Publishing").

## 0.3.1

- Aligned to pluco-core b46ac3e (adversarial comb): regenerated `src/abi.generated.ts` from the rebuilt core artifact (`withdrawTo` / `WithdrawnTo` / `EmptyTokenURI` in, ECDSA errors out — core now verifies voucher signatures via SignatureChecker). New `withdrawTo(recipient, options)` write (zero recipient rejected client-side). Signature validation now passes longer-than-65-byte ERC-1271 contract-wallet signatures through (the signer contract decides on-chain) while keeping full ECDSA shape checks for 64/65-byte EOA signatures. Mock fixture mirrors `withdrawTo`/`WithdrawnTo` and the empty-token-URI revert.

## 0.3.0

- Adversarial comb against pluco-core. Validation hardening (breaking for inputs that could only revert or burn funds on-chain): zero storefront/verifying-contract addresses rejected, mixed-case addresses must carry a valid EIP-55 checksum, ids/amounts above uint256 rejected, voucher ranges above the uint128 `maxSupply` cap rejected, signatures fully shape-checked (`v` 27/28, `r`/`s` in range, malleable high-`s` rejected), zero `rangeId`/`tokenId`/`value` and whitespace/control-character token URIs rejected, zero/duplicate invalidation hashes rejected, typo'd `WriteOptions` keys rejected, public/wallet chain mismatch rejected at construction and on signing.
- A write that waits for its receipt and reverts now throws `TransactionRevertedError` (hash + receipt attached) instead of resolving like a success. All client-side validation throws `PlucoSdkError` with a stable `code`.
- Fee math: `quoteFee` / `splitPrice` / `quoteRoyalty` with `DEFAULT_FEE_BPS` (250 = 2.5% deployment default), `MAX_FEE_BPS`, `MAX_ROYALTY_BPS`, truncating exactly like the contract.
- Client reads completed for the storefront config surface: `getFeeBps`, `getRoyaltyBps`, `getTreasury`, `getVoucherSigner`, `getOwner`, `getTotalSupply`, `getRangeCount`, `getMaxSupply`, `getMaxRangeSize`, `isMinted`, `getTokenURI`, `getName`, `getSymbol`. `createStorefront`/`signVoucher` now accept chain-typed viem clients (the README example previously did not typecheck).
- Packaging: CJS consumers get matching `index.d.cts` types via a nested exports map. CI installs with `npm ci`, lints (oxlint), tests on the minimum supported Node (22.18), never cancels main runs, and fails hard if anvil does not start. Coverage thresholds enforced (100% lines/functions at release). Tests typechecked under strict + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`; the anvil suite uses distinct owner/signer/treasury accounts and asserts the exact 2.5% split, and the mock fixture now verifies signatures/expiry/buyer like the real contract. `generate-abi` refuses non-storefront artifacts and voucher-tuple drift.

## 0.2.0

- Aligned to the unified pluco-core `PlucoStorefront`: EIP-712 domain renamed to `PLUCOStorefront` version `1` (signatures for the old domain no longer verify — breaking).
- `storefrontAbi` is now the full contract ABI generated from the pluco-core artifact (`src/abi.generated.ts`, `npm run generate:abi` / `check:abi`, drift test), including admin events/errors previously missing; `plucoStorefrontAbi` alias exported.
- `viem` moved to `peerDependencies` (`^2.21.0`); all dev dependencies pinned exactly (Node 22.18+) and `package-lock.json` committed.
- Writes accept `WriteOptions` (`simulate`, `waitForReceipt`, `confirmations`) and return the receipt when requested.
- Validation fixes: zero creator, zero expiry, non-integer/unsafe numerics, bad signature lengths, empty invalidation lists, negative ids and invalid domain/write-option inputs are rejected by field name before any RPC; `normalizeVoucher` exported.
- Anvil suite deploys the real `PlucoStorefront` when the core artifact is present (mock fixture renamed to the new domain as standalone fallback).

## 0.1.0

- Initial release: typed viem reads and writes for `PLUCOStorefront` (`reserve`, `mintOnPurchase`, `invalidateVouchers`, `withdraw`, credits, ranges, royalties), EIP-712 voucher hashing and signing, and ABI exports.
- Input validation for voucher fields, addresses, hashes, signatures and token URIs.
- Package smoke test against the built ESM and CJS bundles.
- `prepare` script builds `dist/` on install, so the package can be consumed straight from the repo (`npm install github:plucolabs/pluco-sdk#main`) without a published tarball.
