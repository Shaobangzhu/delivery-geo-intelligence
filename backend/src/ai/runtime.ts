import { z } from "zod";
import { AnalystError } from "./types.js";

const tokenCount = z.number().int().nonnegative();
export const usageSchema = z.object({ input_tokens: tokenCount, output_tokens: tokenCount, total_tokens: tokenCount,
  input_tokens_details: z.object({ cached_tokens: tokenCount.optional(), cache_write_tokens: tokenCount.optional() }).optional(),
  output_tokens_details: z.object({ reasoning_tokens: tokenCount.optional() }).optional() });

export async function bounded<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort!: () => void;
  const interrupted = new Promise<never>((_resolve, reject) => {
    abort = () => reject(new AnalystError("timeout_or_cancelled", 503));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
  try { return await Promise.race([interrupted, promise]); }
  finally { signal.removeEventListener("abort", abort); }
}
