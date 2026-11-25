import {DEFAULT_CREATION_ANALYSIS_LIMITS} from "@onepix/domain";
import {
  agentContextV2Schema,
  agentPlanRequestV2Schema,
  agentToolMetadataSchema,
  constraintsSchema,
  type AgentCapabilityCatalogV1,
} from "@onepix/agent-contracts";
import { createStandardInput } from "@onepix/application";
import { templateBundleRefSchema } from "@onepix/domain";
import {
  ContextAssembler,
  AgentExecutionModelUnavailableError,
  PlanValidator,
  assertExecutionSelectionsMatchPolicy,
  canonicalSha256,
  creationPlanningWorkSnapshot,
  executionInputValidationDiagnostic,
  parseAgentExecutionRequest,
} from "@onepix/agent-planning";
import {
  DeterministicTokenRetriever,
  InMemoryDocumentStore,
  sha256Utf8,
} from "@onepix/retrieval";
import { SkillRegistry } from "@onepix/skills";
import { ToolRegistry, type ToolDefinition } from "@onepix/tools";
import { describe, expect, test } from "vitest";
import { z } from "zod";

import { createAgentCreationReviewedDataset } from "./fixtures/agent-creation-cases.js";
import { creationFixture } from "../../application/test/creation-fixture.js";
import { planningValidationFeedback } from "../src/planning-validation-diagnostic.js";

const modelDigest = "e".repeat(64);
const promptDigest = "f".repeat(64);
const sessionId = `agt_${"3".repeat(32)}`;
const pipeline = { id: "standard", version: "1.0.0" } as const;
const primarySkill = { id: "script-to-video", version: "1.0.0" } as const;
const secondarySkill = { id: "analysis-only", version: "1.0.0" } as const;
const targetArtifact = {
  kind: "video",
  path: "agent/agt_33333333333333333333333333333333/output.mp4",
} as const;
const productionProfile = "provider_profile_01j00000000000000000000000";
const stagingProfile = "provider_profile_01j00000000000000000000001";
const exactSelection = {
  model_id: "omni-model",
  profile_id: productionProfile,
  provider_id: "reviewed-provider",
} as const;
const alternateTextSelection = {
  ...exactSelection,
  model_id: "alternate-text-model",
} as const;
const alternateVideoSelection = {
  ...exactSelection,
  model_id: "alternate-video-model",
} as const;
const capabilityCatalog = [
  {
    alias: "Production",
    capabilities: ["image", "speech", "text", "transcription", "video", "vision"],
    model_display_name: "Omni model",
    model_id: "omni-model",
    profile_id: productionProfile,
    provider_display_name: "Reviewed provider",
    provider_id: "reviewed-provider",
  },
  {
    alias: "Production",
    capabilities: ["video"],
    model_display_name: "Alternate video model",
    model_id: alternateVideoSelection.model_id,
    profile_id: productionProfile,
    provider_display_name: "Reviewed provider",
    provider_id: "reviewed-provider",
  },
  {
    alias: "Production",
    capabilities: ["text"],
    model_display_name: "Alternate text model",
    model_id: alternateTextSelection.model_id,
    profile_id: productionProfile,
    provider_display_name: "Reviewed provider",
    provider_id: "reviewed-provider",
  },
  {
    alias: "Staging",
    capabilities: ["image"],
    model_display_name: "Omni model",
    model_id: "omni-model",
    profile_id: stagingProfile,
    provider_display_name: "Reviewed provider",
    provider_id: "reviewed-provider",
  },
  {
    alias: "Production",
    capabilities: ["speech"],
    model_display_name: "Omni model",
    model_id: "omni-model",
    profile_id: productionProfile,
    provider_display_name: "Reviewed provider",
    provider_id: "reviewed-provider",
    workflow: { display_name: "Reviewed Speech", workflow_id: "speech-reviewed" },
  },
] as const;

const budget = {
  max_approval_points: 1,
  max_cost_microunits: 25_000,
  max_time_ms: 60_000,
  max_tool_calls: 2,
} as const;

const request = agentPlanRequestV2Schema.parse({
  agent_session_id: sessionId,
  budget,
  capability_requirements: ["video-generation"],
  constraints: { aspect_ratio: "9:16", language: "en" },
  context_scopes: [{ id: "launch", kind: "project" }],
  goal: "Create a concise launch video from the approved brief.",
  pipeline,
  prompt_version: "1.0.0",
  resolved_model_policy: {
    execution: {
      image: exactSelection,
      speech: exactSelection,
      text: exactSelection,
      transcription: exactSelection,
      video: exactSelection,
      vision: exactSelection,
    },
    planning: exactSelection,
    schema_version: 1,
  },
  schema_version: 2,
  skill_set_version: "1.0.0",
  target_artifacts: [targetArtifact],
});

const template = templateBundleRefSchema.parse({
  digest: "d".repeat(64),
  id: "onepix.1080x1920.agent-validation",
  version: "1.0.0",
});

const standardInput = createStandardInput({
  mode: "fixed",
  schema_version: 2,
  speech: {
    mode: "direct",
    selection: exactSelection,
    speed: 1,
    voice_id: "voice-reviewed",
  },
  text: "Launch the approved product in one concise scene.",
  text_selection: exactSelection,
  visual: exactSelection,
}, { defaultTemplate: template });

function definition(
  id: string,
  policy: Pick<ToolDefinition<{ value: string }, { value: string }>, "approval" | "idempotency" | "sideEffect">,
): ToolDefinition<{ value: string }, { value: string }> {
  return {
    ...policy,
    async execute(input) {
      return input;
    },
    id,
    inputSchema: z.object({ value: z.string() }).strict(),
    outputSchema: z.object({ value: z.string() }).strict(),
    version: "1.0.0",
  };
}

