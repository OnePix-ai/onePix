import { z } from "zod";

import { utilityCommandSchema, type UtilityCommand } from "@onepix/contracts";

const browserBridgeCommandRequestIdSchema = z.string()
  .regex(/^browser_bridge_[a-z0-9]{26}$/u);

export const browserResearchBridgeCommandSchema = z.object({
  request_id: browserBridgeCommandRequestIdSchema,
  schema_version: z.literal(1),
  timestamp: z.iso.datetime({ offset: true }),
  type: z.literal("browser.research.bridge"),
}).strict();

export type BrowserResearchBridgeCommand = Extract<
  UtilityCommand,
  { type: "browser.research.bridge" }
>;

type PortListener = (...args: unknown[]) => void;

export interface BrowserResearchMessagePort {
  close(): void;
  off(event: "close" | "message", listener: PortListener): void;
  on(event: "close" | "message", listener: PortListener): void;
  postMessage(message: unknown): void;
  start(): void;
}

export function createBrowserResearchBridgeCommand(
  requestId: string,
  clock: { now(): Date },
): BrowserResearchBridgeCommand {
  const command = browserResearchBridgeCommandSchema.parse({
    request_id: requestId,
    schema_version: 1,
    timestamp: clock.now().toISOString(),
    type: "browser.research.bridge",
  });
  return utilityCommandSchema.parse(command) as BrowserResearchBridgeCommand;
}
