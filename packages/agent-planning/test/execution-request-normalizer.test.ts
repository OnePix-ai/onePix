import {
  AgentPlanningFailure,
  agentPlanCandidateV2Schema,
  agentPlanRequestV2Schema,
} from "@onepix/agent-contracts";
import { templateBundleRefSchema } from "@onepix/domain";
import {
  DeterministicAgentExecutionRequestNormalizer,
  parseAgentExecutionRequest,
  type PlanValidationContext,
} from "@onepix/agent-planning";
import { describe, expect, test } from "vitest";
import { projectAgentExecutionCapabilities } from "../src/execution-capability-projection.js";
import {artifactRefSchema,assetPreparationPlanSchema} from "@onepix/domain";
import {assetPreparationPipelineInputSchema,canonicalCreationValue} from "@onepix/application";
import {assetFixture} from "../../application/test/asset-preparation-fixture.js";
import {digest} from "../../application/test/production-snapshot-fixture.js";

function nativeAssetPlanning(){
 const asset=assetPreparationPlanSchema.shape.assets.element.parse(assetFixture("human",["front","left","back"],[]).asset);
 asset.definition.source_binding_ids=[];asset.nodes[0]!.reference_artifact=artifactRefSchema.parse({schema_version:1,task_id:"task_original_1000b_reference",id:`art_${"a".repeat(26)}`,kind:"image",digest:"a".repeat(64)});
 const plan=assetPreparationPlanSchema.parse({schema_version:1,id:"original_preparation",revision:2,assets:[asset],publish:true}),work={id:"work_original",revision:3,digest:digest(plan)},input=assetPreparationPipelineInputSchema.parse({schema_version:1,work,plan,width:1080,height:1920,projection:"orthographic",framing:"full-subject",image:{selection,route_id:"reference-image"}}),validation=validationFor("asset-preparation");
 validation.request.constraints.current_work_ref=work;validation.request.constraints.native_work=JSON.parse(canonicalCreationValue({schema_version:1,work_kind:"asset_preparation",preparation:plan}));
 return{input,validation,plan};
}

test.each(["reference","entire-plan"] as const)("compiles exact committed asset preparation instead of the model's %s copy",async change=>{
 const {input,validation,plan}=nativeAssetPlanning(),draft=structuredClone(input);
 if(change==="reference")draft.plan.assets[0]!.nodes[0]!.reference_artifact!.task_id="task_original_100b_reference";
 else draft.plan=assetPreparationPlanSchema.parse({schema_version:1,id:"model_preparation",revision:0,publish:false,assets:[assetFixture("object",["front","left","top"],["front"]).asset]});
 const candidate=candidateWith({kind:"asset-preparation",input:draft}),before=structuredClone(candidate),normalized=await normalizer().normalize(candidate,validation),execution=parseAgentExecutionRequest(normalized.execution_request);
 expect(execution).toEqual({kind:"asset-preparation",input:{...input,plan}});expect(candidate).toEqual(before);
 expect(normalized.plan).toEqual(candidate.plan);expect(normalized.skill).toEqual(candidate.skill);
 expect(plan.assets[0]!.nodes[0]!.reference_artifact!.task_id).toBe("task_original_1000b_reference");
});

test.each(["work-id","work-revision","work-digest","missing-reference","missing-native","missing-preparation","invalid-preparation","foreign-kind"] as const)("refuses to inject native preparation across %s",async boundary=>{
 const {input,validation}=nativeAssetPlanning();
 if(boundary==="work-id")input.work.id="foreign_work";
 if(boundary==="work-revision")input.work.revision++;
 if(boundary==="work-digest")input.work.digest="b".repeat(64);
 if(boundary==="missing-reference")delete validation.request.constraints.current_work_ref;
 if(boundary==="missing-native")delete validation.request.constraints.native_work;
 if(boundary==="missing-preparation")validation.request.constraints.native_work={schema_version:1,work_kind:"asset_preparation"};
 if(boundary==="invalid-preparation")validation.request.constraints.native_work={schema_version:1,work_kind:"asset_preparation",preparation:{invented:true}};
 if(boundary==="foreign-kind")validation.request.constraints.native_work={schema_version:1,work_kind:"series",preparation:JSON.parse(canonicalCreationValue(input.plan))};
 await expect(normalizer().normalize(candidateWith({kind:"asset-preparation",input}),validation)).rejects.toBeInstanceOf(AgentPlanningFailure);
});

