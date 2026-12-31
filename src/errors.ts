import type { Hash, TransactionReceipt } from "viem";

/**
 * Error thrown for every client-side validation failure in this SDK, so
 * callers can tell "the SDK rejected the input before any RPC" apart from a
 * viem/RPC/contract error with `instanceof PlucoSdkError`. `code` is a
 * stable machine-readable category; `message` names the offending field.
 */
export class PlucoSdkError extends Error {
  readonly code: string;

  constructor(message: string, code = "VALIDATION") {
    super(message);
    this.name = "PlucoSdkError";
    this.code = code;
  }
}

/**
 * Thrown when a write waited for its receipt (`waitForReceipt` /
 * `confirmations`) and the transaction reverted on-chain. Without this a
 * reverted mint/reserve would resolve like a success. The hash and receipt
 * are attached for inspection; no state changed on-chain beyond gas spent.
 */
export class TransactionRevertedError extends PlucoSdkError {
  readonly hash: Hash;
  readonly receipt: TransactionReceipt;

  constructor(hash: Hash, receipt: TransactionReceipt) {
    super(`Transaction ${hash} reverted on-chain`, "TRANSACTION_REVERTED");
    this.name = "TransactionRevertedError";
    this.hash = hash;
    this.receipt = receipt;
  }
}
