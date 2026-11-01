import { afterEach, expect, it, vi } from "vitest";
import { createStandardInput } from "@onepix/application";
import { creationExecutionInputsSchema } from "@onepix/agent-contracts";
import { pipelineRequestSchema, taskSessionIdSchema, templateBundleRefSchema, type VideoCreationDocumentV2 } from "@onepix/domain";
import { creationFixture } from "../../../../packages/application/test/creation-fixture.js";
import { DesktopCreationLiveStage } from "../../src/utility/task-session/creation-live-stage.js";
import { DesktopPipelineSourceOwner } from "../../src/utility/composition/pipeline-source-owner.js";

const digest = "a".repeat(64), task_id = `task_${"a".repeat(26)}`, task_session_id = taskSessionIdSchema.parse(`task_session_${"a".repeat(26)}`);
const select = (model_id: string) => ({ provider_id: "configured-provider", profile_id: `provider_profile_${"a".repeat(26)}`, model_id });
const template = templateBundleRefSchema.parse({ id: "onepix.720x1280.fixture", version: "1.0.0", digest });
const signal = new AbortController().signal;
afterEach(() => vi.restoreAllMocks());

function document(mode: "missing" | "unrealized" | "independent" | "conditioned"): VideoCreationDocumentV2 {
  const value = creationFixture();
  if (mode === "missing") return value;
  value.continuity = { schema_version: 1, requirements: [], visual_pins: [], voice_pins: [] };
  if (mode === "independent") return value;
  value.continuity.requirements = [{ id: "cast", kind: "character", shot_ids: ["shot_1", "shot_2"], invariants: "The same two people retain their winter clothing.", visual_inputs: [{ pin_id: "cast_image", role: "reference_image" }] }];
  if (mode === "conditioned") {
    value.continuity.visual_pins = [{ id: "cast_image", kind: "character", artifact: { id: "image_a", revision: 0 }, locked: true }];
    value.shots[0]!.continuity = { visuals: [{ pin_id: "cast_image", role: "reference_image" }] };
    value.shots[1]!.continuity = { visuals: [{ pin_id: "cast_image", role: "reference_image" }] };
  }
  return value;
}

function request(value: VideoCreationDocumentV2) {
  const input = createStandardInput({ schema_version: 2, mode: "fixed", text: "First scene.\nSecond scene.\nThird scene.", split_mode: "line", text_selection: select("text"), visual: select("video"), speech: null, authoring: { schema_version: 1, narration: false, visual_kind: "video", shots: value.shots.map(shot => ({ id: shot.id, visual_kind: "video" })) } }, { defaultTemplate: template });
  return pipelineRequestSchema.parse({ schema_version: 1, pipeline_id: "standard", pipeline_version: "1.0.0", input });
}

function live(value: VideoCreationDocumentV2) {
  const effects: string[] = [], admission = vi.fn(async () => { throw Error("NEXT_NATIVE_ADMISSION_BOUNDARY"); });
  const entry = { admissions: { get: admission }, dependencies: { workspaces: { create: async () => { effects.push("workspace"); } }, snapshots: { retainForTasks: async () => { effects.push("snapshot"); throw Error("unexpected_snapshot"); } }, kernel: { startWithAcceptance: () => { effects.push("provider"); throw Error("unexpected_provider"); } } } };
  const inputs = creationExecutionInputsSchema.parse({ schema_version: 1, provider_snapshot: { id: `provider_snapshot_${digest}`, digest }, capability_catalog: ["text", "video"].map(capability => ({ ...select(capability), capabilities: [capability], alias: "Saved", provider_display_name: "Configured", model_display_name: capability,...(capability==="video"?{video_input_roles:["reference_image"]}:{}) })), capability_defaults: { text: select("text"), video: select("video") }, standard_template: template });
  const stage = new DesktopCreationLiveStage(entry as never, {} as never, "original", async () => inputs);
  vi.spyOn(stage, "authorization").mockResolvedValue({} as never);
  const state = { session: { task_session_id }, document: value, operations: [] } as unknown as Parameters<typeof stage.prepare>[1];
  const pipeline = request(value), command = { schema_version: 2 as const, type: "command" as const, tool: { id: "pipeline.execute", version: "1.0.0" }, input: { kind: pipeline.pipeline_id, input: pipeline.input }, assistant_message: "Create the authorized film" };
  const prepare = () => stage.prepare(command, state, {} as Parameters<typeof stage.prepare>[2]);
  return { prepare, effects, admission, pipeline };
}

