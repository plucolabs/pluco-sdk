# Changelog

## 0.1.0

- Initial release: typed viem reads and writes for `PLUCOStorefrontV2` (`reserve`, `mintOnPurchase`, `invalidateVouchers`, `withdraw`, credits, ranges, royalties), EIP-712 voucher hashing and signing, and ABI exports.
- Input validation for voucher fields, addresses, hashes, signatures and token URIs.
- Package smoke test against the built ESM and CJS bundles.
- `prepare` script builds `dist/` on install, so the package can be consumed straight from the repo (`npm install github:plucolabs/pluco-sdk#main`) without a published tarball.
