import { Agent, Runner, type JsonSchemaDefinition } from "@openai/agents";
import {
  renderStyleAgentCatalogSnapshotSchema,
  renderStyleAgentProposalSchema,
  renderStyleAgentRequestSchema,
  type RenderStyleAgentCatalogSnapshotV2,
  type RenderStyleAgentProposalV2,
  type RenderStyleAgentRequestV2,
} from "@onepix/agent-contracts";
import { z } from "zod";

import { OnePixAgentsModelProvider } from "./model-bridge.js";

export type RenderStyleAgentAdapterErrorCode =
  | "invalid_model_output"
  | "invalid_request"
  | "proposal_failed"
  | "stale_catalog";

export class RenderStyleAgentAdapterError extends Error {
  readonly code: RenderStyleAgentAdapterErrorCode;
  constructor(code: RenderStyleAgentAdapterErrorCode) {
    super("Agent render style proposal failed");
    this.code = code;
    this.name = "RenderStyleAgentAdapterError";
  }
}

export interface OpenAiAgentsRenderStyleAdapterConfig {
  readonly model_id: string;
  readonly model_provider: OnePixAgentsModelProvider;
}

const boundedText = (maximum: number, minimum = 0) => ({
  maxLength: maximum,
  minLength: minimum,
  type: "string",
} as const);
const bundleSchema = {
  additionalProperties: false,
  properties: {
    digest: { pattern: "^[0-9a-f]{64}$", type: "string" },
    id: boundedText(256, 1),
    version: boundedText(64, 1),
  },
  required: ["digest", "id", "version"],
  type: "object",
} as const;
const intentSchema = {
  additionalProperties: false,
  properties: {
    content_focus: { enum: ["visual", "balanced", "text"], type: "string" },
    moods: {
      items: {
        enum: [
          "calm", "energetic", "editorial", "natural", "playful",
          "premium", "technical", "warm", "bold", "minimal",
        ],
        type: "string",
      },
      maxItems: 4,
      type: "array",
      uniqueItems: true,
    },
    use_cases: {
      items: boundedText(48, 1),
      maxItems: 8,
      type: "array",
      uniqueItems: true,
    },
  },
  required: ["content_focus", "moods", "use_cases"],
  type: "object",
} as const;
const colorSchema = { pattern: "^#[0-9A-F]{6}$", type: "string" } as const;
const specSchema = {
  additionalProperties: false,
  properties: {
    colors: {
      additionalProperties: false,
      properties: {
        accent: colorSchema,
        ink: colorSchema,
        muted: colorSchema,
        surface: colorSchema,
      },
      required: ["accent", "ink", "muted", "surface"],
      type: "object",
    },
    composition: {
      additionalProperties: false,
      properties: {
        density: { enum: ["compact", "balanced", "spacious"], type: "string" },
        text_align: { enum: ["left", "center", "right"], type: "string" },
      },
      required: ["density", "text_align"],
      type: "object",
    },
    media: {
      additionalProperties: false,
      properties: {
        corner_radius_px: { maximum: 64, minimum: 0, type: "integer" },
        fit: { enum: ["cover", "contain"], type: "string" },
        position: { enum: ["center", "top", "bottom"], type: "string" },
      },
      required: ["corner_radius_px", "fit", "position"],
      type: "object",
    },
    typography: {
      additionalProperties: false,
      properties: {
        body_line_height: { maximum: 2, minimum: 1.1, type: "number" },
        body_size_px: { maximum: 48, minimum: 18, type: "integer" },
        letter_spacing_em: { maximum: 0.12, minimum: -0.04, type: "number" },
        title_line_height: { maximum: 1.5, minimum: 0.9, type: "number" },
        title_size_px: { maximum: 160, minimum: 24, type: "integer" },
        title_weight: {
          enum: [300, 350, 400, 450, 500, 550, 600, 650, 700, 750, 800, 850, 900],
          type: "integer",
        },
      },
      required: [
        "body_line_height", "body_size_px", "letter_spacing_em",
        "title_line_height", "title_size_px", "title_weight",
      ],
      type: "object",
    },
  },
  required: ["colors", "composition", "media", "typography"],
  type: "object",
} as const;
const createInputSchema = {
  additionalProperties: false,
  properties: {
    base_bundle: bundleSchema,
    description: boundedText(500),
    display_name: boundedText(128, 1),
    intent: intentSchema,
    spec: specSchema,
  },
  required: ["base_bundle", "description", "display_name", "intent", "spec"],
  type: "object",
} as const;
const updateInputSchema = {
  additionalProperties: false,
  properties: {
    description: boundedText(500),
    display_name: boundedText(128, 1),
    expected_revision: { minimum: 0, type: "integer" },
    intent: intentSchema,
    render_style_id: {
      pattern: "^render_style_[a-z0-9]{26}$",
      type: "string",
    },
    spec: specSchema,
  },
  required: [
    "description", "display_name", "expected_revision", "intent",
    "render_style_id", "spec",
  ],
  type: "object",
} as const;
const removeInputSchema = {
  additionalProperties: false,
  properties: {
    expected_revision: { minimum: 0, type: "integer" },
    render_style_id: {
      pattern: "^render_style_[a-z0-9]{26}$",
      type: "string",
    },
  },
  required: ["expected_revision", "render_style_id"],
  type: "object",
} as const;
const explanation = boundedText(1_000, 1);
const matchSchema = {
  anyOf: [
    {
      additionalProperties: false,
      properties: {
        bundle: bundleSchema,
        kind: { const: "system", type: "string" },
      },
      required: ["bundle", "kind"],
      type: "object",
    },
    {
      additionalProperties: false,
      properties: {
        kind: { const: "custom", type: "string" },
        render_style_id: {
          pattern: "^render_style_[a-z0-9]{26}$",
          type: "string",
        },
      },
      required: ["kind", "render_style_id"],
      type: "object",
    },
  ],
} as const;
const proposalOutputSchema: JsonSchemaDefinition = {
  name: "onepix_render_style_proposal_v2",
  schema: ({
    additionalProperties: false,
    properties: {
      explanation,
      input: {
        anyOf: [createInputSchema, updateInputSchema, removeInputSchema, { type: "null" }],
      },
      kind: { enum: ["query", "create", "update", "remove"], type: "string" },
      matches: { items: matchSchema, maxItems: 50, type: "array" },
    },
    required: ["explanation", "input", "kind", "matches"],
    type: "object",
  } as unknown as JsonSchemaDefinition["schema"]),
  strict: true,
  type: "json_schema",
};
const proposalEnvelopeSchema = z.object({
  explanation: z.string().min(1).max(1_000),
  input: z.union([z.null(), z.object({}).passthrough()]),
  kind: z.enum(["query", "create", "update", "remove"]),
  matches: z.array(z.unknown()).max(50),
}).strict();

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
    rawRequest: RenderStyleAgentRequestV2,
    rawSnapshot: RenderStyleAgentCatalogSnapshotV2,
    options: { readonly signal: AbortSignal },
  ): Promise<RenderStyleAgentProposalV2> {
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
      const proposal = normalizeProposal(result.finalOutput);
      assertTrusted(proposal, snapshot.data);
      return proposal;
    } catch (error) {
      if (isAbortError(error) || error instanceof RenderStyleAgentAdapterError) throw error;
      throw new RenderStyleAgentAdapterError("proposal_failed");
    }
  }
}

