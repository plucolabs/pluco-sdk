# Changelog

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