const selection = {
  model_id: "fixture-model",
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "fixture-provider",
} as const;
const defaultTemplate = templateBundleRefSchema.parse({
  digest: "f".repeat(64),
  id: "onepix.1080x1920.agent-normalizer",
  version: "1.0.0",
});
const assetDefaultTemplate = templateBundleRefSchema.parse({
  digest: "e".repeat(64),
  id: "onepix.1080x1920.asset-normalizer",
  version: "1.0.0",
});
const budget = {
  max_approval_points: 0,
  max_cost_microunits: 0,
  max_time_ms: 1_000,
  max_tool_calls: 1,
} as const;
const targetArtifact = {
  kind: "video",
  path: "agent/agt_66666666666666666666666666666666/output.mp4",
} as const;

function validationFor(
  pipelineId: string,
  capabilityRequirements: readonly string[] = [],
): PlanValidationContext {
  return {
    context: {
      capability_catalog: [{
        alias: "Fixture",
        capabilities: ["image"],
        model_display_name: "Fixture model",
        provider_display_name: "Fixture",
        ...selection,
      }],
      resolved_model_policy: {
        automatic_execution: ["image"],
        execution: {},
        schema_version: 2,
      },
    },
    request: agentPlanRequestV2Schema.parse({
      agent_session_id: `agt_${"6".repeat(32)}`,
      budget,
      capability_requirements: capabilityRequirements,
      constraints: {},
      context_scopes: [],
      goal: "Normalize a model-authored execution draft.",
      pipeline: { id: pipelineId, version: "1.0.0" },
      prompt_version: "1.0.0",
      schema_version: 2,
      skill_set_version: "1.0.0",
      target_artifacts: [targetArtifact],
    }),
  } as unknown as PlanValidationContext;
}

function candidateWith(executionRequest: unknown) {
  return agentPlanCandidateV2Schema.parse({
    citations: [],
    execution_request: executionRequest,
    model_digest: "d".repeat(64),
    plan: {
      approval_points: [],
      budget,
      capability_requirements: [],
      constraints: {},
      estimates: {
        approval_points: 0,
        cost_microunits: 0,
        time_ms: 100,
        tool_calls: 1,
      },
      max_steps: 1,
      pipeline: { id: "standard", version: "1.0.0" },
      schema_version: 1,
      steps: [{
        description: "Prepare the deterministic request.",
        id: "prepare-request",
        stage: "generate_content",
        tools: [{ id: "content.generate", version: "1.0.0" }],
        version: "1.0.0",
      }],
      target_artifacts: [targetArtifact],
    },
    schema_version: 2,
    skill: { id: "script-to-video", version: "1.0.0" },
  });
}

test("resolves series sealing authority from the original planning session rather than model constraints",async()=>{
 const {seriesProductionFixture}=await import("../../application/test/series-production-fixture.js"),{createStoryStateSnapshot}=await import("@onepix/application"),{input}=await seriesProductionFixture(["E1"]);
 input.scripts[0]!.context.input_state.digest="a".repeat(64);input.scripts[0]!.context.outline.input_state_digest="b".repeat(64);
 const validation=validationFor("series-production");
 const service=new DeterministicAgentExecutionRequestNormalizer({
  listNativeTemplates:async()=>[defaultTemplate],seriesAuthoringOwner:async id=>id===`agt_${"6".repeat(32)}`?{work:input.work,fresh:true,check:async()=>{}}:undefined,
  resolveDefaultTemplate:async()=>defaultTemplate,resolveTemplateCategory:async()=>"image",resolveSpeechVoiceId:async(_selection,voice)=>voice,
 });
 const result=await service.normalize(candidateWith({kind:"series-production",input}),validation),execution=parseAgentExecutionRequest(result.execution_request);
 if(execution.kind!=="series-production")throw Error("series");
 expect(execution.input.scripts[0]!.context.input_state).toEqual(await createStoryStateSnapshot(input.scripts[0]!.context.input_state.content));
 expect(execution.input.episodes[0]!.recipe.template).toEqual(defaultTemplate);
});