it.each(["missing", "unrealized"] as const)("rejects %s cross-shot requirements at live admission before workspace or snapshot effects", async mode => {
  const f = live(document(mode));
  await expect(f.prepare()).rejects.toThrow(`creation_continuity_not_ready:${mode === "missing" ? "declaration_required" : "visual_pin_missing"}`);
  expect(f.admission).not.toHaveBeenCalled(); expect(f.effects).toEqual([]);
});

it.each(["independent", "conditioned"] as const)("admits explicit %s work to the existing native admission boundary", async mode => {
  const f = live(document(mode));
  await expect(f.prepare()).rejects.toThrow("NEXT_NATIVE_ADMISSION_BOUNDARY");
  expect(f.admission).toHaveBeenCalledOnce(); expect(f.effects).toEqual([]);
  expect((f.pipeline.input as { authoring: { shots: { id: string }[] } }).authoring.shots.map(shot => shot.id)).toEqual(["shot_1", "shot_2", "shot_3"]);
});

it.each(["renamed_shot", "source_reuse"] as const)("refuses %s for required conditioning at live admission", async mutation => {
  const f = live(document("conditioned")), authoring = (f.pipeline.input as { authoring: { shots: { id: string; source_work?: { id: string; revision: number } }[] } }).authoring;
  if (mutation === "renamed_shot") authoring.shots[1]!.id = "replacement";
  else authoring.shots[0]!.source_work = { id: "image_a", revision: 0 };
  await expect(f.prepare()).rejects.toThrow(`creation_continuity_authoring:${mutation === "renamed_shot" ? "shot_missing" : "source_strategy_conflict"}`);
  expect(f.admission).not.toHaveBeenCalled(); expect(f.effects).toEqual([]);
});

function source(value: VideoCreationDocumentV2, pipeline = request(value)) {
  const effects: string[] = [];
  const owner = new DesktopPipelineSourceOwner({ root: "/dev/null", tasks: { loadRun: async () => ({ task_id, pipeline_id: "standard", pipeline_version: "1.0.0", status: "running", origin: { kind: "creation", operation_id: "original", task_session_id } }) }, workspaces: { load: async () => ({ task_id }) }, creationAuthority: { resolveProducerOwner: async () => ({ parent: { task_id, request: pipeline, document: value } }) }, resources: { resolve: async () => { effects.push("resource_read"); throw Error("unexpected_resource_read"); } }, artifacts: { put: async () => { effects.push("copy"); throw Error("unexpected_copy"); } } } as never);
  return { preflight: () => owner.preflight(task_id, pipeline, signal), pipeline, effects };
}

it("does not let an empty Agent draft hide a generated multi-shot graph, while preserving the native form declaration",async()=>{
 const value=document("missing");value.shots=[];value.timeline.clips=[];
 const pipeline=pipelineRequestSchema.parse({schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:createStandardInput({schema_version:2,mode:"generate",text:"A three-scene story",n_scenes:3,text_selection:select("text"),visual:select("video"),speech:null,authoring:{schema_version:1,narration:false,visual_kind:"video"}},{defaultTemplate:template})});
 const agent=source(value,pipeline);await expect(agent.preflight()).rejects.toThrow("creation_continuity_not_ready:declaration_required");expect(agent.effects).toEqual([]);
 value.continuity={schema_version:1,requirements:[],visual_pins:[],voice_pins:[]};
 await expect(source(value,pipeline).preflight()).resolves.toBeUndefined();
});

it.each(["missing", "unrealized"] as const)("rejects %s cross-shot requirements at the original pipeline source boundary", async mode => {
  const f = source(document(mode));
  await expect(f.preflight()).rejects.toThrow(`creation_continuity_not_ready:${mode === "missing" ? "declaration_required" : "visual_pin_missing"}`);
  expect(f.effects).toEqual([]);
});

it.each(["independent", "conditioned"] as const)("preflights exact %s authoring without adding source effects", async mode => {
  const f = source(document(mode));
  await expect(f.preflight()).resolves.toBeUndefined(); expect(f.effects).toEqual([]);
});

it("refuses conditioned source reuse at the native pipeline boundary", async () => {
  const f = source(document("conditioned"));
  (f.pipeline.input as { authoring: { shots: { source_work?: { id: string; revision: number } }[] } }).authoring.shots[0]!.source_work = { id: "image_a", revision: 0 };
  await expect(f.preflight()).rejects.toThrow("creation_continuity_authoring:source_strategy_conflict");
  expect(f.effects).toEqual([]);
});
