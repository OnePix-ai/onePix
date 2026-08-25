import {
  agentCapabilityCatalogSchema,
  agentContextScopeSchema,
  agentContextV2Schema,
  agentPlanRequestV2Schema,
  agentSkillMetadataSchema,
  agentToolMetadataSchema,
  MAX_AGENT_CONTEXT_BYTES,
  preflightSafeJsonValue,
  type AgentContextItemV1,
  type AgentContextScopeV1,
  type AgentContextV2,
  type AgentSkillMetadataV1,
  type AgentToolMetadataV1,
  type JsonPreflightOptions,
} from "@onepix/agent-contracts";
import {
  pipelineReferenceSchema,
  skillReferenceSchema,
} from "@onepix/domain";
import {
  MAX_MEMORY_QUERY_LIMIT,
  type MemoryScopeV1,
  type MemoryStore,
} from "@onepix/memory";
import {
  sha256Utf8,
  type DocumentStore,
  type RetrievalResultV1,
  type Retriever,
} from "@onepix/retrieval";
import type { SkillCatalogPort } from "@onepix/skills";
import type { ToolRegistry } from "@onepix/tools";
import { z } from "zod";

import { canonicalJson, canonicalSha256 } from "./canonical.js";

const MIN_AGENT_CONTEXT_BYTES = 512;
const DEFAULT_RETRIEVAL_LIMIT = 64;
const textEncoder = new TextEncoder();

const assemblyInputSafetyOptions: JsonPreflightOptions = {
  maxArrayItems: 4_096,
  maxDepth: 96,
  maxNodes: 65_536,
  maxObjectKeys: 2_048,
  maxSerializedBytes: 2 * 1_024 * 1_024,
  maxStringBytes: 512 * 1_024,
};

const contextAssemblyInputDataSchema = z
  .object({
    available_pipelines: z.array(pipelineReferenceSchema).max(64),
    capability_catalog: agentCapabilityCatalogSchema,
    max_context_bytes: z
      .number()
      .int()
      .min(MIN_AGENT_CONTEXT_BYTES)
      .max(MAX_AGENT_CONTEXT_BYTES),
    prompt_digest: z.string().regex(/^[a-f0-9]{64}$/u),
    request: agentPlanRequestV2Schema,
    retrieval_limit: z.number().int().min(1).max(MAX_MEMORY_QUERY_LIMIT).optional(),
    selected_skills: z.array(skillReferenceSchema).min(1).max(64),
    tool_metadata: z.array(agentToolMetadataSchema).max(256),
  })
  .strict()
  .superRefine((input, context) => {
    addUniqueReferenceIssues(input.available_pipelines, context, "available_pipelines");
    addUniqueReferenceIssues(input.selected_skills, context, "selected_skills");
    addUniqueReferenceIssues(input.tool_metadata, context, "tool_metadata");
  });

function addUniqueReferenceIssues(
  references: readonly { readonly id: string; readonly version: string }[],
  context: z.RefinementCtx,
  path: string,
): void {
  const seen = new Set<string>();
  for (const [index, reference] of references.entries()) {
    const key = `${reference.id}@${reference.version}`;
    if (seen.has(key)) {
      context.addIssue({
        code: "custom",
        message: `${path} contains a duplicate reference`,
        path: [path, index],
      });
    }
    seen.add(key);
  }
}

function parseAssemblyInput(value: unknown): ContextAssemblyInput {
  const snapshot = preflightSafeJsonValue(value, assemblyInputSafetyOptions);
  if (!snapshot.ok) {
    throw new Error("Invalid context assembly input");
  }
  const parsed = contextAssemblyInputDataSchema.safeParse(snapshot.value);
  if (!parsed.success) {
    throw new Error("Invalid context assembly input");
  }
  return parsed.data;
}

function referenceKey(reference: { readonly id: string; readonly version: string }): string {
  return `${reference.id}@${reference.version}`;
}

function memoryScope(scope: AgentContextScopeV1): MemoryScopeV1 {
  return `${scope.kind}:${scope.id}` as MemoryScopeV1;
}

function contextScope(scope: MemoryScopeV1): AgentContextScopeV1 {
  const separator = scope.indexOf(":");
  return agentContextScopeSchema.parse({
    id: scope.slice(separator + 1),
    kind: scope.slice(0, separator),
  });
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function deepFreeze<T>(value: T, visited = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object" || visited.has(value)) {
    return value;
  }
  visited.add(value);
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
    if ("value" in descriptor) {
      deepFreeze(descriptor.value, visited);
    }
  }
  return Object.freeze(value);
}

async function boundedStableId(prefix: string, identity: string): Promise<string> {
  const label = identity
    .toLowerCase()
    .replaceAll(/[^a-z0-9_-]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 64) || "item";
  return `${prefix}-${label}-${(await sha256Utf8(identity)).slice(0, 16)}`;
}

