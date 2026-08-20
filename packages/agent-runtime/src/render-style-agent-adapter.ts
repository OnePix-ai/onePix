import { Agent, Runner, type JsonSchemaDefinition } from "@openai/agents";
import {
  renderStyleAgentCatalogSnapshotSchema,
  renderStyleAgentProposalSchema,
  renderStyleAgentRequestSchema,
  type RenderStyleAgentCatalogSnapshotV1,
  type RenderStyleAgentProposalV1,
  type RenderStyleAgentRequestV1,
} from "@onepix/agent-contracts";

import { OnePixAgentsModelProvider } from "./model-bridge.js";

export type RenderStyleAgentAdapterErrorCode =
  | "invalid_model_output"
  | "invalid_request"
  | "proposal_failed"
  | "stale_catalog";

export class RenderStyleAgentAdapterError extends Error {
  constructor(readonly code: RenderStyleAgentAdapterErrorCode) {
    super("Agent render style proposal failed");
    this.name = "RenderStyleAgentAdapterError";
  }
}

export interface OpenAiAgentsRenderStyleAdapterConfig {
  readonly model_id: string;
  readonly model_provider: OnePixAgentsModelProvider;
}

const proposalOutputSchema: JsonSchemaDefinition = {
  name: "onepix_render_style_proposal_v1",
  schema: {
    additionalProperties: false,
    properties: {
      explanation: { type: "string" },
      input: { type: "object" },
      kind: { enum: ["query", "create", "update", "remove"], type: "string" },
      render_style_ids: { items: { type: "string" }, type: "array" },
    },
    required: ["explanation", "kind"],
    type: "object",
  },
  strict: false,
  type: "json_schema",
};

export class OpenAiAgentsRenderStyleAdapter {
  readonly #modelId: string;
  readonly #modelProvider: OnePixAgentsModelProvider;

  constructor(config: OpenAiAgentsRenderStyleAdapterConfig) {
    if (
      typeof config?.model_id !== "string" ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/u.test(config.model_id) ||
      !(config.model_provider instanceof OnePixAgentsModelProvider)
    ) throw new TypeError("Invalid render style Agent adapter config");
    config.model_provider.getModel(config.model_id);
    this.#modelId = config.model_id;
    this.#modelProvider = config.model_provider;
  }

  async propose(
    rawRequest: RenderStyleAgentRequestV1,
    rawSnapshot: RenderStyleAgentCatalogSnapshotV1,
    options: { readonly signal: AbortSignal },
  ): Promise<RenderStyleAgentProposalV1> {
    if (options.signal.aborted) throw abortError();
    const request = renderStyleAgentRequestSchema.safeParse(rawRequest);
    const snapshot = renderStyleAgentCatalogSnapshotSchema.safeParse(rawSnapshot);
    if (!request.success || !snapshot.success) {
      throw new RenderStyleAgentAdapterError("invalid_request");
    }
    try {
      const model = this.#modelProvider.getModel(this.#modelId);
      const agent = new Agent({
        handoffs: [],
        inputGuardrails: [],
        instructions: instructions(snapshot.data),
        mcpServers: [],
        model,
        modelSettings: {
          parallelToolCalls: false,
          store: false,
          temperature: 0,
          toolChoice: "none",
        },
        name: "onePix render style proposal adapter",
        outputGuardrails: [],
        outputType: proposalOutputSchema,
        tools: [],
      });
      const runner = new Runner({
        modelProvider: this.#modelProvider,
        traceIncludeSensitiveData: false,
        tracingDisabled: true,
      });
      const result = await runner.run(
        agent,
        `[USER_INSTRUCTION]\n${request.data.instruction}\n[/USER_INSTRUCTION]`,
        { maxTurns: 1, signal: options.signal },
      );
      if (options.signal.aborted) throw abortError();
      const proposal = renderStyleAgentProposalSchema.safeParse(result.finalOutput);
      if (!proposal.success) {
        throw new RenderStyleAgentAdapterError("invalid_model_output");
      }
      assertTrusted(proposal.data, snapshot.data);
      return proposal.data;
    } catch (error) {
      if (isAbortError(error) || error instanceof RenderStyleAgentAdapterError) throw error;
      throw new RenderStyleAgentAdapterError("proposal_failed");
    }
  }
}

function instructions(snapshot: RenderStyleAgentCatalogSnapshotV1): string {
  return [
    "You are the onePix render style proposal adapter.",
    "Return exactly one JSON proposal: query, create, update, or remove.",
    "You have no Tools, handoffs, sessions, MCP servers, filesystem, network, storage, or mutation authority.",
    "Use exact bundle identities, render_style_id values, and revisions from the trusted snapshot.",
    "For create, choose exactly one built-in base bundle. For update or remove, copy the current expected_revision.",
    "Do not emit CSS, HTML, JavaScript, URLs, paths, assets, or unknown token keys.",
    `[TRUSTED_RENDER_STYLE_CATALOG]\n${JSON.stringify(snapshot)}\n[/TRUSTED_RENDER_STYLE_CATALOG]`,
  ].join("\n\n");
}

function assertTrusted(
  proposal: RenderStyleAgentProposalV1,
  snapshot: RenderStyleAgentCatalogSnapshotV1,
): void {
  if (proposal.kind === "create") {
    if (!snapshot.builtins.some(({ bundle }) => sameBundle(bundle, proposal.input.base_bundle))) {
      throw new RenderStyleAgentAdapterError("stale_catalog");
    }
    return;
  }
  if (proposal.kind === "query") {
    const ids = new Set(snapshot.managed.map(({ render_style_id }) => render_style_id));
    if (proposal.render_style_ids.some((id) => !ids.has(id))) {
      throw new RenderStyleAgentAdapterError("stale_catalog");
    }
    return;
  }
  const current = snapshot.managed.find(({ render_style_id }) =>
    render_style_id === proposal.input.render_style_id
  );
  if (current === undefined || current.revision !== proposal.input.expected_revision) {
    throw new RenderStyleAgentAdapterError("stale_catalog");
  }
}

function sameBundle(
  left: { readonly digest: string; readonly id: string; readonly version: string },
  right: { readonly digest: string; readonly id: string; readonly version: string },
): boolean {
  return left.digest === right.digest && left.id === right.id && left.version === right.version;
}

function abortError(): DOMException {
  return new DOMException("The Agent render style request was aborted", "AbortError");
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}
