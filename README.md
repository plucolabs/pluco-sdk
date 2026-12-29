# pluco-sdk

[![CI](https://img.shields.io/badge/CI-GitHub%20Actions-2088FF?logo=github)](https://github.com/plucolabs/pluco-sdk/actions)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript)](package.json)
[![viem](https://img.shields.io/badge/viem-typed%20reads%20%26%20writes-F5A623)](https://viem.sh)

TypeScript package wrapping the PLUCO Storefront with viem: typed read helpers (ranges, voucher and nonce state, credits, EIP-2981 `royaltyInfo`, `domainSeparator`) and typed write helpers for `reserve`, `mintOnPurchase`, `invalidateVouchers` and `withdraw`, plus EIP-712 voucher hashing and signing that match `PLUCOStorefrontV2`. The build emits ESM, CJS and `.d.ts` types; the vitest suite compiles a small fixture contract with solc and exercises the SDK against a local anvil node.

## Usage

```ts
import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createStorefront } from "@plucolabs/pluco-sdk";

const account = privateKeyToAccount("0x...");
const publicClient = createPublicClient({ transport: http(process.env.RPC_URL) });
const walletClient = createWalletClient({ account, transport: http(process.env.RPC_URL) });
const storefront = createStorefront(publicClient, walletClient, "0xStorefrontAddress");
```

## Scripts

- `npm run build` — ESM + CJS + types via tsup
- `npm run typecheck` — `tsc --noEmit`
- `npm test` — vitest against anvil at `ANVIL_RPC_URL` (default `http://127.0.0.1:8545`)
