import { createHash } from "node:crypto";

import type { JsonValue } from "@onepix/agent-contracts";
import { z } from "zod";

import {
  agentLearningContextSchema,
  agentRunSchema,
  type AgentLearningContextV1,
  type AgentRunV1,
} from "./contracts.js";

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/u);
const runIdSchema = z.string().regex(/^run_[a-f0-9]{32}$/u);
const recordIdSchema = z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u);

const learningFactFields = {
  context: agentLearningContextSchema,
  outcome: z.literal("completed"),
  schema_version: z.literal(1),
};

export const agentLearningEvidenceSchema = z.object({
  ...learningFactFields,
  fact_digest: digestSchema,
  source_run_id: runIdSchema,
}).strict().superRefine((evidence, refinement) => {
  if (factDigest(evidence.context) !== evidence.fact_digest) {
    refinement.addIssue({ code: "custom", message: "Agent learning evidence digest is invalid" });
  }
});

const declarativeExecutionSchema = z.object({
  allowed_commands: z.array(z.object({
    id: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u),
    version: z.string().regex(/^[0-9]+\.[0-9]+\.[0-9]+$/u),
  }).strict()).min(1).max(64),
  completion_artifact_kinds: z.array(z.string().regex(/^[a-z][a-z0-9.-]*$/u)).min(1).max(8),
  max_retries: z.number().int().min(0).max(8),
  max_turns: z.number().int().min(1).max(32),
  worker_role: z.string().regex(/^[a-z][a-z0-9.-]*$/u),
}).strict();

const declarativeManifestSchema = z.object({
  allowed_tools: z.array(z.object({
    id: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u),
    version: z.string().regex(/^[0-9]+\.[0-9]+\.[0-9]+$/u),
  }).strict()).max(64),
  approval_policy: z.literal("explicit-before-start"),
  execution: declarativeExecutionSchema,
  id: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u),
  input_schema: z.record(z.string(), z.unknown()),
  instructions: z.string().min(1).max(4_096),
  output_schema: z.record(z.string(), z.unknown()),
  pipeline: z.object({ id: z.string(), version: z.string() }).strict().optional(),
  retrieval_scopes: z.array(z.string().min(1).max(128)).max(32),
  schema_version: z.literal(1),
  version: z.literal("1.0.0"),
}).strict();

export const agentLearningPublicationSchema = z.discriminatedUnion("kind", [
  z.object({
    content: z.string().min(1).max(32_768),
    fact_digest: digestSchema,
    kind: z.literal("memory"),
    name: z.string().min(1).max(128),
    record_id: recordIdSchema,
    scope: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("global") }).strict(),
      z.object({ kind: z.literal("project"), project_id: z.string().regex(/^project_[a-z0-9]{26}$/u) }).strict(),
    ]),
    schema_version: z.literal(1),
    status: z.literal("active"),
  }).strict(),
  z.object({
    description: z.string().min(1).max(1_024),
    display_name: z.string().min(1).max(128),
    fact_digest: digestSchema,
    kind: z.literal("knowledge"),
    record_id: recordIdSchema,
    scope: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("global") }).strict(),
      z.object({ kind: z.literal("project"), project_id: z.string().regex(/^project_[a-z0-9]{26}$/u) }).strict(),
    ]),
    schema_version: z.literal(1),
    status: z.literal("disabled"),
    version: z.literal("1.0.0"),
  }).strict(),
  z.object({
    fact_digest: digestSchema,
    kind: z.literal("skill"),
    manifest: declarativeManifestSchema,
    record_id: recordIdSchema,
    scope: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("global") }).strict(),
      z.object({ kind: z.literal("project"), project_id: z.string().regex(/^project_[a-z0-9]{26}$/u) }).strict(),
    ]),
    schema_version: z.literal(1),
    status: z.literal("draft"),
  }).strict(),
]);

export const agentLearningEvidenceStateSchema = z.object({
  context: agentLearningContextSchema,
  fact_digest: digestSchema,
  outcome: z.literal("completed"),
  publication_ids: z.array(recordIdSchema).max(3),
  schema_version: z.literal(1),
  settled: z.boolean(),
  source_run_ids: z.array(runIdSchema).min(1).max(128),
}).strict().superRefine((state, refinement) => {
  if (factDigest(state.context) !== state.fact_digest) {
    refinement.addIssue({ code: "custom", message: "Agent learning evidence state digest is invalid" });
  }
  if (new Set(state.source_run_ids).size !== state.source_run_ids.length) {
    refinement.addIssue({ code: "custom", message: "Agent learning evidence state contains a duplicate run" });
  }
  if (new Set(state.publication_ids).size !== state.publication_ids.length) {
    refinement.addIssue({ code: "custom", message: "Agent learning evidence state contains a duplicate publication" });
  }
  const expectedPublicationIds = deterministicPublicationIds(state.context, state.fact_digest);
  if (
    state.settled
      ? canonical(state.publication_ids) !== canonical(expectedPublicationIds)
      : state.publication_ids.length !== 0
  ) {
    refinement.addIssue({ code: "custom", message: "Agent learning evidence settlement state is invalid" });
  }
});

