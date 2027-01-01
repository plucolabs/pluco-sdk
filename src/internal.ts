import {
  getAddress,
  isAddress,
  isHex,
  parseEventLogs,
  zeroAddress,
  type Abi,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
  type Transport,
  type WalletClient,
} from "viem";
import { PlucoSdkError, TransactionRevertedError } from "./errors.js";
import type { TxResult, WriteOptions } from "./types.js";

/** Shared validation/client plumbing for the marketplace and core clients. */

export const UINT256_MAX = 2n ** 256n - 1n;
export const UINT64_MAX = 2n ** 64n - 1n;

export function assertAddress(value: string, name: string): Address {
  if (typeof value !== "string" || !isAddress(value)) throw new PlucoSdkError(`Invalid ${name} address`);
  return getAddress(value);
}

export function assertNonZeroAddress(value: string, name: string): Address {
  const address = assertAddress(value, name);
  if (address === zeroAddress) {
    throw new PlucoSdkError(`Invalid ${name} address: must not be the zero address`);
  }
  return address;
}

export function assertBytes32(value: string, name: string): Hex {
  if (typeof value !== "string" || !isHex(value, { strict: true }) || value.length !== 66) {
    throw new PlucoSdkError(`Invalid ${name}: expected a 32-byte hex string`);
  }
  return value;
}

export function assertUint(value: bigint | number, name: string): bigint {
  if (typeof value === "number" && Number.isSafeInteger(value)) value = BigInt(value);
  if (typeof value !== "bigint") {
    throw new PlucoSdkError(`Invalid ${name}: expected a bigint or safe integer (ids/amounts above 2^53 need bigint)`);
  }
  if (value < 0n) throw new PlucoSdkError(`Invalid ${name}: must not be negative`);
  if (value > UINT256_MAX) throw new PlucoSdkError(`Invalid ${name}: out of uint256 range`);
  return value;
}

export function assertPositiveUint(value: bigint | number, name: string): bigint {
  const parsed = assertUint(value, name);
  if (parsed === 0n) throw new PlucoSdkError(`Invalid ${name}: must be greater than zero`);
  return parsed;
}

export function assertUint64(value: bigint | number, name: string): bigint {
  const parsed = assertUint(value, name);
  if (parsed > UINT64_MAX) throw new PlucoSdkError(`Invalid ${name}: out of uint64 range`);
  return parsed;
}

export function assertBps(value: number | bigint, name: string, max: number): bigint {
  const parsed =
    typeof value === "bigint" ? value : typeof value === "number" && Number.isSafeInteger(value) ? BigInt(value) : null;
  if (parsed === null || parsed < 0n || parsed > BigInt(max)) {
    throw new PlucoSdkError(`Invalid ${name}: expected an integer between 0 and ${max} bps`);
  }
  return parsed;
}

/** Reject unknown/typo'd object fields instead of silently dropping them. */
export function assertKnownFields(args: object, allowed: readonly string[], what: string): void {
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) throw new PlucoSdkError(`Invalid ${what}: unknown field "${key}"`);
  }
}

export function assertArgsObject(args: unknown, what: string): asserts args is Record<string, unknown> {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw new PlucoSdkError(`Invalid ${what}: expected an object`);
  }
}

export function assertWriteOptions(options?: WriteOptions): {
  simulate: boolean;
  waitForReceipt: boolean;
  confirmations: number | undefined;
} {
  if (options === undefined) return { simulate: false, waitForReceipt: false, confirmations: undefined };
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new PlucoSdkError("Invalid write options: expected an object");
  }
  for (const key of Object.keys(options)) {
    if (key !== "simulate" && key !== "waitForReceipt" && key !== "confirmations") {
      throw new PlucoSdkError(`Invalid write options: unknown option "${key}"`);
    }
  }
  const { simulate = false, waitForReceipt = false, confirmations } = options;
  if (typeof simulate !== "boolean") throw new PlucoSdkError("Invalid simulate option: expected a boolean");
  if (typeof waitForReceipt !== "boolean") throw new PlucoSdkError("Invalid waitForReceipt option: expected a boolean");
  if (confirmations !== undefined && (!Number.isSafeInteger(confirmations) || confirmations <= 0)) {
    throw new PlucoSdkError("Invalid confirmations option: expected a positive integer");
  }
  return { simulate, waitForReceipt: waitForReceipt || confirmations !== undefined, confirmations };
}