function normalizer(
  templateCategory: "static" | "image" | "video" = "image",
) {
  return new DeterministicAgentExecutionRequestNormalizer({
    async resolveDefaultTemplate(kind) {
      return kind === "standard" ? defaultTemplate : assetDefaultTemplate;
    },
    async resolveTemplateCategory() {
      return templateCategory;
    },
    async resolveSpeechVoiceId(_selection, requestedVoiceId) {
      if (requestedVoiceId === undefined) return "longanhuan_v3.6";
      return requestedVoiceId === "longanhuan_v3.6"
        ? requestedVoiceId
        : undefined;
    },
  });
}

function resource(index: number) {
  return {
    digest: index.toString(16).padStart(64, "0"),
    id: `res_${index.toString(36).padStart(26, "0")}`,
    schema_version: 1 as const,
    task_id: "task_agent_normalizer",
  };
}

test("preserves an explicit 1080p landscape Image-to-Video execution request", async () => {
  const input = {
    schema_version: 2,
    width: 1_920,
    height: 1_080,
    images: [resource(3)],
    parameters: { duration: 12, audio: true, resolution: "1080P" },
    prompt: "Use a slow camera push-in.",
    selection,
  };
  const request = { kind: "image-to-video", input };
  await expect(normalizer().normalizeExecutionRequest(request)).resolves.toEqual(request);
});

test("normalizes silent authored shots without voice or template category effects and projects each exact model", async () => {
  const video = { ...selection, model_id: "video-model" };
  const owner = new DeterministicAgentExecutionRequestNormalizer({
    async resolveDefaultTemplate() { return defaultTemplate; },
    async resolveTemplateCategory() { throw Error("Template category must not select shot media"); },
    async resolveSpeechVoiceId() { throw Error("Silent creation must not require a voice"); },
  });
  const candidate = await owner.normalize(candidateWith({ kind: "standard", input: {
    schema_version: 2, mode: "generate", text: "Two silent shots", text_selection: selection, visual: selection,
    authoring: { schema_version: 1, narration: false, visual_kind: "image", shots: [
      { id: "first", visual_kind: "image", selection },
      { id: "second", visual_kind: "video", selection: video },
      { id: "local", visual_kind: "image", source: resource(3) },
    ] }, n_scenes: 3,
  } }), validationFor("standard"));
  const execution = parseAgentExecutionRequest(candidate.execution_request);
  expect(execution.input).toMatchObject({ speech: null, authoring: { narration: false } });
  expect(projectAgentExecutionCapabilities(execution).map(item => [item.purpose, item.candidate_capabilities, item.selection.model_id])).toEqual([
    ["text", ["text"], selection.model_id], ["visual", ["image"], selection.model_id], ["visual", ["video"], video.model_id],
  ]);
});

const otherExecutionDrafts = [
  {
    capabilities: [],
    draft: {
      analysis_selection: selection,
      assets: [{
        display_name: "product.png",
        kind: "image",
        resource: resource(1),
      }],
      schema_version: 2,
      speech: { mode: "direct", selection },
      text_selection: selection,
    },
    kind: "asset-based",
    pipeline: "asset-based",
  },
  {
    capabilities: [],
    draft: {
      character: resource(2),
      mode: "custom",
      schema_version: 2,
      script: " Introduce the approved product. ",
      speech: { mode: "direct", selection },
      text_selection: selection,
      video: { selection },
    },
    kind: "digital-human",
    pipeline: "digital-human",
  },
  {
    capabilities: [],
    draft: {
      images: [resource(3)],
      prompt: " Use a slow camera push-in. ",
      schema_version: 2,
      selection,
    },
    kind: "image-to-video",
    pipeline: "image-to-video",
  },
  {
    capabilities: [],
    draft: {
      character_image: resource(4),
      prompt: " Match the reference movement. ",
      reference_video: resource(5),
      schema_version: 2,
      selection,
    },
    kind: "action-transfer",
    pipeline: "action-transfer",
  },
  {
    capabilities: [],
    draft: {
      audio: resource(6),
      language_hints: ["zh", "en"],
      prompt: "onePix，一素",
      schema_version: 1,
      selection,
    },
    kind: "audio-transcription",
    pipeline: "audio-transcription",
  },
  {
    capabilities: ["batch"],
    draft: {
      configuration: {
        n_scenes: 3,
        speech: {
          mode: "direct",
          selection,
          speed: 1,
          voice_id: "fixture-voice",
        },
        text_selection: selection,
        visual: selection,
      },
      schema_version: 2,
      title_prefix: "Launch",
      topics: ["First feature", "Second feature"],
    },
    kind: "batch",
    pipeline: "standard",
  },
] as const;

