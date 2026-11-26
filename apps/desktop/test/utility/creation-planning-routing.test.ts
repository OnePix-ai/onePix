import { resolve } from "node:path";
import { expect, it } from "vitest";
import { agentGoalRequestSchema, agentPlanCandidateV2Schema, creationAdmissionIdentity } from "@onepix/agent-contracts";
import { ContextAssembler, DeterministicAgentExecutionRequestNormalizer, PlanValidator, creationPlanningWorkSnapshot } from "@onepix/agent-planning";
import { createOnePixAgentsModelProvider, OpenAiAgentsPlanningAdapter } from "@onepix/agent-runtime";
import { strictJsonRecordSchema } from "@onepix/model-ports";
import { assertContinuityNativeProduction, shortDramaPipelineInputSchema } from "@onepix/application";
import { DeterministicTokenRetriever, InMemoryDocumentStore } from "@onepix/retrieval";
import { SkillRegistry } from "@onepix/skills";
import { ToolRegistry } from "@onepix/tools";
import { pipelineRequestSchema, templateBundleRefSchema } from "@onepix/domain";
import { ImmutableTemplateBundleLoader, ImmutableTemplateCatalog } from "@onepix/resources/node";
import { productionAuthoringFixture } from "../../../../packages/application/test/production-authoring-fixture.js";
import { productionFixture } from "../../../../packages/application/test/production-snapshot-fixture.js";
import { assetFixture } from "../../../../packages/application/test/asset-preparation-fixture.js";
import { seriesProductionFixture } from "../../../../packages/application/test/series-production-fixture.js";
import { loadCompiledAgentSkills } from "../../../../packages/node-engine/src/internal/utility/agent/compiled-skills.js";
import { DesktopAgentPlanningPreparer } from "../../src/utility/agent/service.js";
import { desktopAgentPlanningExecutionSchemas, desktopSeriesRetainedRetryExecutionSchema, validateDesktopAgentPlanningExecutionRequest } from "../../src/utility/agent/planning-schemas.js";
import { planningValidationFeedback } from "../../../../packages/agent-planning/src/planning-validation-diagnostic.js";
import { productionDigest } from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import { dramaProductionHostFixture } from "./drama-production-host-fixture.js";
import { PipelineRecipeOwner } from "../../../../packages/node-engine/src/internal/utility/composition/pipeline-recipe-owner.js";

