import OpenAI from "openai";
import { z } from "zod";
import type { ResponsesClient } from "./types.js";

export const DEFAULT_OPENAI_MODEL = "gpt-4.1-mini";

// Keep effort parameters off the default and unrecognized model IDs. Dated
// releases of these Responses models use the same low-effort profile.
export function supportsDecisionReasoning(model: string): boolean {
  return /^(?:o3(?:-mini)?|o4-mini|gpt-5(?:-mini|-nano)?)(?:-\d{4}-\d{2}-\d{2})?$/.test(model);
}
export function createResponsesClient(apiKey: string | undefined, model: string): ResponsesClient | null {
  if (!apiKey?.trim() || !z.string().regex(/^[a-zA-Z0-9_.:-]{1,100}$/).safeParse(model).success) return null;
  const client = new OpenAI({ apiKey, maxRetries: 0, timeout: 60_000 });
  return { create: (input, signal) => client.responses.create(input, { signal }) };
}
