import type { ProviderHttpResponse } from "../http/contracts.js";
import { z } from "zod";
import { parseBoundedProviderJson, snapshotLlmHttpResponse } from "./response.js";

const knownContextRejectionCode = z.enum([
  "context_length_exceeded",
  "context_window_exceeded",
  "max_context_length_exceeded",
]);
const structuredRejection = z.object({
  code: z.string().optional(),
  error: z.object({ code: z.string().optional() }).optional(),
});
/** A structured, known rejection proves the provider did not execute the request. */
export function isContextWindowRejection(status: number, response: ProviderHttpResponse): boolean {
  if (status !== 400 && status !== 413) return false;
  try {
    const snapshot = snapshotLlmHttpResponse(response);
    if (snapshot.status !== status || snapshot.body.byteLength > 16_384) return false;
    const parsed = structuredRejection.safeParse(parseBoundedProviderJson(snapshot.body));
    if (!parsed.success) return false;
    const direct = parsed.data.code;
    const nested = parsed.data.error?.code;
    if (direct !== undefined && nested !== undefined && direct !== nested) return false;
    return knownContextRejectionCode.safeParse(nested ?? direct).success;
  } catch {
    return false;
  }
}