async function nativePlanningFixture(withOriginalReference = false) {
  const inventory = await loadCompiledAgentSkills(resolve("resources"));
  const bundle = inventory.bundles.find(row => row.manifest.id === "short-drama")!;
  const manifest = inventory.manifests.find(row => row.id === "short-drama")!;
  const tools = new ToolRegistry();
  const skills = new SkillRegistry(tools, [manifest], bundle.manifest.dependencies.commands, [bundle]);
  const documents = new InMemoryDocumentStore();
  const input = shortDramaPipelineInputSchema.parse(productionAuthoringFixture());
  const source = productionFixture().document;
  for (const shot of source.shots) shot.locked.duration = true;
  input.shots = input.shots.map(shot => ({ ...shot, duration_policy: "locked", duration_frames: source.shots.find(original => original.id === shot.shot_id)!.duration_frames }));
  source.continuity = { schema_version: 1, visual_pins: [], voice_pins: [], requirements: [{
    id: "shared_scene", kind: "scene", shot_ids: ["S1", "S2", "S3"],
    invariants: "Keep the original scene", visual_inputs: [],
    preparation: { pipeline: "short-drama", subject_ids: ["room"] },
  }] };
  input.asset_preparation.plan.assets.find(row => row.definition.asset_id === "room")!.definition.invariants.push({ id: "shared_scene", kind: "identity", value: "Keep the original scene", locked: true });
  if (withOriginalReference) {
    const asset = input.asset_preparation.plan.assets[0]!, original = assetFixture("human", ["front"], ["front"]).asset.sources[0]!;
    const binding = { ...original, asset_id: asset.definition.asset_id };
    asset.sources = [binding]; asset.definition.source_binding_ids = [binding.id]; asset.nodes[0]!.source_binding_id = binding.id;
    asset.definition.invariants.push({ id: "original_identity", kind: "identity", value: "Keep the official face and winter coat", locked: true });
    source.artifacts.push({ id: "official_image", revision: 1, kind: "image", digest: binding.source.digest, content: binding.source, dependencies: [] });
    source.continuity.visual_pins.push({ id: "official_character", kind: "character", artifact: { id: "official_image", revision: 1 }, locked: true });
    source.continuity.requirements!.push({ id: "official_identity", kind: "character", shot_ids: ["S1", "S2"], invariants: "Keep the official face and winter coat", visual_inputs: [{ pin_id: "official_character", role: "reference_image" }] });
    for (const shot of source.shots.filter(row => row.id === "S1" || row.id === "S2")) shot.continuity = { visuals: [{ pin_id: "official_character", role: "reference_image" }] };
  }
  input.work = { id: source.id, revision: source.revision, digest: productionDigest(source) };
  const planning = { provider_id: "planning", profile_id: `provider_profile_${"b".repeat(26)}`, model_id: "planning" };
  const image = input.storyboard.selection;
  const video = input.video.selection;
  const speech = input.characters[0]!.voice!.selection;
  const capability_catalog = [
    { ...planning, capabilities: ["text" as const] },
    { ...image, capabilities: ["image" as const] },
    { ...video, capabilities: ["video" as const] },
    { ...speech, capabilities: ["speech" as const] },
  ].map(row => ({ ...row, alias: "Fixture", model_display_name: row.model_id, provider_display_name: row.provider_id, planning_capability: "supported" as const, supports_structured_json: true }));
  const goal = agentGoalRequestSchema.parse({
    schema_version: 1, goal: "Prepare the original shared-scene film", desired_artifact_kinds: ["video"],
    preferred_pipeline: { id: "short-drama", version: "1.0.0" }, capability_requirements: ["short-drama"],
    constraints: { creation_work: await creationPlanningWorkSnapshot(source) }, context_scopes: [],
    budget: { max_approval_points: 3, max_cost_microunits: 5000000, max_time_ms: 300000, max_tool_calls: 8 },
    prompt_version: "1.0.0", skill_set_version: "1.0.0",
  });
  const preparer = new DesktopAgentPlanningPreparer({
    builtinSkills: inventory.manifests,
    context: new ContextAssembler({ documents, retriever: new DeterministicTokenRetriever(documents), skills, tools }),
    pipelines: [{ id: "standard", version: "1.0.0" }, { id: "short-drama", version: "1.0.0" }],
    promptDigest: "c".repeat(64), toolMetadata: [],
    runtime: { selection: async () => ({
      capability_catalog, model_digest: "d".repeat(64), planning_model_digest: "d".repeat(64),
      ...planning, snapshot_id: "provider_snapshot_native_planning_fixture",
      resolved_model_policy: { schema_version: 2, planning, execution: { image, video, speech }, automatic_execution: [] },
    }) },
  });

  const prepared = await preparer.prepare(goal, `agt_${"a".repeat(32)}`);
  const candidate = agentPlanCandidateV2Schema.parse({
    schema_version: 2, citations: [], execution_request: { kind: "short-drama", input: { ...input, work: { ...input.work, digest: "0".repeat(64) } } },
    model_digest: prepared.expected_model_digest, skill: { id: manifest.id, version: manifest.version },
    plan: {
      schema_version: 1, pipeline: { id: "short-drama", version: "1.0.0" }, budget: goal.budget,
      capability_requirements: ["short-drama"], constraints: goal.constraints, target_artifacts: prepared.request.target_artifacts,
      approval_points: [], estimates: { tool_calls: 0, approval_points: 0, cost_microunits: 0, time_ms: 1 }, max_steps: 1,
      steps: [{ id: "native-preparation", version: "1.0.0", description: "Prepare native production", stage: "setup_environment", tools: [] }],
    },
  });
  const unexpected = async (): Promise<never> => { throw Error("Native preparation must not resolve standard defaults"); };
  const normalizer = new DeterministicAgentExecutionRequestNormalizer({ resolveDefaultTemplate: unexpected, resolveTemplateCategory: unexpected, resolveSpeechVoiceId: unexpected });
  const normalized = await normalizer.normalize(candidate, prepared.validation);
  return { prepared, manifest, bundle, goal, input, source, candidate, normalizer, normalized };
}

