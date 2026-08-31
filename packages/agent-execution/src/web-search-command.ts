import {
  webSearchRequestSchema,
  webSearchResultPageSchema,
  type WebSearchPort,
} from "@onepix/research";

import type {
  AgentCommandDefinition,
  AgentCommandExecutionContext,
} from "./command-registry.js";

export function createWebSearchCommandDefinition(
  search: WebSearchPort,
): AgentCommandDefinition<unknown, unknown> {
  return Object.freeze({
    approval: "always",
    description: "Search public web sources through the admitted onePix search provider.",
    async execute(input: unknown, context: AgentCommandExecutionContext) {
      return search.search(webSearchRequestSchema.parse(input), context.signal);
    },
    id: "web.search",
    idempotency: "safe",
    inputSchema: webSearchRequestSchema,
    outputSchema: webSearchResultPageSchema,
    sideEffect: "external-cost",
    version: "1.0.0",
  });
}