async function captureFailure(promise: Promise<unknown>): Promise<AgentPlanningFailure> {
  const error = await promise.catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(AgentPlanningFailure);
  return error as AgentPlanningFailure;
}

describe("DeterministicAgentExecutionRequestNormalizer", () => {
  test("fills the hand-derived Standard defaults before validation", async () => {
    const draft = candidateWith({
      input: {
        mode: "generate",
        schema_version: 2,
        speech: { mode: "direct", selection },
        text: "Create five concise scenes.",
        text_selection: selection,
        visual: selection,
      },
      kind: "standard",
    });

    const normalized = await normalizer().normalize(
      draft,
      validationFor("standard"),
    );

    expect(normalized.execution_request).toMatchObject({
      kind: "standard",
      input: {
        bgm: { mode: "none", music: null, volume: 0 },
        execution: { runninghub_concurrency: 1 },
        n_scenes: 5,
        narration_max_words: 20,
        narration_min_words: 5,
        schema_version: 2,
        speech: {
          reference_audio: null,
          speed: 1,
          voice_id: "longanhuan_v3.6",
        },
        template: defaultTemplate,
        template_params: null,
        video_fps: 30,
        visual: { max_prompt_words: 60, min_prompt_words: 30 },
      },
    });
    expect(normalized.execution_request).not.toHaveProperty("input.authoring.recipe");
  });

  test("preserves an explicit recipe identity for exact preparation instead of substituting a default", async () => {
    const recipe = {
      bundle: { ...defaultTemplate, digest: "0".repeat(64), version: "0.9.0" },
      parameters: { title: "Exact approved layout" },
    };
    const draft = candidateWith({
      input: {
        mode: "generate",
        schema_version: 2,
        speech: { mode: "direct", selection },
        template: recipe.bundle,
        authoring: { schema_version: 1, narration: true, visual_kind: "image", recipe },
        text: "Create five concise scenes.",
        text_selection: selection,
        visual: selection,
      },
      kind: "standard",
    });

    const normalized = await normalizer().normalize(
      draft,
      validationFor("standard"),
    );

    expect(normalized.execution_request).toMatchObject({
      input: { template: recipe.bundle, authoring: { recipe } },
      kind: "standard",
    });
    expect(normalized.execution_request).toHaveProperty("input.authoring.recipe", recipe);
  });

  test("preserves the selected visual model independently of template category", async () => {
    const videoSelection = {
      model_id: "video-only-model",
      profile_id: "provider_profile_01j00000000000000000000001",
      provider_id: "fixture-provider",
    } as const;
    const imageSelection = {
      model_id: "image-model",
      profile_id: "provider_profile_01j00000000000000000000002",
      provider_id: "fixture-provider",
    } as const;
    const draft = candidateWith({
      input: {
        mode: "generate",
        schema_version: 2,
        speech: { mode: "direct", selection },
        text: "Create five concise scenes.",
        text_selection: selection,
        visual: { ...videoSelection, max_prompt_words: 80, min_prompt_words: 20 },
      },
      kind: "standard",
    });
    const validation = {
      ...validationFor("standard"),
      context: {
        capability_catalog: [
          {
            alias: "Video",
            capabilities: ["video"],
            model_display_name: "Video model",
            provider_display_name: "Fixture",
            ...videoSelection,
          },
          {
            alias: "Image",
            capabilities: ["image"],
            model_display_name: "Image model",
            provider_display_name: "Fixture",
            ...imageSelection,
          },
        ],
        resolved_model_policy: {
          automatic_execution: ["image", "video"],
          execution: {},
          schema_version: 2,
        },
      },
    } as unknown as PlanValidationContext;

    const normalized = await normalizer().normalize(draft, validation);

    expect(normalized.execution_request).toMatchObject({
      input: {
        visual: {
          ...videoSelection,
          max_prompt_words: 80,
          min_prompt_words: 20,
        },
      },
      kind: "standard",
    });
  });

  test("keeps selected visual generation when the optional template is static", async () => {
    const draft = candidateWith({
      input: {
        mode: "generate",
        schema_version: 2,
        speech: { mode: "direct", selection },
        text: "Create five concise scenes.",
        text_selection: selection,
        visual: { ...selection, max_prompt_words: 80, min_prompt_words: 20 },
      },
      kind: "standard",
    });

    const normalized = await normalizer("static").normalize(
      draft,
      validationFor("standard"),
    );

    expect(normalized.execution_request).toMatchObject({
      input: {
        visual: {
          ...selection,
          max_prompt_words: 80,
          min_prompt_words: 20,
        },
      },
      kind: "standard",
    });
  });

  test("retains an explicit video model without letting the template select an image model", async () => {
    const videoSelection = {
      model_id: "video-only-model",
      profile_id: "provider_profile_01j00000000000000000000001",
      provider_id: "fixture-provider",
    } as const;
    const imageSelection = {
      model_id: "image-model",
      profile_id: "provider_profile_01j00000000000000000000002",
      provider_id: "fixture-provider",
    } as const;
    const draft = candidateWith({
      input: {
        mode: "generate",
        schema_version: 2,
        speech: { mode: "direct", selection },
        text: "Create five concise scenes.",
        text_selection: selection,
        visual: videoSelection,
      },
      kind: "standard",
    });
    const validation = {
      ...validationFor("standard"),
      context: {
        capability_catalog: [{
          alias: "Video",
          capabilities: ["video"],
          model_display_name: "Video model",
          provider_display_name: "Fixture",
          ...videoSelection,
        }],
        resolved_model_policy: {
          automatic_execution: ["video"],
          execution: { image: imageSelection },
          schema_version: 2,
        },
      },
    } as unknown as PlanValidationContext;

    const normalized = await normalizer().normalize(draft, validation);
    expect(normalized.execution_request).toMatchObject({ kind: "standard", input: { visual: videoSelection } });
  });

  test("rejects a direct Speech voice outside the selected model catalog", async () => {
    const draft = candidateWith({
      input: {
        mode: "generate",
        schema_version: 2,
        speech: {
          mode: "direct",
          selection,
          voice_id: "voice-from-another-provider",
        },
        text: "Create five concise scenes.",
        text_selection: selection,
        visual: selection,
      },
      kind: "standard",
    });

    const failure = await captureFailure(normalizer().normalize(
      draft,
      validationFor("standard"),
    ));

    expect(failure).toMatchObject({
      code: "invalid_model_output",
      diagnostic: {
        reason: "model_output_schema_mismatch",
        stage: "plan_validation",
      },
    });
  });

  test("rejects a draft kind that does not match the requested Pipeline", async () => {
    const failure = await captureFailure(normalizer().normalize(
      candidateWith({ input: {}, kind: "asset-based" }),
      validationFor("standard"),
    ));

    expect(failure).toMatchObject({
      code: "invalid_model_output",
      diagnostic: {
        reason: "model_output_schema_mismatch",
        schema_version: 1,
        stage: "plan_validation",
      },
      retryable: true,
    });
    expect(failure.message).toBe("agent_planning_failure:model_output_schema_mismatch");
  });

  test("rejects a malformed matching draft without exposing schema issues", async () => {
    const failure = await captureFailure(normalizer().normalize(
      candidateWith({
        input: { unexpected_field: "invalid-draft-value" },
        kind: "standard",
      }),
      validationFor("standard"),
    ));

    expect(failure).toMatchObject({
      code: "invalid_model_output",
      diagnostic: {
        reason: "model_output_schema_mismatch",
        schema_version: 1,
        stage: "plan_validation",
      },
      retryable: true,
    });
    expect(failure.message).toBe("agent_planning_failure:model_output_schema_mismatch");
    expect(failure.message).not.toContain("unexpected_field");
    expect(failure.message).not.toContain("invalid-draft-value");
  });

  test.each(otherExecutionDrafts)(
    "normalizes and parses the $kind execution draft",
    async ({ capabilities, draft, kind, pipeline }) => {
      const normalized = await normalizer().normalize(
        candidateWith({ input: draft, kind }),
        validationFor(pipeline, capabilities),
      );

      expect(parseAgentExecutionRequest(normalized.execution_request)).toEqual(
        normalized.execution_request,
      );
      expect(normalized.execution_request).toMatchObject({ kind });
      if (kind === "asset-based") {
        expect(normalized.execution_request).toMatchObject({
          input: { template: assetDefaultTemplate },
        });
      }
    },
  );

  test("preserves an authoritative missing-default planning failure", async () => {
    const missingDefault = new AgentPlanningFailure({
      code: "invalid_request",
      diagnostic: {
        reason: "invalid_planning_input",
        schema_version: 1,
        stage: "plan_validation",
      },
      retryable: false,
    });
    const draft = candidateWith({
      input: {
        mode: "generate",
        schema_version: 2,
        speech: { mode: "direct", selection },
        text: "Create five concise scenes.",
        text_selection: selection,
        visual: selection,
      },
      kind: "standard",
    });
    const failingNormalizer = new DeterministicAgentExecutionRequestNormalizer({
      async resolveDefaultTemplate() {
        throw missingDefault;
      },
      async resolveTemplateCategory() {
        return "image";
      },
      async resolveSpeechVoiceId() {
        return "longanhuan_v3.6";
      },
    });

    await expect(failingNormalizer.normalize(
      draft,
      validationFor("standard"),
    )).rejects.toBe(missingDefault);
  });

  test("maps an untyped default resolver failure to a safe internal planning failure", async () => {
    const secret = "catalog storage failed with token sk-secret-value";
    const draft = candidateWith({
      input: {
        mode: "generate",
        schema_version: 2,
        speech: { mode: "direct", selection },
        text: "Create five concise scenes.",
        text_selection: selection,
        visual: selection,
      },
      kind: "standard",
    });
    const failingNormalizer = new DeterministicAgentExecutionRequestNormalizer({
      async resolveDefaultTemplate() {
        throw new Error(secret);
      },
      async resolveTemplateCategory() {
        return "image";
      },
      async resolveSpeechVoiceId() {
        return "longanhuan_v3.6";
      },
    });

    const failure = await captureFailure(failingNormalizer.normalize(
      draft,
      validationFor("standard"),
    ));

    expect(failure).toMatchObject({
      code: "internal_error",
      diagnostic: {
        reason: "unexpected_internal_failure",
        schema_version: 1,
        stage: "plan_validation",
      },
      retryable: true,
    });
    expect(failure.message).toBe("agent_planning_failure:unexpected_internal_failure");
    expect(JSON.stringify(failure)).not.toContain(secret);
    expect(failure.message).not.toContain(secret);
  });
});