it.each(["asset-preparation", "series-production", "retained-series-retry"] as const)("prepares %s with its registered native skill and original authority", async route => {
  const retainedRetry = route === "retained-series-retry";
  const pipelineId = retainedRetry ? "series-production" : route;
  const inventory = await loadCompiledAgentSkills(resolve("resources"));
  const bundle = inventory.bundles.find(row => row.manifest.id === pipelineId)!;
  const manifest = inventory.manifests.find(row => row.id === pipelineId)!;
  const tools = new ToolRegistry();
  const skills = new SkillRegistry(tools, [manifest], bundle.manifest.dependencies.commands, [bundle]);
  const documents = new InMemoryDocumentStore();
  const recipe = productionAuthoringFixture();
  const execution = pipelineId === "asset-preparation"
    ? { kind: pipelineId, input: { ...recipe.asset_preparation, work: recipe.work } }
    : { kind: pipelineId, input: (await seriesProductionFixture(retainedRetry ? ["E1", "E2"] : ["E1"])).input };
  const work = retainedRetry ? { ...execution.input.work, revision: execution.input.work.revision + 1, digest: "a".repeat(64) } : execution.input.work;
  const planning = { provider_id: "planning", profile_id: `provider_profile_${"b".repeat(26)}`, model_id: "planning" };
  const image = recipe.storyboard.selection, video = recipe.video.selection, speech = recipe.characters[0]!.voice!.selection;
  const capability_catalog = [
    { ...planning, capabilities: ["text" as const] },
    { ...image, capabilities: ["image" as const, "text" as const] },
    { ...video, capabilities: ["video" as const] },
    { ...speech, capabilities: ["speech" as const] },
  ].map(row => ({ ...row, alias: "Fixture", model_display_name: row.model_id, provider_display_name: row.provider_id, planning_capability: "supported" as const, supports_structured_json: true }));
  const goal = agentGoalRequestSchema.parse({
    schema_version: 1, goal: "Prepare the original native work", desired_artifact_kinds: [pipelineId === "asset-preparation" ? "image" : "video"],
    preferred_pipeline: { id: pipelineId, version: "1.0.0" }, capability_requirements: [pipelineId],
    constraints: {
      current_work_ref: work,
      ...(execution.kind === "asset-preparation" ? { native_work: { schema_version: 1, work_kind: "asset_preparation", preparation: execution.input.plan } } : {}),
      ...(retainedRetry ? { native_work: { schema_version: 1, work_kind: "series", retained_retry: true } } : {}),
      execution_policy: { schema_version: 1, mode: "plan_review", approved_plan_revision: null },
      workspace_permissions: { readable_prefixes: ["sources"], writable_prefixes: ["output"] },
    },
    context_scopes: [], budget: { max_approval_points: 3, max_cost_microunits: 5000000, max_time_ms: 300000, max_tool_calls: 8 },
    prompt_version: "1.0.0", skill_set_version: "9.0.0",
  });
  const preparer = new DesktopAgentPlanningPreparer({
    builtinSkills: inventory.manifests,
    context: new ContextAssembler({ documents, retriever: new DeterministicTokenRetriever(documents), skills, tools }),
    pipelines: [{ id: "standard", version: "1.0.0" }, { id: pipelineId, version: "1.0.0" }],
    promptDigest: "c".repeat(64), toolMetadata: [],
    runtime: { selection: async () => ({
      capability_catalog, model_digest: "d".repeat(64), planning_model_digest: "d".repeat(64),
      ...planning, snapshot_id: "provider_snapshot_native_planning_fixture",
      resolved_model_policy: { schema_version: 2, planning, execution: { text: image, image, video, speech }, automatic_execution: [] },
    }) },
  });

  const prepared = await preparer.prepare(goal, `agt_${"a".repeat(32)}`);
  expect(prepared.request).toMatchObject({ pipeline: goal.preferred_pipeline, budget: goal.budget, constraints: goal.constraints, capability_requirements: [pipelineId] });
  expect(prepared.context.available_skills).toEqual([{ id: pipelineId, version: manifest.version }]);
  expect(manifest.version).not.toBe(goal.skill_set_version);
  expect(prepared.context.skill_manifests).toMatchObject([{ id: pipelineId, version: manifest.version, allowed_tools: [], execution: manifest.execution }]);
  expect(prepared.context.available_tools).toEqual([]);
  expect(skills.resolveRuntime(prepared.context.available_skills[0]!)?.manifest.permissions).toEqual({ browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] });
  expect(validateDesktopAgentPlanningExecutionRequest(pipelineId, execution.input)).toBe(true);
  const candidate = agentPlanCandidateV2Schema.parse({
    schema_version: 2, citations: [], execution_request: execution,
    model_digest: prepared.expected_model_digest, skill: { id: manifest.id, version: manifest.version },
    plan: {
      schema_version: 1, pipeline: goal.preferred_pipeline, budget: goal.budget, constraints: goal.constraints,
      capability_requirements: [pipelineId], target_artifacts: prepared.request.target_artifacts,
      approval_points: [], estimates: { tool_calls: 0, approval_points: 0, cost_microunits: 0, time_ms: 1 }, max_steps: 1,
      steps: [{ id: "native-preparation", version: "1.0.0", description: "Prepare native work", stage: "setup_environment", tools: [] }],
    },
  });
  if (retainedRetry && execution.kind === "series-production") {
    let calls = 0;
    const template = templateBundleRefSchema.parse(recipe.template);
    const signal = new AbortController().signal;
    const adapter = new OpenAiAgentsPlanningAdapter({
      execution_request_schemas: desktopAgentPlanningExecutionSchemas,
      series_retained_retry_execution_request_schema: desktopSeriesRetainedRetryExecutionSchema,
      validate_execution_request: validateDesktopAgentPlanningExecutionRequest,
      model_digest: prepared.expected_model_digest, model_id: planning.model_id, prompt_version: "1.0.0",
      model_provider: createOnePixAgentsModelProvider({
        ...planning, max_output_tokens: 4096,
        text_generation: { async generate() {
          calls++;
          return { adapter: { id: "fixture-text", version: "1.0.0" }, diagnostics: [], response_format: "json",
            response: strictJsonRecordSchema.parse({ ...candidate, execution_request: { kind: "series-production", input: { schema_version: 1 } } }) };
        } },
      }),
    });
    const draft = await adapter.plan(prepared.request, prepared.context, { signal });
    expect(calls).toBe(1);
    if (draft.status !== "candidate") throw Error("Expected a compact retry candidate");
    const validator = new PlanValidator();
    await expect(validator.validate(draft.candidate, prepared.validation)).rejects.toThrow();
    const normalizer = new DeterministicAgentExecutionRequestNormalizer({
      resolveDefaultTemplate: async () => template, resolveTemplateCategory: async () => "video", resolveSpeechVoiceId: async (_selection, voice) => voice,
      listNativeTemplates: async () => [template],
      seriesAuthoringOwner: async () => ({ work, fresh: false, check: async () => {}, readRetainedRetryInput: async () => execution.input }),
    });
    const normalized = await normalizer.normalize(draft.candidate, prepared.validation);
    const admitted = await validator.validate(normalized, prepared.validation);
    expect(admitted).toMatchObject({ status: "awaiting_approval", execution_request: { kind: "series-production", input: { ...execution.input, work } } });
    await expect(validator.revalidateBundle(admitted, prepared.validation)).resolves.toEqual(admitted);
    return;
  }
  if (execution.kind === "asset-preparation") {
    const drift = structuredClone(execution); drift.input.plan.publish = !drift.input.plan.publish;
    const wrong = agentPlanCandidateV2Schema.parse({ ...candidate, execution_request: drift });
    await expect(new PlanValidator().validate(wrong, prepared.validation)).rejects.toThrow("Planning must preserve the original work reference");
    const unexpected = async (): Promise<never> => { throw Error("Native preparation must not select defaults"); };
    const normalized = await new DeterministicAgentExecutionRequestNormalizer({ resolveDefaultTemplate: unexpected, resolveTemplateCategory: unexpected, resolveSpeechVoiceId: unexpected }).normalize(wrong, prepared.validation);
    const sealed = await new PlanValidator().validate(normalized, prepared.validation);
    expect(sealed.execution_request).toEqual(execution);
    await expect(new PlanValidator().revalidateBundle(sealed, prepared.validation)).resolves.toEqual(sealed);
    await expect(new PlanValidator().revalidateBundle({ ...sealed, execution_request: drift }, prepared.validation)).rejects.toThrow("Planning must preserve the original work reference");
    expect(normalized.plan).toEqual(candidate.plan);
  }
  const admitted = await new PlanValidator().validate(candidate, prepared.validation);
  expect(admitted).toMatchObject({ status: "awaiting_approval", execution_request: execution, plan: { budget: goal.budget, constraints: goal.constraints, approval_points: [] } });
  await expect(new PlanValidator().validate({ ...candidate, plan: { ...candidate.plan, budget: { ...goal.budget, max_cost_microunits: 6000000 } } }, prepared.validation)).resolves.toEqual(admitted);
  await expect(new PlanValidator().validate({ ...candidate, plan: { ...candidate.plan, budget: { ...goal.budget, max_time_ms: goal.budget.max_time_ms + 1 } } }, prepared.validation)).rejects.toThrow("Candidate budget does not match");
});