export interface BoundClients {
  pub: PublicClient;
  wallet: WalletClient<Transport, Chain | undefined, Account>;
  address: Address;
}

/** Validate a public/wallet client pair and contract address (non-zero). */
export function bindClients(
  publicClient: PublicClient<Transport, Chain | undefined>,
  walletClient: WalletClient<Transport, Chain | undefined, Account>,
  address: Address,
  what: string,
): BoundClients {
  if (
    !publicClient ||
    typeof publicClient.readContract !== "function" ||
    typeof publicClient.simulateContract !== "function" ||
    typeof publicClient.waitForTransactionReceipt !== "function" ||
    typeof publicClient.getChainId !== "function"
  ) {
    throw new PlucoSdkError("Invalid publicClient: expected a viem PublicClient");
  }
  if (!walletClient || typeof walletClient.writeContract !== "function" || !walletClient.account) {
    throw new PlucoSdkError("Invalid walletClient: expected a viem WalletClient with an account");
  }
  if (publicClient.chain && walletClient.chain && publicClient.chain.id !== walletClient.chain.id) {
    throw new PlucoSdkError(
      `Public client is on chain ${publicClient.chain.id} but wallet client is on chain ${walletClient.chain.id}; ` +
        "reads, simulation and writes would target different networks",
      "CHAIN_MISMATCH",
    );
  }
  const bound = assertNonZeroAddress(address, what);
  return {
    pub: publicClient as unknown as PublicClient,
    wallet: walletClient as unknown as WalletClient<Transport, Chain | undefined, Account>,
    address: bound,
  };
}

/** Send (optionally simulate first / wait for receipt) one contract write. */
export async function sendWrite(
  clients: BoundClients,
  abi: Abi,
  functionName: string,
  args: readonly unknown[],
  value: bigint | undefined,
  options?: WriteOptions,
): Promise<TxResult> {
  const opts = assertWriteOptions(options);
  if (opts.simulate) {
    await clients.pub.simulateContract({
      address: clients.address,
      abi,
      functionName,
      args,
      account: clients.wallet.account,
      value,
    } as never);
  }
  const hash = await clients.wallet.writeContract({
    account: clients.wallet.account,
    chain: clients.wallet.chain,
    address: clients.address,
    abi,
    functionName,
    args,
    value,
  } as never);
  if (!opts.waitForReceipt) return { hash };
  const receipt = await clients.pub.waitForTransactionReceipt({ hash, confirmations: opts.confirmations });
  if (receipt.status === "reverted") throw new TransactionRevertedError(hash, receipt);
  return { hash, receipt };
}

export async function readContract<T>(
  clients: BoundClients,
  abi: Abi,
  functionName: string,
  args: readonly unknown[] = [],
): Promise<T> {
  return (await clients.pub.readContract({
    address: clients.address,
    abi,
    functionName,
    args,
  } as never)) as T;
}

/** Fee/royalty bps read with a hard-cap sanity check (hostile/wrong contract). */
export async function readBpsCapped(
  clients: BoundClients,
  abi: Abi,
  functionName: string,
  max: number,
): Promise<number> {
  const value = await readContract<bigint>(clients, abi, functionName);
  if (value < 0n || value > BigInt(max)) {
    throw new PlucoSdkError(`Unexpected ${functionName} ${value}: above the cap of ${max} bps`);
  }
  return Number(value);
}

/**
 * Parse one event type from a receipt, keeping only logs emitted by
 * `contractAddress` (batched/multisig receipts carry other contracts' logs).
 */
export function eventsFromReceipt<TArgs>(
  abi: Abi,
  eventName: string,
  receipt: TransactionReceipt,
  contractAddress: Address,
  what: string,
): TArgs[] {
  const contract = assertAddress(contractAddress, what);
  if (!receipt || typeof receipt !== "object" || !Array.isArray(receipt.logs)) {
    throw new PlucoSdkError("Invalid receipt: expected a transaction receipt with a logs array");
  }
  const logs = receipt.logs.filter(
    (log) => typeof log?.address === "string" && log.address.toLowerCase() === contract.toLowerCase(),
  );
  const events = parseEventLogs({ abi, eventName, logs, strict: false } as never) as unknown as {
    args: TArgs;
  }[];
  return events.map((e) => e.args);
}
