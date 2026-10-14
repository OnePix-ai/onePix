import { webSearchRequestSchema, webSearchResultPageSchema } from "@onepix/research";
import { z } from "zod";

import { searchConnectorIdSchema } from "./search-connectors.js";

export const externalSearchRequestIdSchema = z.string().regex(/^search_[a-f0-9]{32}$/u);
export const externalSearchBridgeRequestSchema = z.object({
  connectors: z.array(searchConnectorIdSchema).min(1).max(2).optional(),
  request: webSearchRequestSchema,
  request_id: externalSearchRequestIdSchema,
  sequence: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  schema_version: z.literal(1),
}).strict();
export const externalSearchBridgeCancelSchema = z.object({
  request_id: externalSearchRequestIdSchema,
  sequence: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  schema_version: z.literal(1),
  type: z.literal("cancel"),
}).strict();
export const externalSearchBridgeAvailabilityRequestSchema = z.object({
  request_id: externalSearchRequestIdSchema,
  sequence: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  schema_version: z.literal(1),
  type: z.literal("availability"),
}).strict();
export const externalSearchBridgeMessageSchema = z.union([
  externalSearchBridgeRequestSchema,
  externalSearchBridgeCancelSchema,
  externalSearchBridgeAvailabilityRequestSchema,
]);
const bridgeErrorSchema = z.object({
  code: z.enum([
    "billing",
    "cancelled",
    "forbidden",
    "invalid_credential",
    "invalid_response",
    "network",
    "quota",
    "rate_limited",
    "timeout",
    "unavailable",
    "unsafe_url",
    "upstream",
  ]),
  message: z.literal("External search operation failed"),
}).strict();
export const externalSearchBridgeResponseSchema = z.union([
  z.object({
    connectors: z.array(searchConnectorIdSchema).max(2),
    request_id: externalSearchRequestIdSchema,
  sequence: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    schema_version: z.literal(1),
    status: z.literal("available"),
  }).strict(),
  z.object({
    request_id: externalSearchRequestIdSchema,
  sequence: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    result: webSearchResultPageSchema,
    schema_version: z.literal(1),
    status: z.literal("completed"),
  }).strict(),
  z.object({
    error: bridgeErrorSchema,
    request_id: externalSearchRequestIdSchema,
  sequence: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    schema_version: z.literal(1),
    status: z.literal("failed"),
  }).strict(),
]);

export type ExternalSearchBridgeRequestV1 = z.infer<typeof externalSearchBridgeRequestSchema>;
export type ExternalSearchBridgeResponseV1 = z.infer<typeof externalSearchBridgeResponseSchema>;
