import { describe, expect, test } from "vitest";

import {
  agentApprovalDecisionV1Schema,
  agentCapabilityCatalogSchema,
  agentCapabilityCatalogEntrySchema,
  agentContextV2Schema,
  agentExactModelSelectionSchema,
  agentExecutionModelCapabilitySchema,
  agentGoalRequestSchema,
  agentModelOverridesSchema,
  agentModelOverridesV1Schema,
  agentModelOverridesV2Schema,
  agentPlanBundleSchema,
  agentPlanCandidateV2Schema,
  agentPlanRequestV2Schema,
  agentPlanResultSchema,
  agentPublicErrorSchema,
  agentResolvedModelPolicySchema,
  agentResolvedModelPolicyV1Schema,
  agentResolvedModelPolicyV2Schema,
  agentSessionSchema,
  NullAgentRuntime,
} from "@onepix/agent-contracts";

const digestA = "a".repeat(64);
const digestB = "b".repeat(64);
const digestC = "c".repeat(64);
const digestD = "d".repeat(64);
const agentSessionId = `agt_${"1".repeat(32)}`;
const planId = `pln_${"2".repeat(32)}`;
const profileId = "provider_profile_01j00000000000000000000000";
const exactModelSelection = {
  model_id: "omni-model",
  profile_id: profileId,
  provider_id: "reviewed-provider",
} as const;
const exactVideoWorkflowSelection = {
  ...exactModelSelection,
  workflow_id: "reviewed-workflow",
} as const;
const modelOverrides = {
  execution: { video: exactVideoWorkflowSelection },
  planning: exactModelSelection,
  schema_version: 1,
} as const;
const resolvedModelPolicy = {
  execution: { video: exactVideoWorkflowSelection },
  planning: exactModelSelection,
  schema_version: 1,
} as const;

const automaticModelOverrides = {
  execution: {
    image: null,
    video: exactVideoWorkflowSelection,
  },
  planning: null,
  schema_version: 2,
} as const;

const automaticResolvedModelPolicy = {
  automatic_execution: ["image", "speech"],
  execution: { video: exactVideoWorkflowSelection },
  planning: exactModelSelection,
  schema_version: 2,
} as const;

const capabilityCatalog = [{
  alias: "Production",
  capabilities: ["image", "speech", "text", "video", "vision"],
  model_display_name: "Omni model",
  model_id: "omni-model",
  profile_id: profileId,
  provider_display_name: "Reviewed provider",
  provider_id: "reviewed-provider",
}] as const;

const budget = {
  max_approval_points: 1,
  max_cost_microunits: 25_000,
  max_time_ms: 60_000,
  max_tool_calls: 2,
} as const;

const targetArtifacts = [
  { kind: "video", path: "agent/agt_11111111111111111111111111111111/output.mp4" },
] as const;

const validPlan = {
  approval_points: [
    {
      checkpoint_id: "review-output",
      description: "Review the proposed video request before execution.",
      stage: "finalize",
    },
  ],
  budget,
  capability_requirements: ["video-generation"],
  constraints: { aspect_ratio: "9:16", language: "en" },
  estimates: {
    approval_points: 1,
    cost_microunits: 10_000,
    time_ms: 30_000,
    tool_calls: 2,
  },
  max_steps: 2,
  pipeline: { id: "standard", version: "1.0.0" },
  schema_version: 1,
  steps: [
    {
      description: "Generate the script and storyboard.",
      id: "generate-content",
      stage: "generate_content",
      tools: [{ id: "content.generate", version: "1.0.0" }],
      version: "1.0.0",
    },
    {
      description: "Render the approved video.",
      id: "render-video",
      stage: "finalize",
      tools: [{ id: "video.render", version: "1.0.0" }],
      version: "1.0.0",
    },
  ],
  target_artifacts: targetArtifacts,
} as const;

