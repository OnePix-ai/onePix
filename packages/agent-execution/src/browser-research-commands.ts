import {
  browserCloseRequestSchema,
  browserCloseResultSchema,
  browserFindRequestSchema,
  browserFindResultSchema,
  browserFollowRequestSchema,
  browserOpenRequestSchema,
  browserPageSnapshotSchema,
  browserReadRequestSchema,
  type BrowserResearchPort,
} from "@onepix/research";

import type {
  AgentCommandDefinition,
  AgentCommandExecutionContext,
} from "./command-registry.js";

export function createBrowserResearchCommandDefinitions(
  browser: BrowserResearchPort,
): readonly AgentCommandDefinition<unknown, unknown>[] {
  return Object.freeze([
    Object.freeze({
      approval: "always" as const,
      description: "Open one canonical public HTTPS page in an isolated onePix research session.",
      async execute(input: unknown, context: AgentCommandExecutionContext) {
        return browser.open(browserOpenRequestSchema.parse(input), context.signal);
      },
      id: "browser.open",
      idempotency: "safe" as const,
      inputSchema: browserOpenRequestSchema,
      outputSchema: browserPageSnapshotSchema,
      sideEffect: "external-cost" as const,
      version: "1.0.0" as const,
    }),
    Object.freeze({
      approval: "never" as const,
      description: "Read a bounded sanitized snapshot from an admitted research page capability.",
      async execute(input: unknown, context: AgentCommandExecutionContext) {
        return browser.read(browserReadRequestSchema.parse(input), context.signal);
      },
      id: "browser.read",
      idempotency: "safe" as const,
      inputSchema: browserReadRequestSchema,
      outputSchema: browserPageSnapshotSchema,
      sideEffect: "local-read" as const,
      version: "1.0.0" as const,
    }),
    Object.freeze({
      approval: "never" as const,
      description: "Find bounded text excerpts in an admitted sanitized research snapshot.",
      async execute(input: unknown, context: AgentCommandExecutionContext) {
        return browser.find(browserFindRequestSchema.parse(input), context.signal);
      },
      id: "browser.find",
      idempotency: "safe" as const,
      inputSchema: browserFindRequestSchema,
      outputSchema: browserFindResultSchema,
      sideEffect: "local-read" as const,
      version: "1.0.0" as const,
    }),
    Object.freeze({
      approval: "always" as const,
      description: "Follow one admitted link capability in the same isolated research page.",
      async execute(input: unknown, context: AgentCommandExecutionContext) {
        return browser.follow(browserFollowRequestSchema.parse(input), context.signal);
      },
      id: "browser.follow",
      idempotency: "safe" as const,
      inputSchema: browserFollowRequestSchema,
      outputSchema: browserPageSnapshotSchema,
      sideEffect: "external-cost" as const,
      version: "1.0.0" as const,
    }),
    Object.freeze({
      approval: "never" as const,
      description: "Close one admitted isolated research page capability.",
      async execute(input: unknown, context: AgentCommandExecutionContext) {
        return browser.close(browserCloseRequestSchema.parse(input), context.signal);
      },
      id: "browser.close",
      idempotency: "safe" as const,
      inputSchema: browserCloseRequestSchema,
      outputSchema: browserCloseResultSchema,
      sideEffect: "none" as const,
      version: "1.0.0" as const,
    }),
  ] satisfies readonly AgentCommandDefinition<unknown, unknown>[]);
}