const definitions = [
  definition("content.generate", { approval: "never", idempotency: "safe", sideEffect: "none" }),
  definition("video.render", { approval: "conditional", idempotency: "keyed", sideEffect: "local-write" }),
  definition("metadata.read", { approval: "never", idempotency: "safe", sideEffect: "none" }),
] as const;

function metadata(
  id: string,
  policy: Pick<(typeof definitions)[number], "approval" | "idempotency" | "sideEffect">,
  stages: readonly ["generate_content" | "finalize"],
) {
  return agentToolMetadataSchema.parse({
    approval: policy.approval,
    description: `Reviewed metadata for ${id}.`,
    id,
    idempotency: policy.idempotency,
    input_schema_digest: "a".repeat(64),
    output_schema_digest: "b".repeat(64),
    side_effect: policy.sideEffect,
    stages,
    version: "1.0.0",
  });
}

const toolMetadata = [
  metadata("content.generate", definitions[0], ["generate_content"]),
  metadata("video.render", definitions[1], ["finalize"]),
  metadata("metadata.read", definitions[2], ["generate_content"]),
];

const objectSchema = {
  additionalProperties: false,
  properties: {},
  type: "object",
} as const;

const skillManifests = [
  {
    allowed_tools: [
      { id: "content.generate", version: "1.0.0" },
      { id: "video.render", version: "1.0.0" },
    ],
    execution: {
      allowed_commands: [
        { id: "content.generate", version: "1.0.0" },
        { id: "video.render", version: "1.0.0" },
      ],
      completion_artifact_kinds: ["video"],
      max_retries: 1,
      max_turns: 4,
      worker_role: "script-to-video-worker",
    },
    id: primarySkill.id,
    input_schema: objectSchema,
    instructions: "Plan one standard video and require approval before local rendering.",
    output_schema: objectSchema,
    retrieval_scopes: ["project"],
    schema_version: 1,
    version: primarySkill.version,
  },
  {
    allowed_tools: [{ id: "metadata.read", version: "1.0.0" }],
    execution: {
      allowed_commands: [{ id: "metadata.read", version: "1.0.0" }],
      completion_artifact_kinds: ["metadata"],
      max_retries: 1,
      max_turns: 4,
      worker_role: "analysis-worker",
    },
    id: secondarySkill.id,
    input_schema: objectSchema,
    instructions: "Read reviewed metadata without producing artifacts.",
    output_schema: objectSchema,
    retrieval_scopes: ["project"],
    schema_version: 1,
    version: secondarySkill.version,
  },
] as const;