const validGoal = {
  budget,
  capability_requirements: ["video-generation"],
  constraints: { aspect_ratio: "9:16", language: "en" },
  context_scopes: [{ id: "project-launch", kind: "project" }],
  desired_artifact_kinds: ["video"],
  goal: "Create a concise launch video from the approved project brief.",
  preferred_pipeline: { id: "standard", version: "1.0.0" },
  prompt_version: "1.0.0",
  schema_version: 1,
  skill_set_version: "1.0.0",
} as const;

const validRequest = {
  agent_session_id: agentSessionId,
  budget,
  capability_requirements: validGoal.capability_requirements,
  constraints: validGoal.constraints,
  context_scopes: validGoal.context_scopes,
  goal: validGoal.goal,
  pipeline: validGoal.preferred_pipeline,
  prompt_version: validGoal.prompt_version,
  schema_version: 2,
  skill_set_version: validGoal.skill_set_version,
  target_artifacts: targetArtifacts,
} as const;

const citation = {
  chunk_id: "chunk-1",
  content_digest: digestA,
  display_label: "Approved project brief",
  document_id: "document-1",
  scope: { id: "project-launch", kind: "project" },
} as const;

const validContext = {
  agent_session_id: agentSessionId,
  allocated_target_artifacts: targetArtifacts,
  available_pipelines: [validPlan.pipeline],
  available_skills: [{ id: "script-to-video", version: "1.0.0" }],
  available_tools: [
    {
      approval: "conditional",
      description: "Generate approved project content.",
      id: "content.generate",
      idempotency: "keyed",
      input_schema_digest: digestA,
      output_schema_digest: digestB,
      side_effect: "local-write",
      version: "1.0.0",
    },
    {
      approval: "conditional",
      description: "Render a reviewed local video.",
      id: "video.render",
      idempotency: "keyed",
      input_schema_digest: digestB,
      output_schema_digest: digestC,
      side_effect: "local-write",
      version: "1.0.0",
    },
  ],
  capability_catalog: capabilityCatalog,
  context_digest: digestA,
  context_items: [
    {
      citation,
      content: "The launch should be concise and use a 9:16 frame.",
      content_digest: digestA,
      scope: citation.scope,
      stable_id: "retrieval.document-1.chunk-1",
      truncated: false,
    },
  ],
  prompt_digest: digestB,
  registry_digest: digestC,
  schema_version: 2,
  skill_manifests: [
    {
      allowed_tools: [
        { id: "content.generate", version: "1.0.0" },
        { id: "video.render", version: "1.0.0" },
      ],
      execution: {
        allowed_commands: [{ id: "pipeline.execute", version: "1.0.0" }],
        completion_artifact_kinds: ["pipeline-task"],
        max_retries: 1,
        max_turns: 8,
        worker_role: "script-to-video-worker",
      },
      id: "script-to-video",
      input_schema_digest: digestA,
      instructions: "Plan one standard video request from approved context.",
      output_schema_digest: digestB,
      retrieval_scopes: ["project"],
      version: "1.0.0",
    },
  ],
  skill_set_digest: digestD,
} as const;

const validCandidate = {
  citations: [citation],
  execution_request: {
    input: { language: "en", topic: "launch" },
    kind: "standard",
  },
  model_digest: digestD,
  plan: validPlan,
  schema_version: 2,
  skill: { id: "script-to-video", version: "1.0.0" },
} as const;

const validBundle = {
  agent_session_id: agentSessionId,
  bundle_digest: digestD,
  citations: validCandidate.citations,
  context_digest: validContext.context_digest,
  execution_request: validCandidate.execution_request,
  model_digest: validCandidate.model_digest,
  plan: validPlan,
  plan_id: planId,
  prompt_digest: validContext.prompt_digest,
  registry_digest: validContext.registry_digest,
  schema_version: 1,
  skill: validCandidate.skill,
  skill_set_digest: validContext.skill_set_digest,
  status: "awaiting_approval",
} as const;

function withGetter(key: string): Record<string, unknown> {
  const value: Record<string, unknown> = { ...validGoal };
  Object.defineProperty(value, key, {
    enumerable: true,
    get() {
      throw new Error("Getter must not execute");
    },
  });
  return value;
}