export type AgentLearningEvidenceV1 = z.infer<typeof agentLearningEvidenceSchema>;
export type AgentLearningEvidenceStateV1 = z.infer<typeof agentLearningEvidenceStateSchema>;
export type AgentLearningPublicationV1 = z.infer<typeof agentLearningPublicationSchema>;

export interface AgentLearningEvidenceStorePort {
  get(factDigest: string): Promise<AgentLearningEvidenceStateV1 | undefined>;
  markSettled(factDigest: string, publicationIds: readonly string[]): Promise<void>;
  record(evidence: AgentLearningEvidenceV1): Promise<AgentLearningEvidenceStateV1>;
}

export interface AgentSedimentationLibraryPort {
  get(recordId: string): Promise<AgentLearningPublicationV1 | undefined>;
  publish(publication: AgentLearningPublicationV1): Promise<
    | { readonly publication: AgentLearningPublicationV1; readonly status: "applied" }
    | { readonly status: "conflict" }
  >;
}

export interface AgentRunSettlementPort {
  recordCompletedRun(run: AgentRunV1, signal: AbortSignal): Promise<void>;
}

export const noopAgentRunSettlement: AgentRunSettlementPort = Object.freeze({
  async recordCompletedRun() {},
});

export class InMemoryAgentLearningEvidenceStore implements AgentLearningEvidenceStorePort {
  readonly #states = new Map<string, AgentLearningEvidenceStateV1>();
  #tail: Promise<void> = Promise.resolve();

  readonly get = async (rawDigest: string): Promise<AgentLearningEvidenceStateV1 | undefined> => {
    const digest = digestSchema.parse(rawDigest);
    await this.#tail;
    const state = this.#states.get(digest);
    return state === undefined ? undefined : immutableState(state);
  };

  readonly record = async (rawEvidence: AgentLearningEvidenceV1): Promise<AgentLearningEvidenceStateV1> => {
    const evidence = immutableEvidence(rawEvidence);
    let result: AgentLearningEvidenceStateV1 | undefined;
    const pending = this.#tail.then(() => {
      const previous = this.#states.get(evidence.fact_digest);
      if (previous === undefined) {
        result = immutableState({
          context: evidence.context,
          fact_digest: evidence.fact_digest,
          outcome: "completed",
          publication_ids: [],
          schema_version: 1,
          settled: false,
          source_run_ids: [evidence.source_run_id],
        });
        this.#states.set(evidence.fact_digest, result);
        return;
      }
      if (canonical(previous.context) !== canonical(evidence.context)) throw settlementFailure();
      if (previous.settled || previous.source_run_ids.includes(evidence.source_run_id)) {
        result = previous;
        return;
      }
      result = immutableState({
        ...previous,
        source_run_ids: [...previous.source_run_ids, evidence.source_run_id],
      });
      this.#states.set(evidence.fact_digest, result);
    });
    this.#tail = pending.catch(() => undefined);
    await pending;
    if (result === undefined) throw settlementFailure();
    return immutableState(result);
  };

  readonly markSettled = async (rawDigest: string, rawPublicationIds: readonly string[]): Promise<void> => {
    const digest = digestSchema.parse(rawDigest);
    const publicationIds = z.array(recordIdSchema).min(1).max(3).parse(rawPublicationIds);
    if (new Set(publicationIds).size !== publicationIds.length) throw settlementFailure();
    const pending = this.#tail.then(() => {
      const previous = this.#states.get(digest);
      if (previous === undefined) throw settlementFailure();
      if (previous.settled) {
        if (canonical(previous.publication_ids) !== canonical(publicationIds)) throw settlementFailure();
        return;
      }
      this.#states.set(digest, immutableState({
        ...previous,
        publication_ids: [...publicationIds],
        settled: true,
      }));
    });
    this.#tail = pending.catch(() => undefined);
    return pending;
  };
}

