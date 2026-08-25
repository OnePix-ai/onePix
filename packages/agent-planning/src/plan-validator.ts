import {
  agentContextV2Schema,
  agentPlanBundleSchema,
  agentPlanCandidateV2Schema,
  agentPlanRequestV2Schema,
  preflightSafeJsonValue,
  type AgentContextV2,
  type AgentCapabilityCatalogEntryV1,
  type AgentExecutionModelCapability,
  type AgentPlanBundleV1,
  type AgentPlanRequestV2,
  type JsonPreflightOptions,
} from "@onepix/agent-contracts";
import { sha256Utf8 } from "@onepix/retrieval";
import { z } from "zod";

import { canonicalJson, canonicalSha256 } from "./canonical.js";
import {
  parseAgentExecutionRequest,
  type AgentExecutionRequestV1,
} from "./execution-request.js";
import { validateRegistrySnapshot } from "./registry-snapshot.js";

const validationContextSafetyOptions: JsonPreflightOptions = {
  maxArrayItems: 8_192,
  maxDepth: 128,
  maxNodes: 131_072,
  maxObjectKeys: 4_096,
  maxSerializedBytes: 3 * 1_024 * 1_024,
  maxStringBytes: 1024 * 1_024,
};

const validationContextDataSchema = z
  .object({
    context: agentContextV2Schema,
    expected_model_digest: z.string().regex(/^[a-f0-9]{64}$/u),
    request: agentPlanRequestV2Schema,
  })
  .strict();

export type PlanValidationContext = z.output<typeof validationContextDataSchema>;
export type ValidatedAgentPlanBundleV1 = Omit<AgentPlanBundleV1, "execution_request"> & {
  readonly execution_request: AgentExecutionRequestV1;
};

function parseValidationContext(value: unknown): PlanValidationContext {
  const snapshot = preflightSafeJsonValue(value, validationContextSafetyOptions);
  if (!snapshot.ok) {
    throw new Error("Invalid plan validation context");
  }
  const parsed = validationContextDataSchema.safeParse(snapshot.value);
  if (!parsed.success) {
    throw new Error("Invalid plan validation context");
  }
  return parsed.data;
}

function referenceKey(reference: { readonly id: string; readonly version: string }): string {
  return `${reference.id}@${reference.version}`;
}

function artifactKey(artifact: { readonly kind: string; readonly path: string }): string {
  return `${artifact.kind}\u0000${artifact.path}`;
}

function sameSet(left: readonly string[], right: readonly string[]): boolean {
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  return leftSet.size === rightSet.size && [...leftSet].every((value) => rightSet.has(value));
}

function pipelineForExecution(request: AgentExecutionRequestV1): string {
  return request.kind === "batch" ? "standard" : request.kind;
}

interface ExactCapabilitySelectionValue {
  readonly model_id: string;
  readonly profile_id: string;
  readonly provider_id: string;
  readonly workflow_id?: string | undefined;
}

function selectionMatchesCatalogEntry(
  selection: ExactCapabilitySelectionValue,
  entry: AgentCapabilityCatalogEntryV1,
): boolean {
  return entry.profile_id === selection.profile_id &&
    entry.provider_id === selection.provider_id &&
    entry.model_id === selection.model_id &&
    entry.workflow?.workflow_id === selection.workflow_id;
}

function sameExactSelection(
  left: ExactCapabilitySelectionValue,
  right: ExactCapabilitySelectionValue,
): boolean {
  return left.profile_id === right.profile_id &&
    left.provider_id === right.provider_id &&
    left.model_id === right.model_id &&
    left.workflow_id === right.workflow_id;
}

interface FixedCapabilityUse {
  readonly capability: AgentExecutionModelCapability;
  readonly selection: ExactCapabilitySelectionValue;
  readonly type: "fixed";
}

interface VisualCapabilityUse {
  readonly selection: ExactCapabilitySelectionValue;
  readonly type: "visual";
}

type ExactCapabilityUse = FixedCapabilityUse | VisualCapabilityUse;

function fixedCapabilityUse(
  capability: AgentExecutionModelCapability,
  selection: ExactCapabilitySelectionValue,
): FixedCapabilityUse {
  return { capability, selection, type: "fixed" };
}

function projectExactCapabilityUses(
  execution: AgentExecutionRequestV1,
): readonly ExactCapabilityUse[] {
  switch (execution.kind) {
    case "standard":
      return [
        fixedCapabilityUse("text", execution.input.text_selection),
        fixedCapabilityUse("speech", execution.input.speech.selection),
        ...("mode" in execution.input.visual
          ? []
          : [{ selection: execution.input.visual, type: "visual" as const }]),
      ];
    case "batch":
      return [
        fixedCapabilityUse("text", execution.input.configuration.text_selection),
        fixedCapabilityUse("speech", execution.input.configuration.speech.selection),
        { selection: execution.input.configuration.visual, type: "visual" },
      ];
    case "asset-based":
      return [
        fixedCapabilityUse("vision", execution.input.analysis_selection),
        fixedCapabilityUse("text", execution.input.text_selection),
        fixedCapabilityUse("speech", execution.input.speech.selection),
        ...(execution.input.animation.mode === "provider"
          ? [fixedCapabilityUse("video", execution.input.animation.selection)]
          : []),
      ];
    case "digital-human":
      return [
        fixedCapabilityUse("text", execution.input.text_selection),
        fixedCapabilityUse("speech", execution.input.speech.selection),
        fixedCapabilityUse("video", execution.input.video.selection),
        ...(execution.input.mode === "product"
          ? [fixedCapabilityUse("image", execution.input.presenter.selection)]
          : []),
      ];
    case "image-to-video":
    case "action-transfer":
      return [fixedCapabilityUse("video", execution.input.selection)];
    case "audio-transcription":
      return [fixedCapabilityUse("transcription", execution.input.selection)];
  }
}