test("pins the exact batch default template into the approved normalized input",async()=>{
 const batch=otherExecutionDrafts.find(value=>value.kind==="batch")!;
 const result=await normalizer().normalize(candidateWith({kind:"batch",input:batch.draft}),validationFor("standard",["batch"]));
 expect(result.execution_request).toMatchObject({kind:"batch",input:{configuration:{template:defaultTemplate}}});
});

test.each([
  ["Planning must use short-drama to realize required continuity preparation", "required_continuity_pipeline_mismatch"],
  ["Planning must preserve original continuity shot identities in the native recipe", "native_continuity_shot_identity_mismatch"],
  ["Planning must preserve original locked continuity shot identities", "locked_continuity_shot_identity_mismatch"],
])("preserves finite normalization guard feedback for %s", async (message, guard) => {
  const owner = normalizer();
  owner.normalizeExecutionRequest = async () => { throw Error(message); };
  const failure = await captureFailure(owner.normalize(candidateWith({ kind: "standard", input: {} }), validationFor("standard")));
  expect(failure).toMatchObject({ code: "invalid_model_output", diagnostic: { planning_feedback: { schema_version: 1, boundary: "normalization", kind: "guard", guard } } });
});

test("keeps unexpected native normalization failures internal instead of claiming invalid model fields", async () => {
  const owner = normalizer();
  owner.normalizeExecutionRequest = async () => { throw Error("native storage failure sk-private-value"); };
  const failure = await captureFailure(owner.normalize(candidateWith({ kind: "standard", input: {} }), validationFor("standard")));
  expect(failure).toMatchObject({ code: "internal_error", diagnostic: { reason: "unexpected_internal_failure", planning_feedback: { schema_version: 1, boundary: "normalization", kind: "unexpected" } } });
  expect(JSON.stringify(failure)).not.toContain("sk-private");
});

 test("inherits authenticated stable-shot visual conditions before a formal bundle can be sealed without changing fixed narration",async()=>{
  const visual="蓝色小风车立于春日草地，定格卡通质感，叶片缓转，镜头推进。",validation=validationFor("standard");
  validation.request.constraints.creation_work={schema_version:1,id:"work_visual",revision:2,output:{schema_version:1,width:720,height:1280,fps:{numerator:30,denominator:1},duration_frames:150,duration_tolerance_frames:0},shots:[{id:"windmill",duration_frames:150,locked:{visual:false,duration:true,caption:true},continuity_locked:false,visual_intent:visual,visual_requirement:{motion:"required",description:visual}}]};
  const result=await normalizer().normalize(candidateWith({kind:"standard",input:{schema_version:2,mode:"fixed",text:"风车轻轻转。",text_selection:selection,visual:selection,speech:{mode:"direct",selection,voice_id:"longanhuan_v3.6"},authoring:{schema_version:1,narration:true,visual_kind:"video",shots:[{id:"windmill",visual_kind:"video",duration_frames:150}]}}}),validation);
  const execution=parseAgentExecutionRequest(result.execution_request);
  expect(execution).toMatchObject({kind:"standard",input:{text:"风车轻轻转。",authoring:{shots:[{id:"windmill",visual_intent:visual,visual_requirement:{motion:"required",description:visual}}]}}});
 });