export class AgentSedimentationService implements AgentRunSettlementPort {
  readonly #evidence: AgentLearningEvidenceStorePort;
  readonly #library: AgentSedimentationLibraryPort;
  readonly #threshold: number;

  constructor(dependencies: {
    readonly evidence: AgentLearningEvidenceStorePort;
    readonly library: AgentSedimentationLibraryPort;
    readonly threshold?: number;
  }) {
    if (
      dependencies === null || typeof dependencies !== "object" || Array.isArray(dependencies) ||
      Reflect.ownKeys(dependencies).some((key) => key !== "evidence" && key !== "library" && key !== "threshold")
    ) throw settlementFailure();
    this.#evidence = captureEvidenceStore(dependencies.evidence);
    this.#library = captureLibrary(dependencies.library);
    this.#threshold = dependencies.threshold ?? 2;
    if (!Number.isSafeInteger(this.#threshold) || this.#threshold < 2 || this.#threshold > 128) {
      throw settlementFailure();
    }
  }

  readonly recordCompletedRun = async (rawRun: AgentRunV1, signal: AbortSignal): Promise<void> => {
    try {
      const run = agentRunSchema.parse(rawRun);
      if (run.status !== "completed") return;
      if (signal.aborted) throw settlementFailure();
      const evidence = evidenceFromCompletedRun(run);
      const state = await this.#evidence.record(evidence);
      if (state.settled || state.source_run_ids.length < this.#threshold) return;
      const publications = publicationsFor(state);
      for (const publication of publications) {
        if (signal.aborted) throw settlementFailure();
        const current = await this.#library.get(publication.record_id);
        if (current !== undefined) {
          assertExactPublication(current, publication);
          continue;
        }
        if (signal.aborted) throw settlementFailure();
        const result = await this.#library.publish(publication);
        if (result.status === "applied") {
          assertExactPublication(result.publication, publication);
          continue;
        }
        const readBack = await this.#library.get(publication.record_id);
        if (readBack === undefined) throw settlementFailure();
        assertExactPublication(readBack, publication);
      }
      await this.#evidence.markSettled(state.fact_digest, publications.map((entry) => entry.record_id));
    } catch {
      throw settlementFailure();
    }
  };
}

export function captureAgentRunSettlement(raw: AgentRunSettlementPort): AgentRunSettlementPort {
  return captureMethods(raw, ["recordCompletedRun"], "settlement") as AgentRunSettlementPort;
}

export function captureAgentLearningEvidenceStore(raw: AgentLearningEvidenceStorePort): AgentLearningEvidenceStorePort {
  return captureEvidenceStore(raw);
}

export const agentLearningEvidenceStateCodec = Object.freeze({
  parse: immutableState,
  serialize(value: AgentLearningEvidenceStateV1): string {
    return `${canonical(immutableState(value))}\n`;
  },
});

function evidenceFromCompletedRun(run: AgentRunV1): AgentLearningEvidenceV1 {
  if (run.tasks.some((task) => task.status !== "completed")) throw settlementFailure();
  const context = canonicalContext(run.request.learning_context);
  return immutableEvidence({
    context,
    fact_digest: factDigest(context),
    outcome: "completed",
    schema_version: 1,
    source_run_id: run.request.run_id,
  });
}

function canonicalContext(rawContext: AgentLearningContextV1): AgentLearningContextV1 {
  const context = agentLearningContextSchema.parse(rawContext);
  const referenceKey = (value: { readonly id: string; readonly version: string }) => `${value.id}@${value.version}`;
  return immutableContext({
    ...context,
    admitted_commands: [...context.admitted_commands].sort((left, right) => referenceKey(left).localeCompare(referenceKey(right))),
    configuration_facts: [...context.configuration_facts].sort((left, right) => canonical(left).localeCompare(canonical(right))),
    render_styles: [...context.render_styles].sort((left, right) => canonical(left).localeCompare(canonical(right))),
    skills: [...context.skills].sort((left, right) => referenceKey(left).localeCompare(referenceKey(right))),
    task_templates: [...context.task_templates].sort((left, right) => left.task_template_id.localeCompare(right.task_template_id)),
    template_bundles: [...context.template_bundles].sort((left, right) => referenceKey(left).localeCompare(referenceKey(right)) || left.digest.localeCompare(right.digest)),
  });
}

function factDigest(context: AgentLearningContextV1): string {
  return createHash("sha256").update(canonical(canonicalContext(context)), "utf8").digest("hex");
}

function publicationsFor(state: AgentLearningEvidenceStateV1): readonly AgentLearningPublicationV1[] {
  const suffix = state.fact_digest;
  const fullRecipe = structuralRecipe(state.context, 3_900);
  const knowledgeRecipe = structuralRecipe(state.context, 900);
  const common = {
    fact_digest: state.fact_digest,
    scope: state.context.library_scope,
    schema_version: 1 as const,
  };
  const publications: AgentLearningPublicationV1[] = [];
  if (isMemoryEligible(state.context)) {
    publications.push(agentLearningPublicationSchema.parse({
      ...common,
      content: `Repeated structural preference: ${structuralRecipe(state.context, 16_000)}`,
      kind: "memory",
      name: `onePix structural preference ${suffix.slice(0, 8)}`,
      record_id: `sediment-memory-${suffix}`,
      status: "active",
    }));
  }
  publications.push(agentLearningPublicationSchema.parse({
    ...common,
    description: `Reviewable structural recipe: ${knowledgeRecipe}`,
    display_name: `onePix learned recipe ${suffix.slice(0, 8)}`,
    kind: "knowledge",
    record_id: `sediment-knowledge-${suffix}`,
    status: "disabled",
    version: "1.0.0",
  }));
  const pipelineBacked = state.context.pipeline !== undefined;
  publications.push(agentLearningPublicationSchema.parse({
    ...common,
    kind: "skill",
    manifest: {
      allowed_tools: state.context.admitted_commands.filter((command) => isConfigurationTool(command.id)),
      approval_policy: "explicit-before-start",
      execution: {
        allowed_commands: state.context.admitted_commands,
        completion_artifact_kinds: [pipelineBacked ? "pipeline-task" : "configuration-receipt"],
        max_retries: 1,
        max_turns: 8,
        worker_role: "learned-workflow-worker",
      },
      id: `learned-${suffix.slice(0, 40)}`,
      input_schema: closedKindSchema("learned-workflow"),
      instructions: `Apply only this reviewable structural recipe: ${fullRecipe}`,
      output_schema: closedKindSchema(pipelineBacked ? "pipeline-task" : "configuration-receipt"),
      ...(state.context.pipeline === undefined ? {} : { pipeline: state.context.pipeline }),
      retrieval_scopes: [],
      schema_version: 1,
      version: "1.0.0",
    },
    record_id: `sediment-skill-${suffix}`,
    status: "draft",
  }));
  return Object.freeze(publications);
}

function deterministicPublicationIds(context: AgentLearningContextV1, factDigestValue: string): readonly string[] {
  return Object.freeze([
    ...(isMemoryEligible(context) ? [`sediment-memory-${factDigestValue}`] : []),
    `sediment-knowledge-${factDigestValue}`,
    `sediment-skill-${factDigestValue}`,
  ]);
}

function isMemoryEligible(context: AgentLearningContextV1): boolean {
  return context.template_bundles.length > 0 || context.render_styles.length > 0 || context.task_templates.length > 0;
}

function structuralRecipe(context: AgentLearningContextV1, maximumLength: number): string {
  const references = [
    ...(context.pipeline === undefined ? [] : [`pipeline=${context.pipeline.id}@${context.pipeline.version}`]),
    ...context.skills.map((entry) => `skill=${entry.id}@${entry.version}`),
    ...context.template_bundles.map((entry) => `template=${entry.id}@${entry.version}#${entry.digest}`),
    ...context.task_templates.map((entry) => `task-template=${entry.task_template_id}@${entry.revision}`),
    ...context.render_styles.map((entry) => entry.kind === "managed"
      ? `render-style=${entry.render_style_id}@${entry.revision}`
      : `render-bundle=${entry.bundle.id}@${entry.bundle.version}#${entry.bundle.digest}`),
    ...context.configuration_facts.map(configurationFactRecipe),
    ...context.admitted_commands.map((entry) => `command=${entry.id}@${entry.version}`),
  ];
  const complete = references.join("; ");
  if (complete.length <= maximumLength) return complete;
  const suffix = `; omitted-structure=sha256:${createHash("sha256").update(complete, "utf8").digest("hex")}`;
  const retained: string[] = [];
  for (const reference of references) {
    const candidate = [...retained, reference].join("; ");
    if (candidate.length + suffix.length > maximumLength) break;
    retained.push(reference);
  }
  return `${retained.join("; ")}${suffix}`;
}

function configurationFactRecipe(fact: AgentLearningContextV1["configuration_facts"][number]): string {
  const scope = "scope" in fact
    ? fact.scope.kind === "global" ? "global" : fact.scope.project_id
    : undefined;
  switch (fact.command) {
    case "task-template.list":
      return fact.project_id === undefined ? "task-template.list(project=all)" : `task-template.list(project=${fact.project_id})`;
    case "task-template.create":
      return `task-template.create(project=${fact.project_id})`;
    case "task-template.update":
    case "task-template.remove":
      return `${fact.command}(id=${fact.task_template_id},revision=${fact.expected_revision},project=${fact.project_id})`;
    case "render-style.list":
      return "render-style.list";
    case "render-style.create":
      return `render-style.create(bundle=${fact.base_bundle.id}@${fact.base_bundle.version}#${fact.base_bundle.digest})`;
    case "render-style.update":
    case "render-style.remove":
      return `${fact.command}(id=${fact.render_style_id},revision=${fact.expected_revision})`;
    case "library.read":
      return `library.read(kind=${fact.library_kind},scope=${scope})`;
    case "library.draft-upsert":
      return `library.draft-upsert(kind=${fact.record_kind},id=${fact.record_id},revision=${fact.expected_revision ?? "new"},scope=${scope})`;
    case "library.change-request":
      return `library.change-request(kind=${fact.library_kind},id=${fact.record_id},revision=${fact.expected_revision},operation=${fact.operation},scope=${scope})`;
  }
}

function closedKindSchema(kind: string): Record<string, unknown> {
  return {
    additionalProperties: false,
    properties: { kind: { const: kind, type: "string" } },
    required: ["kind"],
    type: "object",
  };
}

function isConfigurationTool(commandId: string): boolean {
  return commandId.startsWith("task-template.") ||
    commandId.startsWith("render-style.") ||
    commandId.startsWith("library.");
}

function captureEvidenceStore(raw: AgentLearningEvidenceStorePort): AgentLearningEvidenceStorePort {
  return captureMethods(raw, ["get", "markSettled", "record"], "evidence") as AgentLearningEvidenceStorePort;
}

function captureLibrary(raw: AgentSedimentationLibraryPort): AgentSedimentationLibraryPort {
  return captureMethods(raw, ["get", "publish"], "library") as AgentSedimentationLibraryPort;
}

function captureMethods(raw: object, names: readonly string[], _label: string): object {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw settlementFailure();
  const keys = Reflect.ownKeys(raw);
  if (keys.length !== names.length || names.some((name) => !keys.includes(name))) throw settlementFailure();
  const captured: Record<string, (...args: unknown[]) => unknown> = {};
  for (const name of names) {
    const descriptor = Object.getOwnPropertyDescriptor(raw, name);
    if (descriptor === undefined || !("value" in descriptor) || typeof descriptor.value !== "function") {
      throw settlementFailure();
    }
    const method = descriptor.value as (...args: unknown[]) => unknown;
    captured[name] = (...args: unknown[]) => Reflect.apply(method, undefined, args);
  }
  return Object.freeze(captured);
}

function assertExactPublication(actual: AgentLearningPublicationV1, expected: AgentLearningPublicationV1): void {
  const parsed = agentLearningPublicationSchema.parse(actual);
  if (canonical(parsed) !== canonical(expected)) throw settlementFailure();
}

function immutableContext(value: unknown): AgentLearningContextV1 {
  return deepFreeze(agentLearningContextSchema.parse(value));
}

function immutableEvidence(value: unknown): AgentLearningEvidenceV1 {
  return deepFreeze(agentLearningEvidenceSchema.parse(value));
}

function immutableState(value: unknown): AgentLearningEvidenceStateV1 {
  return deepFreeze(agentLearningEvidenceStateSchema.parse(value));
}

function canonical(value: unknown): string {
  return canonicalJson(value as JsonValue);
}

function canonicalJson(value: JsonValue | undefined): string {
  if (value === undefined) throw settlementFailure();
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  return `{${Object.keys(value).sort().flatMap((key) => {
    const nested = value[key] as JsonValue | undefined;
    return nested === undefined ? [] : [`${JSON.stringify(key)}:${canonicalJson(nested)}`];
  }).join(",")}}`;
}

function deepFreeze<T>(value: T, visited = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object" || visited.has(value)) return value;
  visited.add(value);
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
    if ("value" in descriptor) deepFreeze(descriptor.value, visited);
  }
  return Object.freeze(value);
}

function settlementFailure(): Error {
  return new Error("Agent settlement failed");
}