describe("Agent session-oriented V2 contracts", () => {
  test("exposes exact WaveSpeed named driving roles to planning without a workflow identity", () => {
    const entry = {
      ...capabilityCatalog[0], capabilities: ["video"], provider_id: "wavespeed",
      model_id: "wavespeed-ai/longcat-avatar-1.5/multi",
      video_input_roles: ["first_frame", "driving_audio_left", "driving_audio_right"],
    };
    expect(agentCapabilityCatalogEntrySchema.parse(entry)).toEqual(entry);
    expect(agentCapabilityCatalogEntrySchema.safeParse({
      ...entry, video_input_roles: [...entry.video_input_roles, "driving_audio_left"],
    }).success).toBe(false);
  });

  test("accepts only a bounded deep-safe exact capability catalog", () => {
    expect(agentCapabilityCatalogSchema.parse(capabilityCatalog)).toEqual(capabilityCatalog);
    expect(agentCapabilityCatalogEntrySchema.parse(capabilityCatalog[0]))
      .toEqual(capabilityCatalog[0]);
    expect(agentCapabilityCatalogSchema.parse([
      capabilityCatalog[0],
      {
        ...capabilityCatalog[0],
        alias: "Staging",
        profile_id: "provider_profile_01j00000000000000000000001",
      },
    ])).toHaveLength(2);
    for (const leaked of [
      { config: { endpoint: "https://provider.example" } },
      { credential_ref: "credential-ref" },
      { local_path: "/private/provider.json" },
      { snapshot: { profiles: [] } },
      { task_inventory: ["task-private"] },
      { unrestricted_metadata: { raw: true } },
    ]) {
      expect(() => agentCapabilityCatalogSchema.parse([{
        ...capabilityCatalog[0],
        ...leaked,
      }])).toThrow();
    }
    expect(() => agentCapabilityCatalogSchema.parse([{
      ...capabilityCatalog[0],
      alias: "/private/provider.json",
    }])).toThrow();
    for (const embeddedPath of [
      { alias: "Production /private/provider.json" },
      { provider_display_name: "Provider C:\\private\\provider.json" },
      { model_display_name: "Model \\\\server\\share\\model.json" },
      { model_id: "model /var/tmp/model.json" },
      {
        workflow: {
          display_name: "Workflow /private/workflow.json",
          workflow_id: "reviewed-workflow",
        },
      },
    ]) {
      expect(() => agentCapabilityCatalogSchema.parse([{
        ...capabilityCatalog[0],
        ...embeddedPath,
      }])).toThrow();
    }
    expect(agentCapabilityCatalogSchema.parse([{
      ...capabilityCatalog[0],
      model_id: "org/model-name",
    }])[0]?.model_id).toBe("org/model-name");
    expect(() => agentCapabilityCatalogSchema.parse([{
      ...capabilityCatalog[0],
      provider_display_name: "   ",
    }])).toThrow();
    expect(() => agentCapabilityCatalogSchema.parse([{
      ...capabilityCatalog[0],
      alias: "Reviewed\u202ealias",
    }])).toThrow();
    expect(() => agentCapabilityCatalogSchema.parse([{
      ...capabilityCatalog[0],
      model_id: "reviewed\u0085model",
    }])).toThrow();
    expect(() => agentCapabilityCatalogSchema.parse([{
      ...capabilityCatalog[0],
      workflow: { display_name: "Workflow" },
    }])).toThrow();
    expect(() => agentCapabilityCatalogSchema.parse([
      capabilityCatalog[0],
      capabilityCatalog[0],
    ])).toThrow(/unique|duplicate/i);

    let getterCalls = 0;
    const hostile = { ...capabilityCatalog[0] } as Record<string, unknown>;
    Object.defineProperty(hostile, "alias", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return "Unsafe";
      },
    });
    expect(() => agentCapabilityCatalogSchema.parse([hostile])).toThrow();
    expect(getterCalls).toBe(0);
  });

  test("accepts a strict bounded desktop goal without caller-controlled paths", () => {
    expect(agentGoalRequestSchema.parse(validGoal)).toEqual(validGoal);
    expect(() => agentGoalRequestSchema.parse({ ...validGoal, output_path: "/tmp/output.mp4" })).toThrow();
    expect(() => agentGoalRequestSchema.parse({ ...validGoal, desired_artifact_kinds: ["video", "video"] })).toThrow(/unique/i);
    expect(() => agentGoalRequestSchema.parse({
      ...validGoal,
      context_scopes: [validGoal.context_scopes[0], validGoal.context_scopes[0]],
    })).toThrow(/unique/i);
  });

  test("accepts only bounded unique exact Skill references on a desktop goal", () => {
    const selectedSkills = [
      { id: "brand-tone", version: "1.2.0" },
      { id: "shot-rhythm", version: "2.0.0" },
    ] as const;
    expect(agentGoalRequestSchema.parse({
      ...validGoal,
      selected_skills: selectedSkills,
    })).toMatchObject({ selected_skills: selectedSkills });
    expect(() => agentGoalRequestSchema.parse({
      ...validGoal,
      selected_skills: [selectedSkills[0], selectedSkills[0]],
    })).toThrow(/unique|duplicate/i);
    expect(() => agentGoalRequestSchema.parse({
      ...validGoal,
      selected_skills: Array.from({ length: 65 }, (_, index) => ({
        id: `skill-${index}`,
        version: "1.0.0",
      })),
    })).toThrow();
    for (const selectedSkill of [
      { id: "/private/skill", version: "1.0.0" },
      { id: "brand-tone", instructions: "hidden", version: "1.0.0" },
      { id: "brand-tone", version: "Authorization: Bearer secret-value" },
    ]) {
      expect(() => agentGoalRequestSchema.parse({
        ...validGoal,
        selected_skills: [selectedSkill],
      })).toThrow();
    }
  });

  test("accepts strict versioned exact request model overrides", () => {
    expect(agentExactModelSelectionSchema.parse(exactVideoWorkflowSelection))
      .toEqual(exactVideoWorkflowSelection);
    expect(agentExecutionModelCapabilitySchema.options).toEqual([
      "image",
      "speech",
      "text",
      "transcription",
      "video",
      "vision",
    ]);
    expect(agentModelOverridesV1Schema.parse(modelOverrides)).toEqual(modelOverrides);
    expect(agentResolvedModelPolicyV1Schema.parse(resolvedModelPolicy))
      .toEqual(resolvedModelPolicy);
    expect(() => agentModelOverridesV1Schema.parse({
      ...modelOverrides,
      oversized_unknown_value: "x".repeat(16 * 1_024),
    })).toThrow(/byte|serialized/i);
    expect(agentGoalRequestSchema.parse({
      ...validGoal,
      model_overrides: modelOverrides,
    })).toMatchObject({ model_overrides: modelOverrides });

    for (const invalidOverrides of [
      { ...modelOverrides, unexpected: true },
      { ...modelOverrides, execution: { music: exactModelSelection } },
      { ...modelOverrides, planning: { ...exactModelSelection, endpoint: "https://provider.example" } },
      { ...modelOverrides, planning: { ...exactModelSelection, workflow_id: "bad_workflow" } },
      {
        ...modelOverrides,
        planning: { ...exactModelSelection, model_id: "Authorization: Bearer secret-value" },
      },
      { ...modelOverrides, schema_version: 3 },
    ]) {
      expect(() => agentGoalRequestSchema.parse({
        ...validGoal,
        model_overrides: invalidOverrides,
      })).toThrow();
    }
  });

  test("accepts versioned automatic overrides without weakening V1", () => {
    expect(agentModelOverridesSchema.parse(automaticModelOverrides))
      .toEqual(automaticModelOverrides);
    expect(agentModelOverridesV2Schema.parse(automaticModelOverrides))
      .toEqual(automaticModelOverrides);
    expect(agentModelOverridesV1Schema.parse(modelOverrides)).toEqual(modelOverrides);
    expect(() => agentModelOverridesV1Schema.parse({
      execution: { image: null },
      planning: null,
      schema_version: 1,
    })).toThrow();
    expect(agentGoalRequestSchema.parse({
      ...validGoal,
      model_overrides: automaticModelOverrides,
    })).toMatchObject({ model_overrides: automaticModelOverrides });
  });

  test("accepts only non-overlapping automatic execution capabilities", () => {
    expect(agentResolvedModelPolicySchema.parse(automaticResolvedModelPolicy))
      .toEqual(automaticResolvedModelPolicy);
    expect(agentResolvedModelPolicyV2Schema.parse(automaticResolvedModelPolicy))
      .toEqual(automaticResolvedModelPolicy);
    expect(agentResolvedModelPolicyV1Schema.parse(resolvedModelPolicy))
      .toEqual(resolvedModelPolicy);

    for (const invalidPolicy of [
      { ...automaticResolvedModelPolicy, automatic_execution: ["image", "image"] },
      { ...automaticResolvedModelPolicy, automatic_execution: ["music"] },
      { ...automaticResolvedModelPolicy, planning: null },
      {
        ...automaticResolvedModelPolicy,
        automatic_execution: ["video"],
      },
    ]) {
      expect(() => agentResolvedModelPolicySchema.parse(invalidPolicy)).toThrow();
    }
  });

  test("keeps resolved model policy inside trusted planning contracts", () => {
    expect(agentPlanRequestV2Schema.parse({
      ...validRequest,
      model_overrides: modelOverrides,
      resolved_model_policy: resolvedModelPolicy,
    })).toMatchObject({
      model_overrides: modelOverrides,
      resolved_model_policy: resolvedModelPolicy,
    });
    expect(agentContextV2Schema.parse({
      ...validContext,
      resolved_model_policy: resolvedModelPolicy,
    })).toMatchObject({ resolved_model_policy: resolvedModelPolicy });
    expect(() => agentGoalRequestSchema.parse({
      ...validGoal,
      resolved_model_policy: resolvedModelPolicy,
    })).toThrow();
  });

  test("accepts only an explicit bounded provider-managed tool selection", () => {
    const managedTools = {
      max_calls: 3,
      tools: ["web_search", "web_extractor", "image_search"],
    } as const;
    expect(agentGoalRequestSchema.parse({
      ...validGoal,
      managed_tools: managedTools,
    })).toMatchObject({ managed_tools: managedTools });
    expect(agentPlanRequestV2Schema.parse({
      ...validRequest,
      managed_tools: managedTools,
    })).toMatchObject({ managed_tools: managedTools });
    const supportedManagedTools = [
      "web_search",
      "web_extractor",
      "code_interpreter",
      "web_search_image",
      "image_search",
    ] as const;
    expect(agentCapabilityCatalogEntrySchema.parse({
      ...capabilityCatalog[0],
      managed_tools: supportedManagedTools,
    })).toMatchObject({ managed_tools: supportedManagedTools });

    for (const managed_tools of [
      { max_calls: 0, tools: ["web_search"] },
      { max_calls: 9, tools: ["web_search"] },
      { max_calls: 1, tools: ["web_search", "web_search"] },
      { max_calls: 1, tools: ["web_extractor"] },
      { max_calls: 1, tools: ["shell"] },
    ]) {
      expect(() => agentGoalRequestSchema.parse({
        ...validGoal,
        managed_tools,
      })).toThrow();
    }
    expect(() => agentCapabilityCatalogEntrySchema.parse({
      ...capabilityCatalog[0],
      managed_tools: ["web_search", "web_search"],
    })).toThrow(/unique|duplicate/i);
  });

  test("enforces UTF-8 goal bytes and rejects secret-bearing ingress", () => {
    expect(agentGoalRequestSchema.parse({ ...validGoal, goal: "g".repeat(4_097) }).goal)
      .toHaveLength(4_097);
    expect(agentGoalRequestSchema.parse({
      ...validGoal,
      goal: "g".repeat(256 * 1_024),
      model_overrides: modelOverrides,
    }).goal)
      .toHaveLength(256 * 1_024);
    expect(() => agentGoalRequestSchema.parse({
      ...validGoal,
      goal: "g".repeat((256 * 1_024) + 1),
    })).toThrow(/byte/i);
    expect(() => agentGoalRequestSchema.parse({ ...validGoal, goal: "Authorization: Bearer secret-value" })).toThrow();
    expect(() => agentGoalRequestSchema.parse({
      ...validGoal,
      constraints: { callback: "https://example.test/file?sig=secret-value" },
    })).toThrow();
  });

  test("snapshots hostile values without invoking accessors", () => {
    expect(() => agentGoalRequestSchema.parse(withGetter("goal"))).toThrow();

    let nestedGetterCalls = 0;
    const context = { ...validContext } as Record<string, unknown>;
    const item = {};
    Object.defineProperty(item, "content", {
      enumerable: true,
      get() {
        nestedGetterCalls += 1;
        return "unsafe";
      },
    });
    context.context_items = [item];
    expect(() => agentContextV2Schema.parse(context)).toThrow();
    expect(nestedGetterCalls).toBe(0);
  });

  test("creates a pre-task V2 request with Utility-allocated artifacts", () => {
    expect(agentPlanRequestV2Schema.parse(validRequest)).toEqual(validRequest);
    expect(() => agentPlanRequestV2Schema.parse({ ...validRequest, pipeline_task_id: "task-1" })).toThrow();
    expect(() => agentPlanRequestV2Schema.parse({
      ...validRequest,
      target_artifacts: [...targetArtifacts, targetArtifacts[0]],
    })).toThrow(/duplicate/i);
    expect(() => agentPlanRequestV2Schema.parse({ ...validRequest, agent_session_id: "task-1" })).toThrow();
    expect(() => agentPlanRequestV2Schema.parse({ ...validRequest, prompt_version: "1" })).toThrow();
    expect(() => agentPlanRequestV2Schema.parse({ ...validRequest, pipeline: { id: "sk-proj-abcdefghijklmnop", version: "1.0.0" } })).toThrow();
    expect(() => agentPlanRequestV2Schema.parse({ ...validRequest, target_artifacts: [{ ...targetArtifacts[0], path: "frames/access_token=secret-value.png" }] })).toThrow();
    expect(agentPlanRequestV2Schema.parse({ ...validRequest, target_artifacts: [{ kind: "video", path: `${"a".repeat(4_090)}.mp4` }] }).target_artifacts).toHaveLength(1);
    expect(() => agentPlanRequestV2Schema.parse({ ...validRequest, target_artifacts: [{ kind: "video", path: `${"a".repeat(4_091)}.mp4` }] })).toThrow();
  });

  test("fits a maximum goal alongside bounded internal request metadata", () => {
    const boundedArtifacts = Array.from({ length: 128 }, (_, index) => ({
      kind: "video",
      path: `agent/output-${index}-${"a".repeat(3_900)}.mp4`,
    }));
    expect(agentPlanRequestV2Schema.parse({
      ...validRequest,
      goal: "g".repeat(256 * 1_024),
      model_overrides: modelOverrides,
      resolved_model_policy: resolvedModelPolicy,
      target_artifacts: boundedArtifacts,
    }).goal).toHaveLength(256 * 1_024);
  });

  test("accepts only bounded unique context and registry snapshots", () => {
    expect(agentContextV2Schema.parse(validContext)).toEqual(validContext);
    expect(() => agentContextV2Schema.parse({ ...validContext, available_pipelines: [validPlan.pipeline, validPlan.pipeline] })).toThrow(/unique/i);
    expect(() => agentContextV2Schema.parse({ ...validContext, available_pipelines: [{ id: "sk-proj-abcdefghijklmnop", version: "1.0.0" }] })).toThrow();
    expect(() => agentContextV2Schema.parse({
      ...validContext,
      available_tools: [...validContext.available_tools, validContext.available_tools[0]],
    })).toThrow(/unique/i);
    expect(() => agentContextV2Schema.parse({
      ...validContext,
      context_items: [...validContext.context_items, validContext.context_items[0]],
    })).toThrow(/unique/i);
    expect(() => agentContextV2Schema.parse({ ...validContext, registry_digest: "not-a-digest" })).toThrow();
    expect(() => agentContextV2Schema.parse({
      ...validContext,
      skill_manifests: [{
        ...validContext.skill_manifests[0],
        instructions: "Authorization: Bearer secret-value",
      }],
    })).toThrow();
  });

  test("parses one untrusted structured candidate and rejects secret output", () => {
    expect(agentPlanCandidateV2Schema.parse(validCandidate)).toEqual(validCandidate);
    expect(() => agentPlanCandidateV2Schema.parse({ ...validCandidate, raw_model_output: "private" })).toThrow();
    expect(() => agentPlanCandidateV2Schema.parse({
      ...validCandidate,
      execution_request: { ...validCandidate.execution_request, api_key: "secret-value" },
    })).toThrow();
    expect(() => agentPlanCandidateV2Schema.parse({ ...validCandidate, execution_request: [] })).toThrow(/object/i);
  });

  test("accepts current runtime candidate results and rejects direct-plan results", () => {
    expect(agentPlanResultSchema.parse({ status: "candidate", candidate: validCandidate })).toEqual({
      status: "candidate", candidate: validCandidate,
    });
    expect(() => agentPlanResultSchema.parse({ status: "planned", plan: validPlan })).toThrow();
    expect(() => agentPlanResultSchema.parse({ status: "candidate", candidate: {
      ...validCandidate, execution_request: { api_key: "secret-value" },
    } })).toThrow();
    expect(agentPlanResultSchema.parse({ status: "disabled", reason: "agent_disabled" })).toEqual({
      status: "disabled", reason: "agent_disabled",
    });
  });

  test("accepts only immutable awaiting-approval bundles", () => {
    expect(agentPlanBundleSchema.parse(validBundle)).toEqual(validBundle);
    expect(agentPlanBundleSchema.parse({
      ...validBundle,
      resolved_model_policy: resolvedModelPolicy,
    })).toMatchObject({ resolved_model_policy: resolvedModelPolicy });
    expect(() => agentPlanBundleSchema.parse({ ...validBundle, status: "started" })).toThrow();
    expect(() => agentPlanBundleSchema.parse({ ...validBundle, bundle_digest: "invalid" })).toThrow();
    expect(() => agentPlanBundleSchema.parse({ ...validBundle, citations: [citation, citation] })).toThrow(/unique/i);
  });

  test("binds approval to the complete bundle, context, budget, and decision", () => {
    const approved = {
      agent_session_id: agentSessionId,
      approval_id: "approval-1",
      budget,
      bundle_digest: validBundle.bundle_digest,
      context_digest: validBundle.context_digest,
      decision: "approved",
      plan_id: planId,
      schema_version: 1,
    } as const;
    expect(agentApprovalDecisionV1Schema.parse(approved)).toEqual(approved);
    expect(agentApprovalDecisionV1Schema.parse({
      ...approved,
      decision: "rejected",
      reason: "The goal needs a shorter duration.",
    })).toMatchObject({ decision: "rejected" });
    expect(() => agentApprovalDecisionV1Schema.parse({ ...approved, context_digest: undefined })).toThrow();
  });

  test("enforces session state payload invariants", () => {
    const base = {
      agent_session_id: agentSessionId,
      created_at: "2026-08-05T08:00:00.000Z",
      goal_request: validGoal,
      revision: 3,
      schema_version: 1,
      updated_at: "2026-08-05T08:01:00.000Z",
    } as const;
    expect(agentSessionSchema.parse({ ...base, bundle: validBundle, status: "awaiting_approval" })).toMatchObject({
      status: "awaiting_approval",
    });
    expect(() => agentSessionSchema.parse({ ...base, status: "awaiting_approval" })).toThrow(/bundle/i);
    expect(agentSessionSchema.parse({
      ...base,
      bundle: validBundle,
      pipeline_task_id: "task_started",
      status: "started",
    })).toMatchObject({ pipeline_task_id: "task_started", status: "started" });
    expect(() => agentSessionSchema.parse({ ...base, pipeline_task_id: "task_started", status: "planning" })).toThrow();
    expect(agentSessionSchema.parse({
      ...base,
      error: { code: "provider_error", retryable: true },
      status: "failed",
    })).toMatchObject({ status: "failed" });
    const diagnostic = {
      reason: "model_output_schema_mismatch",
      schema_version: 1,
      stage: "plan_validation",
    } as const;
    expect(agentPublicErrorSchema.parse({
      code: "invalid_model_output",
      diagnostic,
      retryable: true,
    })).toEqual({
      code: "invalid_model_output",
      diagnostic,
      retryable: true,
    });
    expect(agentPublicErrorSchema.parse({
      code: "provider_error",
      retryable: true,
    })).toEqual({ code: "provider_error", retryable: true });
    expect(() => agentPublicErrorSchema.parse({
      code: "provider_error",
      diagnostic: { ...diagnostic, detail: "Authorization: Bearer secret" },
      retryable: true,
    })).toThrow();
    expect(() => agentPublicErrorSchema.parse({
      code: "provider_error",
      diagnostic: { ...diagnostic, reason: "raw_provider_message" },
      retryable: true,
    })).toThrow();
    expect(agentSessionSchema.parse({
      ...base,
      error: { code: "invalid_model_output", diagnostic, retryable: true },
      status: "failed",
    })).toMatchObject({ error: { diagnostic } });
    expect(agentSessionSchema.parse({
      ...base,
      error: {
        capability: "vision",
        code: "execution_model_unavailable",
        retryable: false,
      },
      status: "failed",
    })).toMatchObject({
      error: { capability: "vision", code: "execution_model_unavailable" },
    });
    expect(() => agentSessionSchema.parse({
      ...base,
      error: { code: "execution_model_unavailable", retryable: false },
      status: "failed",
    })).toThrow(/capability/i);
    expect(() => agentSessionSchema.parse({
      ...base,
      error: { capability: "text", code: "provider_error", retryable: true },
      status: "failed",
    })).toThrow(/capability/i);
    expect(() => agentSessionSchema.parse({
      ...base,
      error: { code: "provider_error", message: "raw provider response: private", retryable: true },
      status: "failed",
    })).toThrow();
  });

  test("returns disabled when the current planning runtime is not configured", async () => {
    await expect(new NullAgentRuntime().plan(
      agentPlanRequestV2Schema.parse(validRequest),
      agentContextV2Schema.parse(validContext),
      { signal: new AbortController().signal },
    )).resolves.toEqual({ reason: "agent_disabled", status: "disabled" });
  });
});