it("prepares required short-drama work with its registered native skill and admits the typed candidate", async () => {
  const { prepared, manifest, bundle, goal, input, source, normalized } = await nativePlanningFixture();
  expect(prepared.request).toMatchObject({ pipeline: { id: "short-drama", version: "1.0.0" }, capability_requirements: ["short-drama"], budget: goal.budget, constraints: goal.constraints });
  expect(manifest.version).not.toBe(goal.skill_set_version);
  expect(prepared.context.available_skills).toEqual([{ id: "short-drama", version: manifest.version }]);
  expect(prepared.context.skill_manifests).toMatchObject([{ id: "short-drama", version: manifest.version, allowed_tools: [] }]);
  expect(manifest.pipeline).toEqual({ id: "short-drama", version: "1.0.0" });
  expect(bundle.manifest.capabilities).toEqual(["short-drama"]);
  expect(validateDesktopAgentPlanningExecutionRequest("short-drama", input)).toBe(true);
  const admitted = await new PlanValidator().validate(normalized, prepared.validation);
  expect(admitted.execution_request).toEqual({ kind: "short-drama", input });
  expect(admitted.skill).toEqual({ id: "short-drama", version: manifest.version });
  expect(admitted.plan.constraints).toEqual(goal.constraints);
  expect(prepared.request.constraints.creation_work).toMatchObject({ native_continuity: { requirements: source.continuity?.requirements } });
  expect(() => assertContinuityNativeProduction(source, input)).not.toThrow();
});

