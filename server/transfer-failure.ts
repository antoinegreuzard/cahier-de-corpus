import { CorpusError } from "./corpus.ts";
import { TransferError } from "./library-transfer.ts";

// Runtime failures may cross an RPC boundary. Return only fixed public codes,
// never an exception message containing a signed URL, header or credential.
export function transferFailure(
  error: unknown,
  fallback = "TRANSFER_UNAVAILABLE",
) {
  if (error instanceof CorpusError || error instanceof TransferError)
    return error.message;
  const message = error instanceof Error ? error.message : String(error);
  if (/exceeded.*CPU|CPU time limit/i.test(message))
    return "CORPUS_CPU_LIMIT_REACHED";
  if (/exceeded allowed rows written/i.test(message))
    return "CORPUS_DAILY_WRITE_LIMIT";
  if (/exceeded allowed rows read/i.test(message))
    return "CORPUS_DAILY_READ_LIMIT";
  if (/\bSQLITE_FULL\b/.test(message)) return "CORPUS_STORAGE_BUDGET_REACHED";
  return fallback;
}

// Cloudflare renews its daily quotas at 00:00 UTC.
export function dailyQuotaReset(now = Date.now()) {
  return new Date(now).setUTCHours(24, 0, 1, 0);
}

export function isDailyCorpusQuota(code: string) {
  return (
    code === "CORPUS_DAILY_READ_LIMIT" || code === "CORPUS_DAILY_WRITE_LIMIT"
  );
}