function instructions(snapshot: RenderStyleAgentCatalogSnapshotV2): string {
  return [
    "You are the onePix render style proposal adapter.",
    "Return exactly one JSON proposal: query, create, update, or remove.",
    "Always return the root fields kind, explanation, input, and matches.",
    "For query, input must be null. For create, update, or remove, matches must be an empty array.",
    "You have no Tools, handoffs, sessions, MCP servers, filesystem, network, storage, or mutation authority.",
    "Use exact bundle identities, render_style_id values, and revisions from the trusted snapshot.",
    "For create, choose exactly one built-in base bundle. For update or remove, copy the current expected_revision.",
    "Create and update proposals must include complete bounded spec and intent objects.",
    "Do not emit CSS, HTML, JavaScript, URLs, paths, assets, or unknown visual keys.",
    `[TRUSTED_RENDER_STYLE_CATALOG]\n${JSON.stringify(snapshot)}\n[/TRUSTED_RENDER_STYLE_CATALOG]`,
  ].join("\n\n");
}

function normalizeProposal(raw: unknown): RenderStyleAgentProposalV2 {
  const envelope = proposalEnvelopeSchema.safeParse(raw);
  if (!envelope.success) {
    throw new RenderStyleAgentAdapterError("invalid_model_output");
  }
  const candidate = envelope.data.kind === "query"
    ? envelope.data.input === null
      ? {
          explanation: envelope.data.explanation,
          kind: envelope.data.kind,
          matches: envelope.data.matches,
        }
      : undefined
    : envelope.data.input !== null && envelope.data.matches.length === 0
      ? {
          explanation: envelope.data.explanation,
          input: envelope.data.input,
          kind: envelope.data.kind,
        }
      : undefined;
  const proposal = renderStyleAgentProposalSchema.safeParse(candidate);
  if (!proposal.success) {
    throw new RenderStyleAgentAdapterError("invalid_model_output");
  }
  return proposal.data;
}

function assertTrusted(
  proposal: RenderStyleAgentProposalV2,
  snapshot: RenderStyleAgentCatalogSnapshotV2,
): void {
  if (proposal.kind === "create") {
    if (!snapshot.builtins.some(({ bundle }) => sameBundle(bundle, proposal.input.base_bundle))) {
      throw new RenderStyleAgentAdapterError("stale_catalog");
    }
    return;
  }
  if (proposal.kind === "query") {
    const customIds = new Set(snapshot.managed.map(({ record }) => record.render_style_id));
    if (proposal.matches.some((match) => match.kind === "system"
      ? !snapshot.builtins.some(({ bundle }) => sameBundle(bundle, match.bundle))
      : !customIds.has(match.render_style_id))) {
      throw new RenderStyleAgentAdapterError("stale_catalog");
    }
    return;
  }
  const current = snapshot.managed.find(({ record }) =>
    record.render_style_id === proposal.input.render_style_id
  )?.record;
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
