# Changelog

## 0.4.1

- Full-comb completion of the wrapped write surface (ABI unchanged, still pluco-core 9a7c378; verified exact against all six core artifacts). Marketplace: `makeOffer` (ETH escrow as value / ERC-20 pulled exactly; future-`expiresAt` and positive-amount validated client-side, waited receipt parses `offerId`/`offerMade` from `OfferMade`, plus `offerMadeFromReceipt`), `cancelOffer`, `expireOffer`, credit withdrawals `withdraw` / `withdrawTo` (ETH and ERC-20), owner admin `pause` / `unpause` / `setFee` (cap 500) / `setPaymentToken` / `setRegistry` / `setTreasury`, and `isPaused()` — every marketplace-specific write is now wrapped with a `prepare*` encoder. Registry: `registerFor`, `setActive`, `forceDelist`, `setRegistrar` (+ encoders). Attestation: `reportClaim` (non-zero id/reason hash + evidence URI validated) and `revoke` (+ encoders). Remaining unwrapped writes are only the documented generic surfaces: per-creator collection calls, ERC-721 transfers/approvals, Ownable ownership transfer, and `renounceOwnership` (always reverts).
- Tests: 98 unit (7 new offers/credits/admin cases) + anvil suite in CI; typecheck/lint/build/pack:check clean, `npm audit` 0.

## 0.4.0

- Aligned to pluco-core 9a7c378. All six contract ABIs are now generated and exported (`storefrontAbi`, `marketplaceAbi`, `collectionAbi`, `factoryAbi`, `registryAbi`, `creatorAttestationAbi`, plus `pluco*` generated names); `scripts/generate-abi.mjs` takes the core `out/` directory (`PLUCO_CORE_OUT`, legacy `PLUCO_CORE_ARTIFACT` still works) and asserts the 9a7c378 surface so a stale core build cannot regenerate an old ABI. Marketplace `InvalidInterfaceResponse` / `RoyaltyQueryFailed` are gone; `PriceAboveMax` / `PaymentTokenMismatch` / `RenounceDisabled` are in.
- Marketplace client (`createMarketplace`): guarded buy is the preferred path — `buy({ listingId, maxPrice, expectedPaymentToken, value })` / `prepareBuy` call `buy(listingId, maxPrice, expectedPaymentToken)` so a front-run price/token change reverts instead of settling unseen; the legacy unguarded overload is only `buyUnguarded` / `prepareBuyUnguarded`. Plus `list` / `updatePrice` / `cancel` / `acceptOffer` writes+encoders, listing/offer/config reads (fee cap 500), and `delistedFromReceipt` / `soldFromReceipt` / `offerAcceptedFromReceipt` decoders. `Delisted` now fires on every listing close (cancel, buy, acceptOffer, re-list), not only cancel — waited buy/acceptOffer results parse `sold`/`offerAccepted` + `delisted`.
- Storefront: `RangeReserved` carries the voucher `buyer` (non-indexed after `creator`); `rangeReservedFromReceipt` decodes the full event and waited `reserve` returns `rangeReserved` alongside `rangeId`. `royaltyInfo` for unminted tokens returns `(zeroAddress, 0)`. New errors `NameTooLong` / `SymbolTooLong` / `TokenURITooLong` / `RenounceDisabled` / `BatchTooLarge` in the ABI.
- Factory/registry/attestation clients (`createFactory`, `createRegistry`, `createAttestation`): `collectionsPage` + create/createSimple with `CollectionCreated` parsing (simple-launch defaults supply 200, `DEFAULT_MAX_PER_WALLET` 10), registry `setNameCategory` and permissionless `syncArtist` (+ register/metadata/pages), attestation `CLAIM_TYPEHASH` constant + on-chain getter, latest and chain/domain-scoped versioned `claimId` (`claimIdForNonce`), `claimDigest`, claim reads and `attest` encoder/write.
- Validation mirrors the on-chain caps client-side (UTF-8 byte lengths): name ≤128, symbol ≤32, tokenURI ≤512, category ≤64, metadata/contract/evidence URI ≤512, voucher range length ≤1000 (`maxRangeSize` cap), `invalidateVouchers` batch ≤256, page limit ≤100 — exported as constants + `validate*` helpers. `renounceOwnership()` reverts `RenounceDisabled` on every core contract and is deliberately not wrapped.
- Tests: marketplace/core/limits unit suites, six-contract ABI drift, mock fixture mirrors buyer event + caps + royalty-zero, anvil suite covers royalty-zero and (with a core build) a real guarded buy incl. `PriceAboveMax`/`PaymentTokenMismatch` simulates and `Delisted` on buy + acceptOffer.

## 0.3.4

- Every address-returning read (`getRange` creator/buyer, `getTokenCreator`, `royaltyInfo` receiver, `getTreasury`, `getVoucherSigner`, `getOwner`, `ownerOf`, `getApproved`, `eip712Domain` verifying contract) now returns the EIP-55 checksummed form regardless of the case the transport decoded, so exact address comparisons hold everywhere (fixes CI anvil assertion). A malformed address from a hostile/wrong contract fails loudly with `PlucoSdkError`.

## 0.3.3

- Owner admin surface completed: `setFeeBps` / `setRoyaltyBps` / `setTreasury` / `setVoucherSigner` writes plus `prepareSetFeeBps` / `prepareSetRoyaltyBps` / `prepareSetTreasury` / `prepareSetVoucherSigner` encoders, so every storefront-specific write is wrapped and encodable (generic ERC-721 transfer/approval and Ownable ownership calls remain plain viem against `storefrontAbi`). Above-cap bps (1000 fee / 2000 royalty) and zero treasury/signer addresses are rejected client-side. ABI unchanged, still aligned to pluco-core 8de1554 (`npm run check:abi`).
- Read surface completed: `balanceOf`, `ownerOf`, `getApproved`, `isApprovedForAll`, `supportsInterface` (with exported `INTERFACE_IDS`) and ERC-5267 `eip712Domain()`. Inputs that can only revert are rejected before RPC (zero `balanceOf` account, zero token id for `ownerOf`/`getApproved`/`getTokenURI`, malformed bytes4 interface id). `getFeeBps`/`getRoyaltyBps` now fail loudly if the contract returns above the storefront caps instead of quoting from a wrong/hostile contract.
- `reserve(..., { waitForReceipt: true })` returns the reserved `rangeId` parsed from the receipt's `RangeReserved` log (`ReserveResult`); standalone `rangeIdFromReceipt(receipt, storefrontAddress)` covers externally-sent reserves and ignores other contracts' logs in batched receipts.
- Strict object validation: unknown/typo'd fields on vouchers and mint args are rejected instead of silently dropped from the signed voucher / mint (same rule `WriteOptions` already had).
- Packaging/examples: `pack:check` now also verifies exports-map targets are in the tarball, every `dist/*.d.ts` has a `.d.cts` twin with no ESM `.js` specifiers left, `main`/`module`/`types` agree with the exports map, and `examples/` never ships; `copy-dcts` walks `dist/` recursively and rewrites dynamic-import specifiers too. New typechecked `examples/basic.ts` (README snippet mirrors it) is covered by `typecheck`/`lint`. Mock fixture mirrors the setters and new reads so the anvil suite exercises them without a core checkout.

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