function assertFixedCapabilityPolicy(
  use: FixedCapabilityUse,
  context: AgentContextV2,
): void {
  const policySelection = context.resolved_model_policy?.execution[use.capability];
  if (policySelection === undefined) {
    throw new Error(`Execution model policy is missing for ${use.capability} capability`);
  }
  if (
    !sameExactSelection(use.selection, policySelection) ||
    !context.capability_catalog.some((entry) =>
      selectionMatchesCatalogEntry(use.selection, entry) &&
      entry.capabilities.includes(use.capability)
    )
  ) {
    throw new Error(`Execution model policy mismatch for ${use.capability} capability`);
  }
}

function assertVisualCapabilityPolicy(
  selection: ExactCapabilitySelectionValue,
  context: AgentContextV2,
): void {
  const catalogCapabilities = new Set<"image" | "video">();
  for (const entry of context.capability_catalog) {
    if (!selectionMatchesCatalogEntry(selection, entry)) continue;
    for (const capability of ["image", "video"] as const) {
      if (entry.capabilities.includes(capability)) catalogCapabilities.add(capability);
    }
  }
  if (catalogCapabilities.size === 0) {
    throw new Error("Execution model policy mismatch for visual image or video capability");
  }
  const policy = context.resolved_model_policy?.execution;
  const configured = [...catalogCapabilities].filter((capability) =>
    policy?.[capability] !== undefined
  );
  if (configured.length === 0) {
    throw new Error("Execution model policy is missing for visual image or video capability");
  }
  if (!configured.some((capability) =>
    sameExactSelection(selection, policy![capability]!)
  )) {
    throw new Error("Execution model policy mismatch for visual image or video capability");
  }
}

