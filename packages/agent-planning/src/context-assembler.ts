import { sharedResourceContextPointer } from "./shared-resource-context.js";
import {creationFileContextsSchema} from "@onepix/agent-contracts";
import {creationAnalysisScopeSchema} from "@onepix/domain";
import {
  agentCitationSchema,
  agentKnowledgeQueryReportSchema,
  agentPlanningMethodProjectionSchema,
  agentPlanningResearchOwnerSchema,
  planningSkillSelectionSchema,
  type AgentKnowledgeQueryReportV1,
  parseCreationAppliedResources, creationAppliedResourceProof, creationResourceContextIssuesSchema, type CreationResourceContextIssue,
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
  type AgentCitationV1,
  type AgentPublicErrorV1,
  type AgentSkillReferenceV1,
  type AgentSkillMetadataV1,
  type AgentToolMetadataV1,
  type JsonPreflightOptions,
} from "@onepix/agent-contracts";
import {
  resourceCatalogPageSchema, creationResourceSourcePageSchema,
  pipelineReferenceSchema,
  skillReferenceSchema,
} from "@onepix/domain";
import {
  MAX_MEMORY_QUERY_LIMIT,
  type MemoryScopeV1,
  type MemoryStore,
} from "@onepix/memory";
import {
  admittedRetrievalChunksSchema,
  sha256Utf8,
  type DocumentStore,
  type RetrievalResultV1,
  type Retriever,
} from "@onepix/retrieval";
import type {
  ResolvedSkillV2,
  SkillCatalogPort,
  SkillManifestV1,
} from "@onepix/skills";
import type { ToolRegistry } from "@onepix/tools";
import { z } from "zod";

import { canonicalJson, canonicalSha256 } from "./canonical.js";
import {
  agentActivityId,
  recordAgentActivity,
  type AgentActivityRecordInput,
  type AgentActivitySink,
} from "./activity.js";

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
    admitted_chunks: admittedRetrievalChunksSchema.optional(),
    selected_skills: z.array(skillReferenceSchema).min(1).max(64),
    resource_directory:resourceCatalogPageSchema.refine(page=>page.items.length<=16,"Resource directory exceeds 16 items").optional(),
    source_guidance:z.array(creationResourceSourcePageSchema).max(32).optional(),
    file_context:creationFileContextsSchema.optional(),
    source_citations:z.array(agentCitationSchema.refine(citation=>"kind" in citation)).max(64).optional(),
    source_guidance_issues:creationResourceContextIssuesSchema.optional(),
    knowledge_query: agentKnowledgeQueryReportSchema.optional(),
    planning_methods: z.array(agentPlanningMethodProjectionSchema).max(64).optional(),
    planning_skill_selection: planningSkillSelectionSchema.optional(),
    planning_research_owner: agentPlanningResearchOwnerSchema.optional(),
    analysis_scope:creationAnalysisScopeSchema.optional(),
    owned_skill_metadata: z.array(agentSkillMetadataSchema).max(64).optional(),
    tool_metadata: z.array(agentToolMetadataSchema).max(256),
  })
  .strict()
  .superRefine((input, context) => {
    addUniqueReferenceIssues(input.available_pipelines, context, "available_pipelines");
    addUniqueReferenceIssues(input.selected_skills, context, "selected_skills");
    addUniqueReferenceIssues(input.tool_metadata, context, "tool_metadata");
    if (input.knowledge_query) {
      const suppliedCount = (input.source_citations ?? []).filter(
        citation => "kind" in citation && citation.proof.kind === "indexed_excerpt",
      ).length;
      if (input.knowledge_query.supplied_count !== suppliedCount) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["knowledge_query", "supplied_count"],
          message: "Query coverage must match the supplied indexed citations",
        });
      }
    }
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
  readonly automatic?: boolean;
  readonly score: number;
}

export interface ContextAssemblerDependencies {
  readonly activities?: AgentActivitySink | undefined;
  readonly documents: DocumentStore;
  readonly memory: MemoryStore;
  readonly retriever: Retriever;
  readonly skills: SkillCatalogPort;
  readonly tools: ToolRegistry;
}

export type ContextAssemblyInput = z.output<typeof contextAssemblyInputDataSchema>;

export interface AssembledAgentContextV2 {
  readonly context: AgentContextV2;
  readonly report: AgentContextAssemblyReportV1;
  readonly serialized_context: string;
}