function delimitedRetrieval(result: RetrievalResultV1): string {
  return [
    `[UNTRUSTED_LOCAL_CONTEXT document="${result.document_id}" chunk="${result.chunk_id}"]`,
    result.content,
    "[/UNTRUSTED_LOCAL_CONTEXT]",
  ].join("\n");
}

interface RankedContextItem {
  readonly item: AgentContextItemV1;
  readonly retrieval: boolean;
  readonly score: number;
}

export interface ContextAssemblerDependencies {
  readonly documents: DocumentStore;
  readonly memory: MemoryStore;
  readonly retriever: Retriever;
  readonly skills: SkillCatalogPort;
  readonly tools: ToolRegistry;
}

export type ContextAssemblyInput = z.output<typeof contextAssemblyInputDataSchema>;

export interface AssembledAgentContextV2 {
  readonly context: AgentContextV2;
  readonly serialized_context: string;
}

export class ContextAssembler {
  readonly #dependencies: ContextAssemblerDependencies;

  constructor(dependencies: ContextAssemblerDependencies) {
    this.#dependencies = dependencies;
  }

  async assemble(rawInput: ContextAssemblyInput): Promise<AssembledAgentContextV2> {
    const input = parseAssemblyInput(rawInput);
    const pipelineKeys = new Set(input.available_pipelines.map(referenceKey));
    if (!pipelineKeys.has(referenceKey(input.request.pipeline))) {
      throw new Error("Requested pipeline is absent from the available pipeline snapshot");
    }

    const skillManifests = await this.#skillMetadata(input);
    const tools = this.#toolMetadata(input, skillManifests);
    const scopes = input.request.context_scopes.map(memoryScope);
    const items = scopes.length === 0
      ? []
      : [
          ...await this.#memoryItems(scopes),
          ...await this.#retrievalItems(
            input.request.goal,
            input.request.constraints,
            scopes,
            input.retrieval_limit ?? DEFAULT_RETRIEVAL_LIMIT,
          ),
        ];

    const availablePipelines = [...input.available_pipelines]
      .sort((left, right) => compareText(referenceKey(left), referenceKey(right)));
    const availableSkills = skillManifests
      .map(({ id, version }) => ({ id, version }))
      .sort((left, right) => compareText(referenceKey(left), referenceKey(right)));
    const skillSetDigest = await canonicalSha256(skillManifests);
    const registryDigest = await canonicalSha256({
      capability_catalog: input.capability_catalog,
      pipelines: availablePipelines,
      skills: availableSkills,
      tools,
    });