test("rejects an authored film above composition duration capacity before plan approval", async () => {
  const input = {schema_version:2,mode:"generate",text:"River dialogue",text_selection:selection,visual:selection,speech:null,
    authoring:{schema_version:1,narration:false,visual_kind:"video",shots:[0,1,2].map(i=>({id:`river_${i}`,visual_kind:"video",duration_frames:2410})),output:{schema_version:1,width:1920,height:1080,fps:{numerator:30,denominator:1},duration_frames:7230,duration_tolerance_frames:0}}};
  const failure = await captureFailure(normalizer().normalize(candidateWith({kind:"standard",input}),validationFor("standard")));
  expect(failure).toMatchObject({code:"invalid_model_output"});
});

test("checks distinct authored native audio sources before approval and admits shared trims", async () => {
  const input = (reuse: boolean) => ({schema_version:2,mode:"generate",text:"River dialogue",text_selection:selection,visual:selection,speech:null,
    authoring:{schema_version:1,narration:false,visual_kind:"video",shots:Array.from({length:23},(_,i)=>({id:`stage_${i}`,visual_kind:"video",duration_frames:60,source_audio:{gain:1,locked:true},...(reuse?{source:resource(1)}:{})}))}});
  await expect(normalizer().normalize(candidateWith({kind:"standard",input:input(true)}),validationFor("standard"))).resolves.toBeDefined();
  const failure=await captureFailure(normalizer().normalize(candidateWith({kind:"standard",input:input(false)}),validationFor("standard")));
  expect(failure).toMatchObject({code:"invalid_model_output"});
});

test("preserves Token Plan HappyWan editing, ordered sources and outputs through interactive plan normalization", async () => {
  const happyWan = { ...selection, provider_id:"aliyun-token-plan",model_id:"happywan" };
  const media = [{kind:"reference_video",url:"https://media.example.com/source.mp4"},{kind:"reference_image",resource:resource(3)}];
  const parameters = {reference_task_type:"edit",ratio:"adaptive",duration:-1,return_last_frame:true,output_format:"mov"};
  const normalized = await normalizer().normalize(candidateWith({kind:"image-to-video",input:{
    schema_version:2,selection:happyWan,prompt:"Restyle the source",images:[],media,parameters,
  }}), validationFor("image-to-video"));
  const request = parseAgentExecutionRequest(normalized.execution_request);
  expect(request).toMatchObject({kind:"image-to-video",input:{selection:happyWan,media,parameters}});
  expect(projectAgentExecutionCapabilities(request)).toEqual([expect.objectContaining({selection:happyWan,purpose:"video"})]);
});