export interface AgentContextAssemblyReportV1 {
  readonly source_guidance?:{readonly proofs:readonly import("@onepix/domain").CreationResourceSourceProof[];readonly issues:readonly CreationResourceContextIssue[];readonly digest:string};
  readonly knowledge: {
    readonly query?: AgentKnowledgeQueryReportV1;
    readonly citations: readonly AgentCitationV1[];
    readonly retained_count: number;
    readonly retrieved_count: number;
  };
  readonly memory: {
    readonly item_count: number;
    readonly scopes: readonly AgentContextScopeV1[];
  };
  readonly skills: readonly AgentSkillReferenceV1[];
  readonly tools: readonly {
    readonly id: string;
    readonly version: string;
  }[];
}

export class ContextAssembler {
  readonly #dependencies: ContextAssemblerDependencies;

  constructor(dependencies: ContextAssemblerDependencies) {
    this.#dependencies = dependencies;
  }

  async assemble(rawInput: ContextAssemblyInput): Promise<AssembledAgentContextV2> {
    const input = parseAssemblyInput(rawInput);
    const guidanceIssues=input.source_guidance_issues??[];
    const guidance=input.source_guidance===undefined?undefined:parseCreationAppliedResources(input.source_guidance);
    const pipelineKeys = new Set(input.available_pipelines.map(referenceKey));
    if (!pipelineKeys.has(referenceKey(input.request.pipeline))) {
      throw new Error("Requested pipeline is absent from the available pipeline snapshot");
    }

    const agentSessionId = input.request.agent_session_id;
    const openActivities = new Map<AgentActivityRecordInput["kind"], string>();
    const activityFailure: AgentPublicErrorV1 = {
      code: "internal_error",
      diagnostic: {
        reason: "unexpected_internal_failure",
        schema_version: 1,
        stage: "context_assembly",
      },
      retryable: true,
    };
    const startActivity = async (kind: AgentActivityRecordInput["kind"]) => {
      const activityId = agentActivityId(agentSessionId, kind);
      openActivities.set(kind, activityId);
      await recordAgentActivity(this.#dependencies.activities, {
        activity_id: activityId,
        agent_session_id: agentSessionId,
        kind,
        status: "running",
      } as AgentActivityRecordInput);
      return activityId;
    };
    const completeActivity = async (input: AgentActivityRecordInput) => {
      await recordAgentActivity(this.#dependencies.activities, input);
      openActivities.delete(input.kind);
    };

    try {
      const skillActivityId = await startActivity("skill_resolution");
      const skillManifests = await this.#skillMetadata(input);
      await completeActivity({
        activity_id: skillActivityId,
        agent_session_id: agentSessionId,
        detail: {
          skills: skillManifests.map(({ id, version }) => ({ id, version })),
        },
        kind: "skill_resolution",
        status: "completed",
      });

      const toolActivityId = await startActivity("tool_validation");
      const tools = this.#toolMetadata(input, skillManifests);
      await completeActivity({
        activity_id: toolActivityId,
        agent_session_id: agentSessionId,
        detail: { tools: tools.map(({ id, version }) => ({ id, version })) },
        kind: "tool_validation",
        status: "completed",
      });

      const scopes = input.request.context_scopes.map(memoryScope);
      let memoryItems: readonly RankedContextItem[];
      let retrievalItems: readonly RankedContextItem[];
      if (scopes.length === 0) {
        memoryItems = [];
        retrievalItems = [];
        await recordAgentActivity(this.#dependencies.activities, {
          activity_id: agentActivityId(agentSessionId, "memory_loading"),
          agent_session_id: agentSessionId,
          detail: { item_count: 0, scopes: [] },
          kind: "memory_loading",
          status: "skipped",
        });
        await recordAgentActivity(this.#dependencies.activities, {
          activity_id: agentActivityId(agentSessionId, "knowledge_retrieval"),
          agent_session_id: agentSessionId,
          detail: {
            citations: [],
            cited_count: 0,
            retained_count: 0,
            retrieved_count: 0,
          },
          kind: "knowledge_retrieval",
          status: "skipped",
        });
      } else {
        const memoryActivityId = await startActivity("memory_loading");
        memoryItems = input.admitted_chunks === undefined
          ? await this.#memoryItems(scopes)
          : [];
        await completeActivity({
          activity_id: memoryActivityId,
          agent_session_id: agentSessionId,
          detail: {
            item_count: memoryItems.length,
            scopes: input.request.context_scopes,
          },
          kind: "memory_loading",
          status: "completed",
        });
        await startActivity("knowledge_retrieval");
        retrievalItems = await this.#retrievalItems(
          input.request.goal,
          input.request.constraints,
          scopes,
          input.retrieval_limit ?? DEFAULT_RETRIEVAL_LIMIT,
          input.admitted_chunks,
        );
      }
      const sourceItems: RankedContextItem[] = [];
      for (const citation of input.source_citations ?? []) {
        if (!("kind" in citation)) throw Error("Only shared resource sources belong in source citations");
        const proof = citation.proof;
        const expected = proof.kind === "indexed_excerpt" ? proof.chunk_digest : proof.page.page_digest;
        if (await sha256Utf8(citation.supplied_text) !== expected) throw Error("Shared resource citation text does not match its owner proof");
        if (proof.kind === "section_page" && !(guidance ?? []).some(page => canonicalJson(creationAppliedResourceProof(page)) === canonicalJson(proof.page) && page.text === citation.supplied_text)) throw Error("Shared section citation is absent from retained source guidance");
        const content = await sharedResourceContextPointer(citation);
        sourceItems.push({
          item: {
            citation, content, content_digest: await sha256Utf8(content), scope: citation.scope,
            stable_id: await boundedStableId("shared-knowledge", canonicalJson(proof)), truncated: false,
          },
          retrieval: false,
          automatic: input.knowledge_query !== undefined && proof.kind === "indexed_excerpt",
          score: Number.POSITIVE_INFINITY,
        });
      }
      const items = [...memoryItems, ...retrievalItems, ...sourceItems];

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
      const queryReport = input.knowledge_query ? {
        ...input.knowledge_query,
        retained_count: retained.filter(item => item.automatic).length,
      } : undefined;
      const rawContext = {
        agent_session_id: input.request.agent_session_id,
        allocated_target_artifacts: input.request.target_artifacts,
        available_pipelines: availablePipelines,
        available_skills: availableSkills,
        available_tools: tools,
        capability_catalog: input.capability_catalog,
        context_digest: "0".repeat(64),
        ...(input.resource_directory?{resource_directory:input.resource_directory}:{}),
        ...(guidance?.length?{source_guidance:guidance}:{}),
        ...(input.file_context?.length?{file_context:input.file_context}:{}),
        ...(guidanceIssues.length?{source_guidance_issues:guidanceIssues}:{}),
        ...(queryReport ? { knowledge_query: queryReport } : {}),
        ...(input.planning_methods ? { planning_methods: input.planning_methods } : {}),
        ...(input.planning_skill_selection ? { planning_skill_selection: input.planning_skill_selection } : {}),
        ...(input.analysis_scope?{analysis_scope:input.analysis_scope}:{}),
        ...(input.planning_research_owner ? { planning_research_owner: input.planning_research_owner } : {}),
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
        const report: AgentContextAssemblyReportV1 = {
          ...((guidance?.length||guidanceIssues.length)?{source_guidance:{proofs:(guidance??[]).map(creationAppliedResourceProof),issues:guidanceIssues,digest:await canonicalSha256({proofs:(guidance??[]).map(creationAppliedResourceProof),issues:guidanceIssues})}}:{}),
          knowledge: {
            ...(queryReport ? { query: queryReport } : {}),
            citations: retained.filter(({item})=>item.citation).map(({item})=>item.citation!),
            retained_count: retained.filter(({ item }) => item.citation !== undefined).length,
            retrieved_count: retrievalItems.length + sourceItems.length,
          },
          memory: {
            item_count: memoryItems.length,
            scopes: input.request.context_scopes,
          },
          skills: availableSkills,
          tools: tools.map(({ id, version }) => ({ id, version })),
        };
        const knowledgeActivityId = openActivities.get("knowledge_retrieval");
        if (knowledgeActivityId !== undefined) {
          await completeActivity({
            activity_id: knowledgeActivityId,
            agent_session_id: agentSessionId,
            detail: {
              citations: [],
              cited_count: 0,
              retained_count: report.knowledge.retained_count,
              retrieved_count: report.knowledge.retrieved_count,
            },
            kind: "knowledge_retrieval",
            status: "completed",
          });
        }
        return deepFreeze({ context, report, serialized_context: serializedContext });
      }

      const removable = retained
        .map((item, index) => ({ ...item, index }))
        .filter(({ retrieval, automatic }) => retrieval || automatic)
        .sort((left, right) => left.score - right.score || compareText(right.item.stable_id, left.item.stable_id))[0];
      if (removable === undefined) {
        throw new Error("Context budget is too small for required non-retrieval context");
      }
      retained.splice(removable.index, 1);
      }
    } catch (error) {
      for (const [kind, activityId] of openActivities) {
        await recordAgentActivity(this.#dependencies.activities, {
          activity_id: activityId,
          agent_session_id: agentSessionId,
          error: activityFailure,
          kind,
          status: "failed",
        } as AgentActivityRecordInput);
      }
      throw error;
    }
  }

  async #skillMetadata(input: ContextAssemblyInput): Promise<readonly AgentSkillMetadataV1[]> {
    if (input.owned_skill_metadata) {
      const manifests = input.owned_skill_metadata;
      const proofs = input.planning_methods;
      if (!proofs || manifests.length !== proofs.length ||
          manifests.some(manifest => !proofs.some(proof => proof.ref.id === manifest.id)) ||
          input.selected_skills.some(selected => !manifests.some(manifest => referenceKey(manifest) === referenceKey(selected)))) {
        throw Error("Owned planning methods do not cover the actual selected sources");
      }
      if (new Set(manifests.map(referenceKey)).size !== manifests.length) {
        throw Error("Duplicate owned planning method");
      }
      return deepFreeze([...manifests].sort((left, right) => compareText(referenceKey(left), referenceKey(right))));
    }
    const resolved: Array<{
      readonly manifest: SkillManifestV1 | ResolvedSkillV2;
      readonly source: "v1" | "v2";
    }> = [];
    const pending = [...input.selected_skills];
    const seen = new Set<string>();
    while (pending.length > 0) {
      const reference = pending.shift()!;
      const key = referenceKey(reference);
      if (seen.has(key)) continue;
      if (seen.size >= 64) throw new Error("Selected Skill dependency closure exceeds the limit");
      const v1 = this.#dependencies.skills.resolve(reference);
      if (v1 !== undefined) {
        seen.add(key);
        resolved.push({ manifest: v1, source: "v1" });
        continue;
      }
      const v2 = this.#dependencies.skills.resolveRuntime?.(reference);
      if (v2 === undefined) {
        throw new Error(`Selected Skill is absent from the registry: ${key}`);
      }
      seen.add(key);
      resolved.push({ manifest: v2, source: "v2" });
      pending.push(...v2.manifest.dependencies.skills);
    }
    const manifests: AgentSkillMetadataV1[] = [];
    for (const entry of resolved) {
      if (entry.source === "v1") {
        const manifest = entry.manifest as SkillManifestV1;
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
        continue;
      }
      const runtime = entry.manifest as ResolvedSkillV2;
      const skillMarkdown = runtime.files.find(({ path }) => path === "SKILL.md");
      if (skillMarkdown === undefined || skillMarkdown.encoding !== "utf8") {
        throw new Error(`Selected Skill instructions are unavailable: ${runtime.manifest.id}`);
      }
      const commands = runtime.manifest.dependencies.commands;
      manifests.push(agentSkillMetadataSchema.parse({
        allowed_tools: [],
        ...(commands.length === 0
          ? {}
          : {
              execution: {
                allowed_commands: commands,
                completion_artifact_kinds:
                  runtime.manifest.execution.completion_artifact_kinds,
                max_retries: runtime.manifest.execution.max_retries,
                max_turns: runtime.manifest.execution.max_turns,
                worker_role: runtime.manifest.execution.worker_role,
              },
            }),
        id: runtime.manifest.id,
        input_schema_digest: await canonicalSha256({
          capabilities: runtime.manifest.capabilities,
          permissions: runtime.manifest.permissions,
          schema_version: 2,
        }),
        instructions: skillMarkdown.content,
        output_schema_digest: await canonicalSha256({
          completion_artifact_kinds:
            runtime.manifest.execution.completion_artifact_kinds,
          schema_version: 2,
        }),
        retrieval_scopes: [],
        version: runtime.manifest.version,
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
    admittedChunks?: ContextAssemblyInput["admitted_chunks"],
  ): Promise<readonly RankedContextItem[]> {
    const results = await this.#dependencies.retriever.retrieve({
      limit,
      query: `${goal}\n${canonicalJson(constraints)}`,
      scopes,
      ...(admittedChunks === undefined ? {} : { admitted_chunks: admittedChunks }),
    });
    const selectedScopes = new Set(scopes);
    const items: RankedContextItem[] = [];
    for (const result of results) {
      if (!Number.isFinite(result.score) || result.score < 0 || !selectedScopes.has(result.scope)) {
        throw new Error("Retrieval result is outside the selected context snapshot");
      }
      const document = await this.#dependencies.documents.get(result.chunk_id);
      const admitted = admittedChunks?.find(chunk => chunk.chunk_id === result.chunk_id);
      if (admittedChunks !== undefined && (
        !admitted || !document || admitted.document_id !== result.document_id ||
        admitted.source_sha256 !== document.source_sha256 ||
        admitted.content_digest !== result.content_sha256 ||
        admitted.byte_length !== textEncoder.encode(result.content).byteLength ||
        admitted.display_label !== result.display_label || admitted.scope !== result.scope
      )) {
        throw new Error("Retrieval result is outside the admitted attachment snapshot");
      }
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