    const retained = [...items];
    for (;;) {
      const rawContext = {
        agent_session_id: input.request.agent_session_id,
        allocated_target_artifacts: input.request.target_artifacts,
        available_pipelines: availablePipelines,
        available_skills: availableSkills,
        available_tools: tools,
        capability_catalog: input.capability_catalog,
        context_digest: "0".repeat(64),
        context_items: retained
          .map(({ item }) => item)
          .sort((left, right) => compareText(left.stable_id, right.stable_id)),
        prompt_digest: input.prompt_digest,
        registry_digest: registryDigest,
        ...(input.request.resolved_model_policy === undefined
          ? {}
          : { resolved_model_policy: input.request.resolved_model_policy }),
        schema_version: 2 as const,
        skill_manifests: skillManifests,
        skill_set_digest: skillSetDigest,
      };
      const estimatedBytes = textEncoder.encode(canonicalJson(rawContext)).byteLength;
      if (estimatedBytes <= input.max_context_bytes) {
        const { context_digest: placeholderDigest, ...digestInput } = rawContext;
        void placeholderDigest;
        const contextDigest = await canonicalSha256(digestInput);
        const context = agentContextV2Schema.parse({
          ...rawContext,
          context_digest: contextDigest,
        });
        const serializedContext = canonicalJson(context);
        if (textEncoder.encode(serializedContext).byteLength > input.max_context_bytes) {
          throw new Error("Context budget changed during canonicalization");
        }
        return deepFreeze({ context, serialized_context: serializedContext });
      }

      const removable = retained
        .map((item, index) => ({ ...item, index }))
        .filter(({ retrieval }) => retrieval)
        .sort((left, right) => left.score - right.score || compareText(right.item.stable_id, left.item.stable_id))[0];
      if (removable === undefined) {
        throw new Error("Context budget is too small for required non-retrieval context");
      }
      retained.splice(removable.index, 1);
    }
  }

  async #skillMetadata(input: ContextAssemblyInput): Promise<readonly AgentSkillMetadataV1[]> {
    const resolved = input.selected_skills.map((reference) => {
      const manifest = this.#dependencies.skills.resolve(reference);
      if (manifest === undefined) {
        throw new Error(`Selected Skill is absent from the registry: ${referenceKey(reference)}`);
      }
      return { manifest, reference };
    });
    const manifests: AgentSkillMetadataV1[] = [];
    for (const { manifest } of resolved) {
      manifests.push(agentSkillMetadataSchema.parse({
        allowed_tools: manifest.allowed_tools,
        ...(manifest.execution === undefined ? {} : { execution: manifest.execution }),
        id: manifest.id,
        input_schema_digest: await canonicalSha256(manifest.input_schema),
        instructions: manifest.instructions,
        output_schema_digest: await canonicalSha256(manifest.output_schema),
        ...(manifest.plan_template === undefined || manifest.plan_template.length === 0
          ? {}
          : { plan_template: manifest.plan_template }),
        retrieval_scopes: manifest.retrieval_scopes ?? [],
        version: manifest.version,
      }));
    }
    return deepFreeze(manifests.sort((left, right) => compareText(referenceKey(left), referenceKey(right))));
  }

  #toolMetadata(
    input: ContextAssemblyInput,
    skills: readonly AgentSkillMetadataV1[],
  ): readonly AgentToolMetadataV1[] {
    const metadata = new Map(input.tool_metadata.map((tool) => [referenceKey(tool), tool]));
    const allowedKeys = new Set(skills.flatMap((skill) => skill.allowed_tools.map(referenceKey)));
    const selected: AgentToolMetadataV1[] = [];
    for (const key of [...allowedKeys].sort(compareText)) {
      const candidate = metadata.get(key);
      if (candidate === undefined) {
        throw new Error(`Selected Skill Tool metadata is absent: ${key}`);
      }
      const registered = this.#dependencies.tools.resolve({
        id: candidate.id,
        version: candidate.version,
      });
      if (registered === undefined) {
        throw new Error(`Selected Tool is absent from the registry: ${key}`);
      }
      if (
        registered.approval !== candidate.approval ||
        registered.idempotency !== candidate.idempotency ||
        registered.sideEffect !== candidate.side_effect
      ) {
        throw new Error(`Selected Tool metadata does not match the registry: ${key}`);
      }
      selected.push(candidate);
    }
    return deepFreeze(selected);
  }

  async #memoryItems(scopes: readonly MemoryScopeV1[]): Promise<readonly RankedContextItem[]> {
    const entries = await this.#dependencies.memory.list({
      limit: MAX_MEMORY_QUERY_LIMIT,
      scopes,
    });
    const items: RankedContextItem[] = [];
    for (const entry of entries) {
      const content = canonicalJson(entry.value);
      items.push({
        item: {
          content,
          content_digest: await sha256Utf8(content),
          scope: contextScope(entry.scope),
          stable_id: await boundedStableId("memory", entry.id),
          truncated: false,
        },
        retrieval: false,
        score: Number.POSITIVE_INFINITY,
      });
    }
    return items;
  }

  async #retrievalItems(
    goal: string,
    constraints: unknown,
    scopes: readonly MemoryScopeV1[],
    limit: number,
  ): Promise<readonly RankedContextItem[]> {
    const results = await this.#dependencies.retriever.retrieve({
      limit,
      query: `${goal}\n${canonicalJson(constraints)}`,
      scopes,
    });
    const selectedScopes = new Set(scopes);
    const items: RankedContextItem[] = [];
    for (const result of results) {
      if (!Number.isFinite(result.score) || result.score < 0 || !selectedScopes.has(result.scope)) {
        throw new Error("Retrieval result is outside the selected context snapshot");
      }
      const document = await this.#dependencies.documents.get(result.chunk_id);
      if (
        document === undefined ||
        document.id !== result.chunk_id ||
        (document.document_id ?? document.id) !== result.document_id ||
        (document.display_label ?? document.document_id ?? document.id) !== result.display_label ||
        document.scope !== result.scope ||
        document.content !== result.content ||
        document.content_sha256 !== result.content_sha256 ||
        await sha256Utf8(result.content) !== result.content_sha256
      ) {
        throw new Error("Retrieval result does not match the Document store");
      }
      const scope = contextScope(result.scope);
      const content = delimitedRetrieval(result);
      const stableIdentity = `${result.document_id}.${result.chunk_id}`;
      items.push({
        item: {
          citation: {
            chunk_id: result.chunk_id,
            content_digest: result.content_sha256,
            display_label: result.display_label,
            document_id: result.document_id,
            scope,
          },
          content,
          content_digest: await sha256Utf8(content),
          scope,
          stable_id: await boundedStableId("retrieval", stableIdentity),
          truncated: false,
        },
        retrieval: true,
        score: result.score,
      });
    }
    return items;
  }
}