it("binds the only verified native composition template before a formal short-drama plan is approved", async () => {
  const { candidate, prepared, input } = await nativePlanningFixture();
  const root = resolve("resources");
  const recipes = new PipelineRecipeOwner(new ImmutableTemplateBundleLoader(root));
  const signal = new AbortController().signal;
  const catalog = await recipes.describe(new ImmutableTemplateCatalog(root), signal);
  expect(catalog).toHaveLength(1);
  const invented = { ...input, template: templateBundleRefSchema.parse({ id: "onepix.1080x1920.vertical", version: "1.0.0", digest: input.work.digest }) };
  await expect(recipes.prepare({ recipe: { bundle: invented.template, parameters: {} } }, signal)).rejects.toThrow();
  const normalizer = new DeterministicAgentExecutionRequestNormalizer({
    resolveDefaultTemplate: async () => input.template,
    resolveTemplateCategory: async () => "video",
    resolveSpeechVoiceId: async (_selection, requested) => requested,
    listNativeTemplates: async () => catalog.map(row => row.bundle),
  });
  const inventedCandidate = agentPlanCandidateV2Schema.parse({ ...candidate, execution_request: { kind: "short-drama", input: invented } });
  const normalized = await normalizer.normalize(inventedCandidate, prepared.validation);
  const validated = await new PlanValidator().validate(normalized, prepared.validation);
  if (validated.execution_request.kind !== "short-drama") throw Error("Expected native recipe");
  expect(validated.execution_request.input).toEqual({ ...input, template: catalog[0]!.bundle });
  await expect(recipes.prepare({ recipe: { bundle: validated.execution_request.input.template, parameters: {} } }, signal)).resolves.toHaveLength(1);
});