function assertExecutionSelectionsMatchPolicy(
  execution: AgentExecutionRequestV1,
  context: AgentContextV2,
): void {
  const uses = projectExactCapabilityUses(execution);
  if (context.resolved_model_policy === undefined) {
    for (const use of uses) {
      const capabilities = use.type === "visual"
        ? (["image", "video"] as const)
        : [use.capability];
      if (!context.capability_catalog.some((entry) =>
        selectionMatchesCatalogEntry(use.selection, entry) &&
        capabilities.some((capability) => entry.capabilities.includes(capability))
      )) {
        throw new Error("Execution request selection does not match the reviewed capability catalog");
      }
    }
    return;
  }
  for (const use of uses) {
    if (use.type === "visual") {
      assertVisualCapabilityPolicy(use.selection, context);
    } else {
      assertFixedCapabilityPolicy(use, context);
    }
  }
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

function assertRequestAndContextMatch(
  request: AgentPlanRequestV2,
  context: AgentContextV2,
): void {
  if (request.agent_session_id !== context.agent_session_id) {
    throw new Error("Agent session does not match the planning context");
  }
  if (!context.available_pipelines.some((pipeline) => referenceKey(pipeline) === referenceKey(request.pipeline))) {
    throw new Error("Requested pipeline is not registered in the planning context");
  }
  if (!sameSet(
    request.target_artifacts.map(artifactKey),
    context.allocated_target_artifacts.map(artifactKey),
  )) {
    throw new Error("Allocated artifact snapshot does not match the planning request");
  }
  if (
    canonicalJson(request.resolved_model_policy ?? null) !==
    canonicalJson(context.resolved_model_policy ?? null)
  ) {
    throw new Error("Resolved model policy does not match the planning context");
  }
}

export class PlanValidator {
  async revalidateBundle(
    rawBundle: unknown,
    validation: PlanValidationContext,
  ): Promise<ValidatedAgentPlanBundleV1> {
    const bundle = agentPlanBundleSchema.parse(rawBundle);
    const revalidated = await this.validate({
      citations: bundle.citations,
      execution_request: bundle.execution_request,
      model_digest: bundle.model_digest,
      plan: bundle.plan,
      schema_version: 2,
      skill: bundle.skill,
    }, validation);
    if (canonicalJson(revalidated) !== canonicalJson(bundle)) {
      throw new Error("Persisted Agent plan bundle is stale");
    }
    return revalidated;
  }

  async validate(
    rawCandidate: unknown,
    rawValidationContext: PlanValidationContext,
  ): Promise<ValidatedAgentPlanBundleV1> {
    const validation = parseValidationContext(rawValidationContext);
    const candidateResult = agentPlanCandidateV2Schema.safeParse(rawCandidate);
    if (!candidateResult.success) {
      throw new Error("Invalid Agent planning candidate");
    }
    const candidate = candidateResult.data;
    assertRequestAndContextMatch(validation.request, validation.context);
    await validateRegistrySnapshot(validation.context);

    if (candidate.model_digest !== validation.expected_model_digest) {
      throw new Error("Model digest does not match the selected planning model");
    }
    const selectedSkill = validation.context.skill_manifests.find(
      (skill) => referenceKey(skill) === referenceKey(candidate.skill),
    );
    if (selectedSkill === undefined) {
      throw new Error("Selected Skill is not registered in the planning context");
    }

    const execution = parseAgentExecutionRequest(candidate.execution_request);
    assertExecutionSelectionsMatchPolicy(execution, validation.context);
    const expectedPipelineId = pipelineForExecution(execution);
    if (
      referenceKey(candidate.plan.pipeline) !== referenceKey(validation.request.pipeline) ||
      candidate.plan.pipeline.id !== expectedPipelineId
    ) {
      throw new Error("Candidate Pipeline does not match the request and typed execution request");
    }
    if (!sameSet(
      candidate.plan.target_artifacts.map(artifactKey),
      validation.request.target_artifacts.map(artifactKey),
    )) {
      throw new Error("Candidate artifacts do not match Utility-allocated artifacts");
    }
    if (canonicalJson(candidate.plan.budget) !== canonicalJson(validation.request.budget)) {
      throw new Error("Candidate budget does not match the caller-selected budget");
    }
    if (canonicalJson(candidate.plan.constraints) !== canonicalJson(validation.request.constraints)) {
      throw new Error("Candidate constraints do not match the planning request");
    }
    if (!sameSet(
      candidate.plan.capability_requirements,
      validation.request.capability_requirements,
    )) {
      throw new Error("Candidate capabilities do not match the planning request");
    }

    const registeredTools = new Map(
      validation.context.available_tools.map((tool) => [referenceKey(tool), tool]),
    );
    const allowedTools = new Set(selectedSkill.allowed_tools.map(referenceKey));
    const approvalStages = new Set(candidate.plan.approval_points.map((point) => point.stage));
    let actualToolCalls = 0;
    for (const step of candidate.plan.steps) {
      for (const toolReference of step.tools) {
        actualToolCalls += 1;
        const key = referenceKey(toolReference);
        const tool = registeredTools.get(key);
        if (tool === undefined) {
          throw new Error(`Candidate Tool is not registered: ${key}`);
        }
        if (!allowedTools.has(key)) {
          throw new Error(`Candidate Tool is not allowed by the selected Skill: ${key}`);
        }
        if (tool.stages !== undefined && !tool.stages.includes(step.stage)) {
          throw new Error(`Candidate Tool is not allowed in plan stage ${step.stage}: ${key}`);
        }
        const approvalRequired =
          tool.approval !== "never" ||
          tool.side_effect !== "none" ||
          tool.idempotency === "unsafe";
        if (approvalRequired && !approvalStages.has(step.stage)) {
          throw new Error(`Candidate Tool requires an approval point at stage ${step.stage}: ${key}`);
        }
      }
    }
    if (candidate.plan.estimates.tool_calls !== actualToolCalls) {
      throw new Error("Candidate Tool-call estimate does not match the plan");
    }
    if (candidate.plan.estimates.approval_points !== candidate.plan.approval_points.length) {
      throw new Error("Candidate approval estimate does not match the plan");
    }

    const availableCitations = new Set(
      validation.context.context_items.flatMap((item) =>
        item.citation === undefined ? [] : [canonicalJson(item.citation)]
      ),
    );
    for (const citation of candidate.citations) {
      if (!availableCitations.has(canonicalJson(citation))) {
        throw new Error("Candidate citation is absent from the assembled context");
      }
    }

    const candidateDigest = await canonicalSha256(candidate);
    const planId = `pln_${(await sha256Utf8(`${validation.request.agent_session_id}:${candidateDigest}`)).slice(0, 32)}`;
    const bundleWithoutDigest = {
      agent_session_id: validation.request.agent_session_id,
      citations: candidate.citations,
      context_digest: validation.context.context_digest,
      execution_request: execution,
      model_digest: candidate.model_digest,
      plan: candidate.plan,
      plan_id: planId,
      prompt_digest: validation.context.prompt_digest,
      registry_digest: validation.context.registry_digest,
      schema_version: 1 as const,
      skill: candidate.skill,
      skill_set_digest: validation.context.skill_set_digest,
      status: "awaiting_approval" as const,
    };
    const parsedBundle = agentPlanBundleSchema.parse({
      ...bundleWithoutDigest,
      bundle_digest: await canonicalSha256(bundleWithoutDigest),
    });
    return deepFreeze({
      ...parsedBundle,
      execution_request: execution,
    }) as ValidatedAgentPlanBundleV1;
  }
}