test("retains bounded production route evidence only for the exact catalog model",()=>{
 const entry=capabilityCatalog[0]!,descriptor={schema_version:1,mapping_version:"production-routes-1",adapter:{id:"characterized-video",version:"1.0.0"},model_id:entry.model_id,model_version:"reviewed",capability:"video",routes:[{id:"first-frame",subjects:["human","animal"],inputs:[{role:"first_frame",min:1,max:1,media_types:["image/png"],max_bytes:16777216,streaming:false}],max_total_bytes:16777216,reference_derivation:false,lip_sync:"none",duration_parameter:"duration",duration_seconds:[2,3,4,5]}]};
 const input={...entry,production_capabilities:[descriptor]};expect(agentCapabilityCatalogEntrySchema.parse(input)).toEqual(input);
 expect(()=>agentCapabilityCatalogEntrySchema.parse({...input,production_capabilities:[{...descriptor,model_id:"another-model"}]})).toThrow();
 expect(()=>agentCapabilityCatalogEntrySchema.parse({...input,production_capabilities:[descriptor,descriptor]})).toThrow();
 expect(()=>agentCapabilityCatalogEntrySchema.parse({...input,production_capabilities:[{...descriptor,workflow_binding:{workflow_id:"unrelated",workflow_digest:"a".repeat(64),inputs:[{role:"source_video",parameter:"video",source:"resource"},{role:"driving_audio",parameter:"audio",source:"resource"}]}}]})).toThrow();
});