it("binds the authenticated work digest through actual native immutable screenplay resolution", async () => {
  const { prepared, input, source, normalized } = await nativePlanningFixture();
  expect(prepared.request.constraints.creation_work).toMatchObject({ id: source.id, revision: source.revision, digest: productionDigest(source) });
  expect(normalized.execution_request).toMatchObject({ input: { work: input.work } });
  const admitted = await new PlanValidator().validate(normalized, prepared.validation);
  if (admitted.execution_request.kind !== "short-drama") throw Error("Expected native recipe");
  const native = await dramaProductionHostFixture();
  const admission = native.f.f.admission;
  admission.document = source;
  admission.input_revision = source.revision;
  admission.request = pipelineRequestSchema.parse({ schema_version: 1, pipeline_id: "short-drama", pipeline_version: "1.0.0", input: admitted.execution_request.input });
  admission.input_digest = productionDigest(admission.request);
  admission.identity_digest = productionDigest(creationAdmissionIdentity(admission));
  const resolved = await native.owner.resolve(admission, new AbortController().signal);
  if (input.screenplay.kind !== "inline") throw Error("Expected inline fixture screenplay");
  expect(resolved.value).toEqual(input.screenplay.value);
  expect(native.f.submits()).toBe(0);
});

it.each(["id", "revision"] as const)("rejects foreign native work %s instead of rebinding its ownership", async field => {
  const { prepared, input, candidate, normalizer } = await nativePlanningFixture();
  const work = { ...input.work, [field]: field === "id" ? "foreign_work" : input.work.revision + 1 };
  await expect(normalizer.normalize(agentPlanCandidateV2Schema.parse({ ...candidate, execution_request: { kind: "short-drama", input: { ...input, work } } }), prepared.validation)).rejects.toMatchObject({
    code: "invalid_model_output", diagnostic: { planning_feedback: { kind: "guard", guard: "native_work_identity_mismatch" } },
  });
});

it("retains exact original pins alongside native scene preparation in both planning and native admission", async () => {
  const { prepared, input, source, normalized } = await nativePlanningFixture(true);
  expect(prepared.request.constraints.creation_work).toMatchObject({ native_continuity: {
    requirements: source.continuity!.requirements,
    visuals: [
      { shot_id: "S1", pin_id: "official_character", role: "reference_image", artifact: input.asset_preparation.plan.assets[0]!.sources[0]!.source },
      { shot_id: "S2", pin_id: "official_character", role: "reference_image", artifact: input.asset_preparation.plan.assets[0]!.sources[0]!.source },
    ],
  } });
  await expect(new PlanValidator().validate(normalized, prepared.validation)).resolves.toMatchObject({ status: "awaiting_approval" });
  expect(() => assertContinuityNativeProduction(source, input)).not.toThrow();
});

it("refuses a schema-valid native plan that drops an original pin before approval", async () => {
  const { prepared, input, normalized } = await nativePlanningFixture(true);
  const changed = structuredClone(input), asset = changed.asset_preparation.plan.assets[0]!;
  asset.sources = []; asset.definition.source_binding_ids = []; delete asset.nodes[0]!.source_binding_id;
  const failure: unknown = await new PlanValidator().validate({ ...normalized, execution_request: { kind: "short-drama", input: changed } }, prepared.validation).then(() => undefined, error => error);
  expect(planningValidationFeedback(failure, "validation")).toEqual({ schema_version: 1, boundary: "validation", kind: "guard", guard: "native_continuity_reference_missing", shot_number: 1 });
});

