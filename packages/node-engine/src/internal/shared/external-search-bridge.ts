import { utilityCommandSchema, type UtilityCommand } from "@onepix/contracts";
import { z } from "zod";

export const externalSearchBridgeCommandSchema = z.object({
  request_id: z.string().regex(/^search_bridge_[a-z0-9]{26}$/u),
  schema_version: z.literal(1),
  timestamp: z.iso.datetime({ offset: true }),
  type: z.literal("external.search.bridge"),
}).strict();

export type ExternalSearchBridgeCommand = Extract<
  UtilityCommand,
  { type: "external.search.bridge" }
>;

type PortListener = (...args: unknown[]) => void;
export interface ExternalSearchMessagePort {
  close(): void;
  off(event: "close" | "message", listener: PortListener): void;
  on(event: "close" | "message", listener: PortListener): void;
  postMessage(message: unknown): void;
  start(): void;
}

export function createExternalSearchBridgeCommand(
  requestId: string,
  clock: { now(): Date },
): ExternalSearchBridgeCommand {
  return utilityCommandSchema.parse(externalSearchBridgeCommandSchema.parse({
    request_id: requestId,
    schema_version: 1,
    timestamp: clock.now().toISOString(),
    type: "external.search.bridge",
  })) as ExternalSearchBridgeCommand;
}
