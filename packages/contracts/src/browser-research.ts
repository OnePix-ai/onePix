import { creatorResearchBridgeInputSchema, creatorResearchResultSchema } from "./creator-research.js";
import {
  browserCloseRequestSchema,
  browserCloseResultSchema,
  browserFindRequestSchema,
  browserFindResultSchema,
  browserFollowRequestSchema,
  browserOpenRequestSchema,
  browserPageSnapshotSchema,
  browserReadRequestSchema,
} from "@onepix/research";
import { z } from "zod";

export const browserResearchRequestIdSchema = z.string()
  .regex(/^browser_[a-f0-9]{32}$/u);

export const browserResearchBridgeRequestSchema = z.object({
  operation: z.discriminatedUnion("type", [
    z.object({request:creatorResearchBridgeInputSchema,type:z.literal("creator")}).strict(),
    z.object({ request: browserOpenRequestSchema, type: z.literal("open") }).strict(),
    z.object({ request: browserReadRequestSchema, type: z.literal("read") }).strict(),
    z.object({ request: browserFindRequestSchema, type: z.literal("find") }).strict(),
    z.object({ request: browserFollowRequestSchema, type: z.literal("follow") }).strict(),
    z.object({ request: browserCloseRequestSchema, type: z.literal("close") }).strict(),
  ]),
  request_id: browserResearchRequestIdSchema,
  sequence: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  schema_version: z.literal(1),
}).strict();

export const browserResearchBridgeCancelSchema = z.object({
  request_id: browserResearchRequestIdSchema,
  sequence: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  schema_version: z.literal(1),
  type: z.literal("cancel"),
}).strict();

export const browserResearchBridgeMessageSchema = z.union([
  browserResearchBridgeRequestSchema,
  browserResearchBridgeCancelSchema,
]);

const responseEnvelope = {
  request_id: browserResearchRequestIdSchema,
  sequence: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  schema_version: z.literal(1),
} as const;

export const browserResearchBridgeResponseSchema = z.union([
  ...z.discriminatedUnion("operation", [
    z.object({...responseEnvelope,operation:z.literal("creator"),result:creatorResearchResultSchema,status:z.literal("completed")}).strict(),
    z.object({
      ...responseEnvelope,
      operation: z.literal("open"),
      result: browserPageSnapshotSchema,
      status: z.literal("completed"),
    }).strict(),
    z.object({
      ...responseEnvelope,
      operation: z.literal("read"),
      result: browserPageSnapshotSchema,
      status: z.literal("completed"),
    }).strict(),
    z.object({
      ...responseEnvelope,
      operation: z.literal("find"),
      result: browserFindResultSchema,
      status: z.literal("completed"),
    }).strict(),
    z.object({
      ...responseEnvelope,
      operation: z.literal("follow"),
      result: browserPageSnapshotSchema,
      status: z.literal("completed"),
    }).strict(),
    z.object({
      ...responseEnvelope,
      operation: z.literal("close"),
      result: browserCloseResultSchema,
      status: z.literal("completed"),
    }).strict(),
  ]).options,
  z.object({
    ...responseEnvelope,
    error: z.object({
      code: z.enum([
        "cancelled",
        "extraction_failed",
        "page_limit",
        "page_not_found",
        "timeout",
        "unavailable",
        "unsafe_url",
      ]),
      message: z.literal("Browser research operation failed"),
    }).strict(),
    status: z.literal("failed"),
  }).strict(),
]);

export type BrowserResearchBridgeRequestV1 = z.infer<
  typeof browserResearchBridgeRequestSchema
>;
export type BrowserResearchBridgeMessageV1 = z.infer<
  typeof browserResearchBridgeMessageSchema
>;
export type BrowserResearchBridgeResponseV1 = z.infer<
  typeof browserResearchBridgeResponseSchema
>;
