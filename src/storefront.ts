import {
  encodeFunctionData,
  getAddress,
  type Address,
  type Hash,
  type Hex,
  type PublicClient,
  type WalletClient,
  type Account,
  type Chain,
  type Transport,
} from "viem";
import { storefrontAbi } from "./abi.js";
import type { MintOnPurchaseArgs, Range, RoyaltyInfo, TxResult, Voucher } from "./types.js";
import { hashVoucher, signVoucher } from "./voucher.js";

export interface StorefrontClient {
  address: Address;
  getRange(rangeId: bigint): Promise<Range>;
  getVoucherRange(voucherHash: Hex): Promise<bigint>;
  isVoucherUsed(voucherHash: Hex): Promise<boolean>;
  isVoucherInvalidated(voucherHash: Hex): Promise<boolean>;
  isNonceUsed(nonce: bigint): Promise<boolean>;
  getTokenRange(tokenId: bigint): Promise<bigint>;
  getTokenCreator(tokenId: bigint): Promise<Address>;
  getCredits(account: Address): Promise<bigint>;
  royaltyInfo(tokenId: bigint, salePrice: bigint): Promise<RoyaltyInfo>;
  domainSeparator(): Promise<Hex>;
  hashVoucher(voucher: Voucher): Promise<Hex>;
  signVoucher(voucher: Voucher): Promise<Hex>;
  prepareReserve(voucher: Voucher, signature: Hex): Hex;
  prepareMintOnPurchase(args: MintOnPurchaseArgs): { data: Hex; value: bigint };
  prepareInvalidateVouchers(voucherHashes: Hex[]): Hex;
  reserve(voucher: Voucher, signature: Hex): Promise<TxResult>;
  mintOnPurchase(args: MintOnPurchaseArgs): Promise<TxResult>;
  invalidateVouchers(voucherHashes: Hex[]): Promise<TxResult>;
  withdraw(): Promise<TxResult>;
}

export function createStorefront(
  publicClient: PublicClient,
  walletClient: WalletClient<Transport, Chain | undefined, Account>,
  address: Address,
): StorefrontClient {
  const storefront = getAddress(address);

  async function send(data: Hex, value?: bigint): Promise<TxResult> {
    const hash: Hash = await walletClient.sendTransaction({
      account: walletClient.account,
      chain: walletClient.chain,
      to: storefront,
      data,
      value,
    });
    return { hash };
  }

  return {
    address: storefront,

    async getRange(rangeId: bigint): Promise<Range> {
      const result = (await publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "ranges",
        args: [rangeId],
      })) as readonly [Hex, Address, Address, bigint, bigint, bigint, bigint];
      return {
        voucherHash: result[0],
        creator: result[1],
        buyer: result[2],
        start: result[3],
        end: result[4],
        price: result[5],
        expiresAt: result[6],
      };
    },

    async getVoucherRange(voucherHash: Hex): Promise<bigint> {
      return publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "voucherRange",
        args: [voucherHash],
      }) as Promise<bigint>;
    },

    async isVoucherUsed(voucherHash: Hex): Promise<boolean> {
      return publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "usedVouchers",
        args: [voucherHash],
      }) as Promise<boolean>;
    },

    async isVoucherInvalidated(voucherHash: Hex): Promise<boolean> {
      return publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "invalidatedVouchers",
        args: [voucherHash],
      }) as Promise<boolean>;
    },

    async isNonceUsed(nonce: bigint): Promise<boolean> {
      return publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "usedNonces",
        args: [nonce],
      }) as Promise<boolean>;
    },

    async getTokenRange(tokenId: bigint): Promise<bigint> {
      return publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "tokenRange",
        args: [tokenId],
      }) as Promise<bigint>;
    },

    async getTokenCreator(tokenId: bigint): Promise<Address> {
      return publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "tokenCreator",
        args: [tokenId],
      }) as Promise<Address>;
    },

    async getCredits(account: Address): Promise<bigint> {
      return publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "credits",
        args: [account],
      }) as Promise<bigint>;
    },

    async royaltyInfo(tokenId: bigint, salePrice: bigint): Promise<RoyaltyInfo> {
      const [receiver, royaltyAmount] = (await publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "royaltyInfo",
        args: [tokenId, salePrice],
      })) as readonly [Address, bigint];
      return { receiver, royaltyAmount };
    },

    async domainSeparator(): Promise<Hex> {
      return publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "domainSeparator",
      }) as Promise<Hex>;
    },

    async hashVoucher(voucher: Voucher): Promise<Hex> {
      return publicClient.readContract({
        address: storefront,
        abi: storefrontAbi,
        functionName: "hashVoucher",
        args: [voucher as never],
      }) as Promise<Hex>;
    },

    async signVoucher(voucher: Voucher): Promise<Hex> {
      const chainId = walletClient.chain?.id ?? (await publicClient.getChainId());
      return signVoucher(walletClient, voucher, chainId, storefront);
    },

    prepareReserve(voucher: Voucher, signature: Hex): Hex {
      return encodeFunctionData({
        abi: storefrontAbi,
        functionName: "reserve",
        args: [voucher as never, signature],
      });
    },

    prepareMintOnPurchase(args: MintOnPurchaseArgs): { data: Hex; value: bigint } {
      return {
        data: encodeFunctionData({
          abi: storefrontAbi,
          functionName: "mintOnPurchase",
          args: [args.rangeId, args.tokenId, args.tokenURI],
        }),
        value: args.value,
      };
    },

    prepareInvalidateVouchers(voucherHashes: Hex[]): Hex {
      return encodeFunctionData({
        abi: storefrontAbi,
        functionName: "invalidateVouchers",
        args: [voucherHashes],
      });
    },

    async reserve(voucher: Voucher, signature: Hex): Promise<TxResult> {
      return send(this.prepareReserve(voucher, signature));
    },

    async mintOnPurchase(args: MintOnPurchaseArgs): Promise<TxResult> {
      const prepared = this.prepareMintOnPurchase(args);
      return send(prepared.data, prepared.value);
    },

    async invalidateVouchers(voucherHashes: Hex[]): Promise<TxResult> {
      return send(this.prepareInvalidateVouchers(voucherHashes));
    },

    async withdraw(): Promise<TxResult> {
      return send(encodeFunctionData({ abi: storefrontAbi, functionName: "withdraw" }));
    },
  };
}