it.each(["subject", "invariant"] as const)("refuses a schema-valid native scene %s that differs from the original requirement", async drift => {
  const { prepared, input, normalized } = await nativePlanningFixture();
  const changed = structuredClone(input), scene = changed.asset_preparation.plan.assets.find(row => row.definition.asset_id === "room")!;
  if (drift === "subject") { scene.definition.asset_id = "replacement_room"; for (const layout of changed.layouts) layout.scene.asset_id = "replacement_room"; }
  else scene.definition.invariants = scene.definition.invariants.filter(row => row.id !== "shared_scene");
  const failure: unknown = await new PlanValidator().validate({ ...normalized, execution_request: { kind: "short-drama", input: changed } }, prepared.validation).then(() => undefined, error => error);
  expect(planningValidationFeedback(failure, "validation")).toEqual({ schema_version: 1, boundary: "validation", kind: "guard", guard: drift === "subject" ? "native_continuity_subject_missing" : "native_continuity_invariants_missing" });
});

it.each(["output-size", "output-height", "output-fps", "output-duration", "output-tolerance", "locked-duration", "unlocked-policy", "auto-policy", "shot-order", "work-id", "work-revision", "work-digest"] as const)("refuses native %s drift from the original work before approval", async drift => {
  const { prepared, input, normalized } = await nativePlanningFixture();
  const changed = structuredClone(input);
  switch (drift) {
    case "output-size": changed.output.width += 8; break;
    case "output-height": changed.output.height += 8; break;
    case "output-fps": changed.output.fps = { numerator: 24, denominator: 1 }; break;
    case "output-duration": changed.output.duration_frames += 1; break;
    case "output-tolerance": changed.output.duration_tolerance_frames += 1; break;
    case "locked-duration": changed.shots[0]!.duration_frames! -= 1; break;
    case "unlocked-policy": changed.shots[0]!.duration_policy = "explicit"; break;
    case "auto-policy": changed.shots[0]!.duration_policy = "auto"; break;
    case "shot-order": {
      // The first shot is silent, so this isolates shot order from dialogue order.
      [changed.shots[0], changed.shots[1]] = [changed.shots[1]!, changed.shots[0]!];
      break;
    }
    case "work-id": changed.work.id = "foreign_work"; break;
    case "work-revision": changed.work.revision += 1; break;
    case "work-digest": changed.work.digest = "e".repeat(64); break;
  }
  const failure: unknown = await new PlanValidator().validate({ ...normalized, execution_request: { kind: "short-drama", input: changed } }, prepared.validation).then(() => undefined, error => error);
  expect(failure).toBeInstanceOf(Error);
  if (!(failure instanceof Error)) return;
  expect(failure.message).toMatch(drift.startsWith("output") ? /original work output/u : drift.startsWith("work") ? /original work identity/u : drift === "shot-order" ? /original continuity shot identities/u : /locked shot frame clock/u);
  expect(planningValidationFeedback(failure, "validation")).toEqual({ schema_version: 1, boundary: "validation", kind: "guard", guard: drift.startsWith("output") ? "native_work_output_mismatch" : drift.startsWith("work") ? "native_work_identity_mismatch" : drift === "shot-order" ? "native_continuity_shot_identity_mismatch" : "locked_shot_clock_mismatch" });
});

it("admits an equivalent rational native frame rate while retaining every locked shot", async () => {
  const { prepared, input, normalized } = await nativePlanningFixture();
  const changed = { ...input, output: { ...input.output, fps: { numerator: 60, denominator: 2 } } };
  const admitted = await new PlanValidator().validate({ ...normalized, execution_request: { kind: "short-drama", input: changed } }, prepared.validation);
  expect(admitted.execution_request).toEqual({ kind: "short-drama", input: changed });
});