const plan = {
  approval_points: [
    {
      checkpoint_id: "review-render",
      description: "Approve the local render request.",
      stage: "finalize",
    },
  ],
  budget,
  capability_requirements: ["video-generation"],
  constraints: request.constraints,
  estimates: {
    approval_points: 1,
    cost_microunits: 10_000,
    time_ms: 30_000,
    tool_calls: 2,
  },
  max_steps: 2,
  pipeline,
  schema_version: 1,
  steps: [
    {
      description: "Generate the approved content.",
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
  target_artifacts: [targetArtifact],
} as const;

async function fixture(catalog: AgentCapabilityCatalogV1 = capabilityCatalog) {
  const tools = new ToolRegistry(definitions);
  const skills = new SkillRegistry(tools, skillManifests);
  const documents = new InMemoryDocumentStore();
  const content = "The approved launch brief requires concise language.";
  await documents.put({
    content,
    content_sha256: await sha256Utf8(content),
    id: "launch-brief",
    schema_version: 1,
    scope: "project:launch",
  });
  const assembled = await new ContextAssembler({
    documents,
    retriever: new DeterministicTokenRetriever(documents),
    skills,
    tools,
  }).assemble({
    available_pipelines: [pipeline],
    capability_catalog: catalog,
    max_context_bytes: 512 * 1_024,
    prompt_digest: promptDigest,
    request,
    selected_skills: [primarySkill, secondarySkill],
    tool_metadata: toolMetadata,
  });
  const citations = assembled.context.context_items.flatMap((item) =>
    item.citation === undefined ? [] : [item.citation]
  );
  const candidate = {
    citations,
    execution_request: { input: standardInput, kind: "standard" },
    model_digest: modelDigest,
    plan,
    schema_version: 2,
    skill: primarySkill,
  } as const;
  return {
    candidate,
    validation: {
      context: assembled.context,
      expected_model_digest: modelDigest,
      request,
    },
  };
}

async function contextWithCatalog(
  context: z.output<typeof agentContextV2Schema>,
  catalog: AgentCapabilityCatalogV1,
) {
  const registry_digest = await canonicalSha256({
    capability_catalog: catalog,
    pipelines: context.available_pipelines,
    skills: context.available_skills,
    tools: context.available_tools,
  });
  const withoutContextDigest = {
    ...context,
    capability_catalog: catalog,
    registry_digest,
  };
  const { context_digest: ignored, ...digestInput } = withoutContextDigest;
  void ignored;
  return agentContextV2Schema.parse({
    ...withoutContextDigest,
    context_digest: await canonicalSha256(digestInput),
  });
}

async function contextWithPolicy(
  context: z.output<typeof agentContextV2Schema>,
  nextRequest: z.output<typeof agentPlanRequestV2Schema>,
) {
  const {
    context_digest: oldContextDigest,
    resolved_model_policy: oldResolvedModelPolicy,
    ...baseContext
  } = context;
  void oldContextDigest;
  void oldResolvedModelPolicy;
  const withoutContextDigest = {
    ...baseContext,
    ...(nextRequest.resolved_model_policy === undefined
      ? {}
      : { resolved_model_policy: nextRequest.resolved_model_policy }),
  };
  return agentContextV2Schema.parse({
    ...withoutContextDigest,
    context_digest: await canonicalSha256(withoutContextDigest),
  });
}

function withPlan(candidate: Awaited<ReturnType<typeof fixture>>["candidate"], nextPlan: unknown) {
  return { ...candidate, plan: nextPlan };
}

describe("Agent PlanValidator", () => {
  test.each([
    { role: "reference_image", supported: false, firstFrame: false, error: "video_role_unsupported" },
    { role: "reference_image", supported: true, firstFrame: false },
    { role: "last_frame", supported: true, firstFrame: false, error: "last_frame_requires_first" },
    { role: "last_frame", supported: true, firstFrame: true },
  ] as const)("validates locked Standard $role with support=$supported and first frame=$firstFrame", async ({ role, supported, firstFrame, ...outcome }) => {
    const catalog = capabilityCatalog.map((entry, index) => index === 0 ? {
      ...entry, video_input_roles: supported ? [role, "first_frame" as const] : ["first_frame" as const],
      ...(role === "last_frame" ? { direct_video: {
        max_reference_images: 0, max_reference_audio: 0, frames_and_references: "separate" as const,
        last_frame_requires_first: true, audio_reference_requires_image: false, native_audio: true, default_generate_audio: true,
        output_sizes: [{ width: 1280, height: 720 }], min_duration_seconds: 1, max_duration_seconds: 20,
      } } : {}),
    } : entry);
    const { candidate, validation } = await fixture(catalog);
    const document = creationFixture();
    const shot = document.shots[0]!;
    document.continuity = { schema_version: 1, requirements: [], voice_pins: [],
      visual_pins: [{ id: "portrait", kind: "character", artifact: { id: "image_a", revision: 0 }, locked: true }] };
    shot.continuity = { visuals: [{ pin_id: "portrait", role }] };
    if (firstFrame) {
      document.continuity.visual_pins.push({ id: "start", kind: "reference", artifact: { id: "image_a", revision: 0 }, locked: false });
      shot.continuity.visuals.push({ pin_id: "start", role: "first_frame" });
    }
    const constraints = constraintsSchema.parse({ ...validation.request.constraints, creation_work: await creationPlanningWorkSnapshot(document) });
    const result = new PlanValidator().validate({
      ...candidate, plan: { ...candidate.plan, constraints },
      execution_request: { kind: "standard", input: { ...standardInput,
        authoring: { schema_version: 1, narration: true, visual_kind: "video", shots: [
          { id: shot.id, visual_kind: "video", selection: exactSelection },
        ] },
      } },
    }, { ...validation, request: { ...validation.request, constraints } });
    if ("error" in outcome) await expect(result).rejects.toThrow(outcome.error);
    else await expect(result).resolves.toMatchObject({ status: "awaiting_approval" });
  });

  test("reviews only native video sizes proven for the exact selected direct model",async()=>{
    const low={width:1280,height:720},high={width:1920,height:1080};
    const catalog = capabilityCatalog.map((entry,index) => index===0 ? {...entry,video_input_roles:["reference_image" as const],
      direct_video:{max_reference_images:2,max_reference_audio:0,frames_and_references:"separate" as const,
        last_frame_requires_first:true,audio_reference_requires_image:false,native_audio:true,default_generate_audio:true,
        output_sizes:[low],min_duration_seconds:4,max_duration_seconds:30}} : entry);
    const {candidate,validation} = await fixture(catalog);
    const validator = new PlanValidator();
    const review = (video_size:typeof low)=>validator.validate({...candidate,execution_request:{kind:"standard",
      input:{...standardInput,authoring:{schema_version:1,narration:true,visual_kind:"video",shots:[
        {id:"graphic",visual_kind:"graphic"},
        {id:"low",visual_kind:"video",video_size,selection:exactSelection},
      ]}}}},validation);
    await expect(review(low)).resolves.toMatchObject({status:"awaiting_approval"});
    const error=await review(high).catch((failure:unknown)=>failure);
    expect(error).toMatchObject({code:"invalid_model_output",retryable:true,diagnostic:{stage:"plan_validation",reason:"model_output_schema_mismatch"}});
    expect(planningValidationFeedback(error,"validation")).toEqual({
      schema_version:1,boundary:"validation",kind:"validation",
      issues:[{code:"invalid_value",path:["execution_request","input","authoring","shots",1,"video_size"]}],
    });
    expect(executionInputValidationDiagnostic(error)).toMatchObject({
      issues:[{code:"invalid_value",path:["input","authoring","shots",1,"video_size"]}],
    });
  });
  test("locates an unsupported native size inside the original Batch configuration",async()=>{
    const {valid_cases}=await createAgentCreationReviewedDataset();
    const original=valid_cases.find(row=>row.expected_execution_request.kind==="batch")?.expected_execution_request;
    if(original?.kind!=="batch")throw Error("Batch fixture required");
    const execution=parseAgentExecutionRequest({...original,input:{...original.input,configuration:{...original.input.configuration,
      authoring:{schema_version:1,narration:true,visual_kind:"video",shots:[
        {id:"graphic",visual_kind:"graphic"},
        {id:"video",visual_kind:"video",video_size:{width:1920,height:1080},selection:exactSelection},
      ]},
    }}});
    let error:unknown;
    try{assertExecutionSelectionsMatchPolicy(execution,{capability_catalog:capabilityCatalog});}
    catch(failure){error=failure;}
    expect(executionInputValidationDiagnostic(error)).toMatchObject({
      issues:[{code:"invalid_value",path:["input","configuration","authoring","shots",1,"video_size"]}],
    });
  });
  test("binds a valid candidate into one stable awaiting-approval bundle", async () => {
    const { candidate, validation } = await fixture();
    const validator = new PlanValidator();
    const first = await validator.validate(candidate, validation);
    const second = await validator.validate(candidate, validation);

    expect(first).toEqual(second);
    expect(first.status).toBe("awaiting_approval");
    expect(first.plan_id).toMatch(/^pln_[a-f0-9]{32}$/u);
    expect(first.bundle_digest).toMatch(/^[a-f0-9]{64}$/u);
    expect(first.execution_request).toEqual({ input: standardInput, kind: "standard" });
    expect(first.resolved_model_policy).toEqual(validation.request.resolved_model_policy);
    expect(Object.isFrozen(first.execution_request)).toBe(true);
    expect(Object.isFrozen(first.execution_request.input)).toBe(true);
    expect(first.skill).toEqual(primarySkill);
    await expect(validator.revalidateBundle(first, validation)).resolves.toEqual(first);
  });

  test("binds fresh legacy amounts to the request while rejecting stored budget changes", async () => {
    const { candidate, validation } = await fixture();
    const validator = new PlanValidator();
    const original = await validator.validate(candidate, validation);
    const changedAmount = { ...candidate.plan.budget, max_cost_microunits: 30_000 };

    await expect(validator.validate(withPlan(candidate, {
      ...candidate.plan,
      budget: changedAmount,
    }), validation)).resolves.toEqual(original);
    expect(original.plan.budget).toEqual(validation.request.budget);

    const { bundle_digest: _digest, ...retained } = original;
    const tampered = { ...retained, plan: { ...retained.plan, budget: changedAmount } };
    await expect(validator.revalidateBundle({
      ...tampered,
      bundle_digest: await canonicalSha256(tampered),
    }, validation)).rejects.toThrow(/stale/i);
  });

  test.each(["identity", "duration", "fps", "omitted", "oversized"] as const)("rejects %s drift from the original work before approval", async drift => {
    const { candidate, validation } = await fixture();
    const output = { schema_version: 1 as const, width: 720, height: 1280, fps: { numerator: 30, denominator: 1 }, duration_frames: 150, duration_tolerance_frames: 0 };
    const originalShot = { id: "shot_1", duration_frames: 150, locked: { visual: false, duration: true, caption: false } };
    const work = { schema_version: 1, id: "work_original", revision: 2, output,
      shots: drift === "oversized" ? Array.from({ length: 65 }, (_, index) => ({ ...originalShot, id: `shot_${index}` })) : [originalShot] };
    const constraints = { ...validation.request.constraints, creation_work: work };
    const authoring = { schema_version: 1 as const, narration: true, visual_kind: "image" as const,
      output: drift === "fps" ? { ...output, fps: { numerator: 24, denominator: 1 } } : drift === "duration" ? { ...output, duration_frames: 149 } : output,
      shots: [{ id: drift === "identity" ? "shot-01" : "shot_1", visual_kind: "image" as const, duration_frames: drift === "duration" ? 149 : 150 }] };
    const input = { ...standardInput, ...(drift === "omitted" ? {} : { authoring }) };
    await expect(new PlanValidator().validate({ ...candidate, plan: { ...candidate.plan, constraints }, execution_request: { kind: "standard", input } },
      { ...validation, request: { ...validation.request, constraints } })).rejects.toThrow(drift === "identity" || drift === "omitted" ? /stable shot identities/u : drift === "duration" || drift === "fps" ? /locked shot frame clock/u : undefined);
  });

  test("accepts exact original shot identity and locked frame clock", async () => {
    const { candidate, validation } = await fixture();
    const output = { schema_version: 1 as const, width: 720, height: 1280, fps: { numerator: 30, denominator: 1 }, duration_frames: 150, duration_tolerance_frames: 0 };
    const work = { schema_version: 1, id: "work_original", revision: 2, output, shots: [{ id: "shot_1", duration_frames: 150, locked: { visual: false, duration: true, caption: false } }] };
    const constraints = { ...validation.request.constraints, creation_work: work };
    const input = { ...standardInput, authoring: { schema_version: 1, narration: true, visual_kind: "image", output, shots: [{ id: "shot_1", visual_kind: "image", duration_frames: 150 }] } };
    await expect(new PlanValidator().validate({ ...candidate, plan: { ...candidate.plan, constraints }, execution_request: { kind: "standard", input } },
      { ...validation, request: { ...validation.request, constraints } })).resolves.toMatchObject({ status: "awaiting_approval", execution_request: { input: { authoring: { shots: [{ id: "shot_1", duration_frames: 150 }] } } } });
  });

  test("persists external research context in the approval bundle for exact replay", async () => {
    const { candidate, validation } = await fixture();
    const content = JSON.stringify({ schema_version: 1, type: "external-research-source" });
    const contentDigest = await sha256Utf8(content);
    const researchItem = {
      content,
      content_digest: contentDigest,
      scope: { id: "external-research", kind: "episodic" as const },
      stable_id: `research.source.source_${"a".repeat(16)}`,
      truncated: false,
    };
    const { context_digest: _previousDigest, ...baseContext } = validation.context;
    const contextWithoutDigest = {
      ...baseContext,
      context_items: [...baseContext.context_items, researchItem].sort((left, right) =>
        left.stable_id.localeCompare(right.stable_id)
      ),
    };
    const researchValidation = {
      ...validation,
      context: agentContextV2Schema.parse({
        ...contextWithoutDigest,
        context_digest: await canonicalSha256(contextWithoutDigest),
      }),
    };
    const validator = new PlanValidator();

    const bundle = await validator.validate(candidate, researchValidation);

    expect(bundle.research_context_items).toEqual([researchItem]);
    await expect(validator.revalidateBundle(bundle, researchValidation)).resolves.toEqual(bundle);
  });

  test("rejects exact selection, capability, and workflow mismatches", async () => {
    const { candidate, validation } = await fixture();
    const validator = new PlanValidator();
    const withInput = (input: unknown) => ({
      ...candidate,
      execution_request: { input, kind: "standard" },
    });

    await expect(validator.validate(withInput({
      ...standardInput,
      text_selection: {
        ...standardInput.text_selection,
        profile_id: "provider_profile_01j00000000000000000000002",
      },
    }), validation)).rejects.toThrow(/text/i);
    await expect(validator.validate(withInput({
      ...standardInput,
      text_selection: {
        ...standardInput.text_selection,
        profile_id: stagingProfile,
      },
    }), validation)).rejects.toThrow(/text/i);
    await expect(validator.validate(withInput({
      ...standardInput,
      speech: {
        ...standardInput.speech,
        mode: "workflow",
        selection: {
          ...standardInput.speech!.selection,
          workflow_id: "speech-invented",
        },
      },
    }), validation)).rejects.toThrow(/speech/i);
  });

  test("rejects a reviewed but policy-mismatched selection with a capability-only error", async () => {
    const { candidate, validation } = await fixture();
    const error = await new PlanValidator().validate({
      ...candidate,
      execution_request: {
        input: { ...standardInput, text_selection: alternateTextSelection },
        kind: "standard",
      },
    }, validation).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/text/i);
    expect((error as Error).message).not.toMatch(
      /reviewed-provider|alternate-text-model|provider_profile|https?:|secret/i,
    );
  });

  test("accepts only trusted catalog selections for an automatic execution capability", async () => {
    const { candidate, validation } = await fixture();
    const lockedExecution = { ...validation.request.resolved_model_policy!.execution };
    delete lockedExecution.image;
    delete lockedExecution.video;
    const nextRequest = agentPlanRequestV2Schema.parse({
      ...validation.request,
      resolved_model_policy: {
        automatic_execution: ["image", "video"],
        execution: lockedExecution,
        planning: exactSelection,
        schema_version: 2,
      },
    });
    const context = await contextWithPolicy(validation.context, nextRequest);
    const automaticVisual = {
      ...exactSelection,
      profile_id: stagingProfile,
    } as const;

    await expect(new PlanValidator().validate({
      ...candidate,
      execution_request: {
        input: { ...standardInput, visual: automaticVisual },
        kind: "standard",
      },
    }, {
      ...validation,
      context,
      request: nextRequest,
    })).resolves.toMatchObject({ status: "awaiting_approval" });

    await expect(new PlanValidator().validate({
      ...candidate,
      execution_request: {
        input: { ...standardInput, visual: alternateTextSelection },
        kind: "standard",
      },
    }, {
      ...validation,
      context,
      request: nextRequest,
    })).rejects.toThrow(/image|video/i);
  });

  test("rejects a used capability with no effective policy selection", async () => {
    const { candidate, validation } = await fixture();
    const nextRequest = agentPlanRequestV2Schema.parse({
      ...validation.request,
      resolved_model_policy: {
        ...validation.request.resolved_model_policy!,
        execution: {
          image: exactSelection,
          text: exactSelection,
          transcription: exactSelection,
          video: exactSelection,
          vision: exactSelection,
        },
      },
    });
    const assembled = await contextWithPolicy(validation.context, nextRequest);
    const error = await new PlanValidator().validate(candidate, {
      ...validation,
      context: assembled,
      request: nextRequest,
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/speech/i);
    expect((error as Error).message).not.toMatch(
      /reviewed-provider|omni-model|provider_profile|https?:|secret/i,
    );
  });

  test("rejects workflow identity drift with the used capability only", async () => {
    const { candidate, validation } = await fixture();
    const error = await new PlanValidator().validate({
      ...candidate,
      execution_request: {
        input: {
          ...standardInput,
          speech: {
            ...standardInput.speech,
            mode: "workflow",
            selection: { ...exactSelection, workflow_id: "speech-reviewed" },
          },
        },
        kind: "standard",
      },
    }, validation).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/speech/i);
    expect((error as Error).message).not.toMatch(
      /reviewed-provider|speech-reviewed|omni-model|provider_profile|https?:|secret/i,
    );
  });

  test("accepts a multimodal visual selection when either declared capability policy matches", async () => {
    const { candidate, validation } = await fixture();
    const nextRequest = agentPlanRequestV2Schema.parse({
      ...validation.request,
      resolved_model_policy: {
        ...validation.request.resolved_model_policy!,
        execution: {
          ...validation.request.resolved_model_policy!.execution,
          image: exactSelection,
          video: alternateVideoSelection,
        },
      },
    });
    const context = await contextWithPolicy(validation.context, nextRequest);

    await expect(new PlanValidator().validate(candidate, {
      ...validation,
      context,
      request: nextRequest,
    })).resolves.toMatchObject({ status: "awaiting_approval" });
  });

  test.each([
    {
      execution: {
        speech: exactSelection,
        text: exactSelection,
        transcription: exactSelection,
        vision: exactSelection,
      },
      expectedCapability: "image",
      name: "both visual policies are absent",
    },
    {
      execution: {
        image: {
          ...exactSelection,
          profile_id: stagingProfile,
        },
        speech: exactSelection,
        text: exactSelection,
        transcription: exactSelection,
        video: alternateVideoSelection,
        vision: exactSelection,
      },
      expectedCapability: "image",
      name: "both visual policies differ",
    },
  ] as const)("rejects a multimodal visual when $name", async ({ execution, expectedCapability }) => {
    const { candidate, validation } = await fixture();
    const nextRequest = agentPlanRequestV2Schema.parse({
      ...validation.request,
      resolved_model_policy: {
        ...validation.request.resolved_model_policy!,
        execution,
      },
    });
    const context = await contextWithPolicy(validation.context, nextRequest);
    const error = await new PlanValidator().validate(candidate, {
      ...validation,
      context,
      request: nextRequest,
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AgentExecutionModelUnavailableError);
    expect(error).toMatchObject({ capability: expectedCapability });
    expect((error as Error).message).not.toMatch(
      /reviewed-provider|omni-model|alternate-video|provider_profile|https?:|secret/i,
    );
  });

  test("keeps a legacy reviewed request without resolved policy replayable", async () => {
    const { candidate, validation } = await fixture();
    const { resolved_model_policy: ignored, ...legacyRequestInput } = validation.request;
    void ignored;
    const legacyRequest = agentPlanRequestV2Schema.parse(legacyRequestInput);
    const legacyContext = await contextWithPolicy(validation.context, legacyRequest);

    const validator = new PlanValidator();
    const legacyValidation = {
      ...validation,
      context: legacyContext,
      request: legacyRequest,
    };
    const legacyBundle = await validator.validate(candidate, legacyValidation);

    expect(legacyBundle).not.toHaveProperty("resolved_model_policy");
    await expect(validator.revalidateBundle(legacyBundle, legacyValidation))
      .resolves.toEqual(legacyBundle);
    await expect(validator.revalidateBundle(legacyBundle, {
      ...legacyValidation,
      expected_model_digest: "0".repeat(64),
    })).rejects.toThrow(/model/i);
  });

  test("never downgrades a policy-provenanced bundle to legacy validation", async () => {
    const { candidate, validation } = await fixture();
    const validator = new PlanValidator();
    const bundle = await validator.validate(candidate, validation);
    const { resolved_model_policy: ignored, ...legacyRequestInput } = validation.request;
    void ignored;
    const legacyRequest = agentPlanRequestV2Schema.parse(legacyRequestInput);
    const legacyContext = await contextWithPolicy(validation.context, legacyRequest);

    await expect(validator.revalidateBundle(bundle, {
      ...validation,
      context: legacyContext,
      request: legacyRequest,
    })).rejects.toThrow(/stale/i);
  });

  test("checks transcription before accepting an audio-transcription request", async () => {
    const { candidate, validation } = await fixture();
    const requestWithoutTranscription = agentPlanRequestV2Schema.parse({
      ...validation.request,
      resolved_model_policy: {
        ...validation.request.resolved_model_policy!,
        execution: {
          image: exactSelection,
          speech: exactSelection,
          text: exactSelection,
          video: exactSelection,
          vision: exactSelection,
        },
      },
    });
    const context = await contextWithPolicy(validation.context, requestWithoutTranscription);
    const error = await new PlanValidator().validate({
      ...candidate,
      execution_request: {
        input: {
          audio: {
            digest: "9".repeat(64),
            id: "res_00000000000000000000000009",
            schema_version: 1,
            task_id: "task_agent_plan",
          },
          language_hints: ["en"],
          schema_version: 1,
          selection: exactSelection,
        },
        kind: "audio-transcription",
      },
    }, {
      ...validation,
      context,
      request: requestWithoutTranscription,
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(AgentExecutionModelUnavailableError);
    expect(error).toMatchObject({ capability: "transcription" });
    expect((error as Error).message).toMatch(/transcription/i);
    expect((error as Error).message).not.toMatch(
      /reviewed-provider|omni-model|provider_profile|https?:|secret/i,
    );
  });

  test("rejects a reviewed bundle against a newer safe catalog", async () => {
    const original = await fixture();
    const validator = new PlanValidator();
    const bundle = await validator.validate(original.candidate, original.validation);
    const newer = await fixture(capabilityCatalog.map((entry, index) =>
      index === 0 ? { ...entry, alias: "Production renamed" } : entry
    ));

    await expect(validator.revalidateBundle(bundle, newer.validation)).rejects.toThrow(/stale/i);
  });

  test("enumerates every consumed specialized exact selection", async () => {
    const dataset = await createAgentCreationReviewedDataset();
    const validator = new PlanValidator();
    const missingProfile = "provider_profile_01j00000000000000000000009";
    const specialized = dataset.valid_cases;
    for (const reviewed of specialized) {
      const original = reviewed.expected_execution_request;
      const inputs: Array<{ readonly capability: string; readonly input: unknown }> = [];
      switch (original.kind) {
        case "standard":
          inputs.push(
            { capability: "text", input: { ...original.input, text_selection: { ...original.input.text_selection, profile_id: missingProfile } } },
            { capability: "speech", input: { ...original.input, speech: { ...original.input.speech, selection: { ...original.input.speech!.selection, profile_id: missingProfile } } } },
            { capability: "image|video", input: { ...original.input, visual: { ...original.input.visual, profile_id: missingProfile } } },
          );
          break;
        case "batch":
          inputs.push(
            { capability: "text", input: { ...original.input, configuration: { ...original.input.configuration, text_selection: { ...original.input.configuration.text_selection, profile_id: missingProfile } } } },
            { capability: "speech", input: { ...original.input, configuration: { ...original.input.configuration, speech: { ...original.input.configuration.speech, selection: { ...original.input.configuration.speech!.selection, profile_id: missingProfile } } } } },
            { capability: "image|video", input: { ...original.input, configuration: { ...original.input.configuration, visual: { ...original.input.configuration.visual, profile_id: missingProfile } } } },
          );
          break;
        case "asset-based":
          inputs.push(
            { capability: "vision", input: { ...original.input, analysis_selection: { ...original.input.analysis_selection, profile_id: missingProfile } } },
            { capability: "text", input: { ...original.input, text_selection: { ...original.input.text_selection, profile_id: missingProfile } } },
            { capability: "speech", input: { ...original.input, speech: { ...original.input.speech, selection: { ...original.input.speech!.selection, profile_id: missingProfile } } } },
            { capability: "video", input: {
              ...original.input,
              animation: {
                mode: "provider",
                parameters: {},
                selection: { ...original.input.text_selection, profile_id: missingProfile },
              },
            } },
          );
          break;
        case "digital-human": {
          inputs.push(
            { capability: "text", input: { ...original.input, text_selection: { ...original.input.text_selection, profile_id: missingProfile } } },
            { capability: "speech", input: { ...original.input, speech: { ...original.input.speech, selection: { ...original.input.speech!.selection, profile_id: missingProfile } } } },
            { capability: "video", input: { ...original.input, video: { ...original.input.video, selection: { ...original.input.video.selection, profile_id: missingProfile } } } },
          );
          const product = {
            ...original.input,
            mode: "product",
            presenter: {
              parameters: {},
              selection: { ...original.input.text_selection, profile_id: missingProfile },
            },
            product: {
              ...original.input.character,
              digest: "9".repeat(64),
              id: "res_00000000000000000000000009",
            },
            product_name: "Reviewed product",
          };
          inputs.push({ capability: "image", input: product });
          break;
        }
        case "image-to-video":
        case "action-transfer":
          inputs.push({ capability: "video", input: {
            ...original.input,
            selection: { ...original.input.selection, profile_id: missingProfile },
          } });
          break;
      }
      for (const { capability, input } of inputs) {
        const reviewedValidation = {
          context: reviewed.context,
          expected_model_digest: modelDigest,
          request: reviewed.request,
        };
        await expect(validator.validate({
          ...reviewed.candidate,
          execution_request: { input, kind: original.kind },
        }, reviewedValidation)).rejects.toThrow(new RegExp(capability, "i"));
      }
    }
  });

  test("requires image capability for the digital-human presenter selection", async () => {
    const dataset = await createAgentCreationReviewedDataset();
    const reviewed = dataset.valid_cases.find(({ expected_execution_request }) =>
      expected_execution_request.kind === "digital-human"
    );
    expect(reviewed).toBeDefined();
    if (reviewed === undefined || reviewed.expected_execution_request.kind !== "digital-human") {
      throw new Error("Missing reviewed digital-human case");
    }
    const original = reviewed.expected_execution_request.input;
    const productInput = {
      ...original,
      mode: "product",
      presenter: { parameters: {}, selection: original.text_selection },
      product: {
        ...original.character,
        digest: "9".repeat(64),
        id: "res_00000000000000000000000009",
      },
      product_name: "Reviewed product",
    };
    const noImageCatalog = reviewed.context.capability_catalog.map((entry) => ({
      ...entry,
      capabilities: entry.capabilities.filter((capability) => capability !== "image"),
    }));
    const context = await contextWithCatalog(reviewed.context, noImageCatalog);

    await expect(new PlanValidator().validate({
      ...reviewed.candidate,
      execution_request: { input: productInput, kind: "digital-human" },
    }, {
      context,
      expected_model_digest: modelDigest,
      request: reviewed.request,
    })).rejects.toThrow(/image/i);
  });

  test("rejects unknown and selected-Skill-disallowed Tools", async () => {
    const { candidate, validation } = await fixture();
    const validator = new PlanValidator();
    const unknown = withPlan(candidate, {
      ...candidate.plan,
      steps: [{
        ...candidate.plan.steps[0],
        tools: [{ id: "unknown.tool", version: "1.0.0" }],
      }],
      max_steps: 1,
    });
    await expect(validator.validate(unknown, validation)).rejects.toThrow(/registered/i);

    const disallowed = withPlan(candidate, {
      ...candidate.plan,
      steps: [{
        ...candidate.plan.steps[0],
        tools: [{ id: "metadata.read", version: "1.0.0" }],
      }],
      max_steps: 1,
    });
    await expect(validator.validate(disallowed, validation)).rejects.toThrow(/allowed/i);
  });

  test("rejects invented citations, stale context, and changed snapshot model digests", async () => {
    const { candidate, validation } = await fixture();
    const validator = new PlanValidator();
    await expect(validator.validate({
      ...candidate,
      citations: [{ ...candidate.citations[0]!, chunk_id: "invented" }],
    }, validation)).rejects.toThrow(/citation/i);
    await expect(validator.validate(candidate, {
      ...validation,
      context: agentContextV2Schema.parse({
        ...validation.context,
        context_items: validation.context.context_items.map((item, index) =>
          index === 0 ? { ...item, content: "changed" } : item
        ),
      }),
    })).rejects.toThrow(/context/i);
    await expect(validator.validate(candidate, {
      ...validation,
      expected_model_digest: "0".repeat(64),
    })).rejects.toThrow(/model/i);
  });

  test("rejects Pipeline, artifact, budget, stage, and approval drift", async () => {
    const { candidate, validation } = await fixture();
    const validator = new PlanValidator();
    await expect(validator.validate(withPlan(candidate, {
      ...candidate.plan,
      pipeline: { id: "asset-based", version: "1.0.0" },
    }), validation)).rejects.toThrow(/pipeline/i);
    await expect(validator.validate(withPlan(candidate, {
      ...candidate.plan,
      target_artifacts: [{ kind: "video", path: "other/output.mp4" }],
    }), validation)).rejects.toThrow(/artifact/i);
    for (const field of ["max_approval_points", "max_time_ms", "max_tool_calls"] as const) {
      await expect(validator.validate(withPlan(candidate, {
        ...candidate.plan,
        budget: { ...candidate.plan.budget, [field]: candidate.plan.budget[field] + 1 },
      }), validation)).rejects.toThrow(/budget/i);
    }
    await expect(validator.validate(withPlan(candidate, {
      ...candidate.plan,
      steps: [{
        ...candidate.plan.steps[1],
        stage: "generate_content",
      }],
      max_steps: 1,
    }), validation)).rejects.toThrow(/stage/i);
    await expect(validator.validate(withPlan(candidate, {
      ...candidate.plan,
      approval_points: [],
      estimates: { ...candidate.plan.estimates, approval_points: 0 },
    }), validation)).rejects.toThrow(/approval/i);
  });

  test("recomputes registry and Skill digests before accepting a candidate", async () => {
    const { candidate, validation } = await fixture();
    const validator = new PlanValidator();
    const changedTools = validation.context.available_tools.map((tool, index) =>
      index === 0 ? { ...tool, description: "Changed reviewed description." } : tool
    );
    await expect(validator.validate(candidate, {
      ...validation,
      context: agentContextV2Schema.parse({
        ...validation.context,
        available_tools: changedTools,
      }),
    })).rejects.toThrow(/registry|context/i);

    const computed = await canonicalSha256(validation.context.skill_manifests);
    expect(computed).toBe(validation.context.skill_set_digest);
  });
});

test("validates exact retained shared Knowledge fact and rejects forged excerpt or raw coordinates",async()=>{
 const {candidate,validation}=await fixture();
 const supplied_text="A genuine current-owner fact. A genuine current-owner fact.";
 const citation={kind:"shared_resource" as const,schema_version:1 as const,display_label:"Actual current facts",scope:{kind:"user" as const,id:"global"},supplied_text,metadata:{source_digest:"b".repeat(64),origin:{kind:"authored" as const,description:"Actual owner source"},usage:{state:"unknown" as const},interpretation:"source_material" as const,evidence:{authority:{level:"unassessed" as const,rationale:""},inference:null,assessments:[],human_reviews:[]},captured_at:"2026-09-30T00:00:00Z",attribution:"Source author"},proof:{kind:"indexed_excerpt" as const,resource_ref:{kind:"knowledge" as const,id:"current-facts",scope:{kind:"global" as const},revision:1,digest:"a".repeat(64)},section_id:"facts",chunk_id:"current-facts.chunk-0001",chunk_digest:await sha256Utf8(supplied_text),source_digest:"b".repeat(64)}};
 const canonical=(value:unknown):string=>value===null||typeof value!=="object"?JSON.stringify(value):Array.isArray(value)?`[${value.map(canonical).join(",")}]`:`{${Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>`${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
 const withCitation=async(next:typeof citation)=>{
  const content=canonical({schema_version:1,kind:"shared_resource_pointer",display_label:next.display_label,scope:next.scope,proof:next.proof,citation_digest:await canonicalSha256(next)});
  const context=await contextWithCatalog({...validation.context,context_items:[...validation.context.context_items,{citation:next,content,content_digest:await sha256Utf8(content),scope:next.scope,stable_id:"shared-knowledge-current",truncated:false}]},validation.context.capability_catalog);
  return {candidate:{...candidate,citations:[next]},validation:{...validation,context}};
 };
 const real=await withCitation(citation);
 const validator=new PlanValidator();
 const bundle=await validator.validate(real.candidate,real.validation);
 expect(bundle.citations).toEqual([citation]);
 for(const changed of [{...citation,supplied_text:"Tampered retained text"},{...citation,metadata:{...citation.metadata,attribution:"Substituted author"}},{...citation,proof:{...citation.proof,resource_ref:{...citation.proof.resource_ref,revision:2}}}]) {
  const context=await contextWithCatalog({...real.validation.context,context_items:real.validation.context.context_items.map(item=>item.citation&&"kind" in item.citation?{...item,citation:changed}:item)},real.validation.context.capability_catalog);
  await expect(validator.validate({...real.candidate,citations:[changed]},{...real.validation,context})).rejects.toThrow("Shared resource citation differs from retained context bytes");
 }
 const forged=await withCitation({...citation,supplied_text:"A model-invented replacement fact."});
 await expect(validator.validate(forged.candidate,forged.validation)).rejects.toThrow("Shared resource citation text does not match its owner proof");
 await expect(validator.validate({...real.candidate,citations:[{...citation,proof:{...citation.proof,offset:0}}]},real.validation)).rejects.toThrow();
});

test("pins host analysis scope in the exact approved bundle and refuses changed scope",async()=>{
 const {candidate,validation}=await fixture(),analysis_scope={schema_version:1 as const,task_session_id:`task_session_${"a".repeat(26)}`,work_id:"work_source",scope:{kind:"global" as const},source_policy:"current-work-committed-snapshots" as const,modes:["document" as const],limits:DEFAULT_CREATION_ANALYSIS_LIMITS,selections:{}};
 const {context_digest:_digest,...context}=validation.context;
 const extended={...context,analysis_scope},current={...validation,context:agentContextV2Schema.parse({...extended,context_digest:await canonicalSha256(extended)})};
 const validator=new PlanValidator(),bundle=await validator.validate(candidate,current);
 expect(bundle.analysis_scope).toEqual(analysis_scope);
 const changed={...extended,analysis_scope:{...analysis_scope,limits:{...analysis_scope.limits,max_pages:1}}};
 await expect(validator.revalidateBundle(bundle,{...current,context:agentContextV2Schema.parse({...changed,context_digest:await canonicalSha256(changed)})})).rejects.toThrow();
});
