import {unavailableDramaGenerationAuthority} from "./drama-services-fixture.js";
import {dramaPresentationFixture} from "./drama-presentation-host-fixture.js";
import {expect,it} from "vitest";
import {shortDramaContextSchema} from "@onepix/pipelines";
import {dramaStoryboardHostFixture} from "./drama-storyboard-host-fixture.js";
const signal=new AbortController().signal;
it.each([false,true])("the native task factory uses the original admission and shared asset/speech owners with ordinary draft caption: %s",async draftCaption=>{
 const {createUtilityShortDramaTaskServiceFactory}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/services.js"),{f,options}=await dramaStoryboardHostFixture(),asset=f.f.f,admission=asset.f.admission;if("kind"in admission.request)throw Error("pipeline");
 if(draftCaption){
  const {productionDigest}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/files.js"),{creationAdmissionIdentity}=await import("@onepix/agent-contracts");
  if(admission.document.work_kind!=="video")throw Error("Original video required");
  admission.document.shots[2]!.caption="闪身步！";admission.document.shots[2]!.caption_timing={start_frame:40,duration_frames:55};
  admission.request.input.work={id:admission.document.id,revision:admission.document.revision,digest:productionDigest(admission.document)};admission.input_digest=productionDigest(admission.request);admission.identity_digest=productionDigest(creationAdmissionIdentity(admission));
 }
 const original=structuredClone(admission.document);
 const presentation=await dramaPresentationFixture(f.f.input.template);
 const standardTaskServices={create:()=>({services:{assets:{...asset.imageAssets,...f.options.assets}}})};
 const factory=createUtilityShortDramaTaskServiceFactory({...asset.hostOptions,authenticateGeneration:unavailableDramaGenerationAuthority,standardTaskServices:standardTaskServices as never,composition:()=>({sourceAuthority:options.authority,fullPipeline:{prepare:async()=>presentation,options:{runtime:{},utilityRoot:"unused"}}}) as never,audio:f.options.audio as never}),created=factory.create(options.lease),context=shortDramaContextSchema.parse(await created.definition.createContext(admission.request.input as never,{taskId:admission.task_id} as never));
 const runtime={} as never;expect(created.definition.id).toBe("short-drama");await created.services.drama.preflight(context,signal,runtime);expect(asset.submits()).toBe(0);expect(f.requests).toHaveLength(0);
 context.screenplay=await created.services.drama.resolveScreenplay(context,signal,runtime);context.assets=await created.services.drama.prepareAssets(context,signal,runtime);context.dialogue=await created.services.drama.synthesizeDialogue(context,signal,runtime);context.storyboards=await created.services.drama.planStoryboards(context,signal,runtime);expect(asset.submits()).toBe(10);expect(f.requests).toHaveLength(2);
 await created.services.drama.planStoryboards(context,signal,runtime);expect(asset.submits()).toBe(10);expect(f.requests).toHaveLength(2);await expect(created.services.drama.preflight({...context,task_id:"task_xxxxxxxxxxxxxxxxxxxxxxxxxx"},signal,runtime)).rejects.toThrow("drama_service_original_admission");
 expect(admission.document).toEqual(original);
});
it("refuses an unbound composition recipe before any paid asset, voice or board call",async()=>{
 const {createUtilityShortDramaTaskServiceFactory}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/services.js"),{f,options}=await dramaStoryboardHostFixture(),asset=f.f.f,admission=asset.f.admission;if("kind"in admission.request)throw Error("pipeline");
 const factory=createUtilityShortDramaTaskServiceFactory({...asset.hostOptions,authenticateGeneration:unavailableDramaGenerationAuthority,standardTaskServices:{create:()=>({services:{assets:{...asset.imageAssets,...f.options.assets}}})} as never,composition:()=>({sourceAuthority:options.authority,fullPipeline:{prepare:async()=>({style:{kind:"style",scope:{kind:"global"},id:"controlled-rendering-style",revision:1,digest:"b".repeat(64)},recipes:[]}),options:{runtime:{},utilityRoot:"unused"}}}) as never,audio:f.options.audio as never}),created=factory.create(options.lease),context=shortDramaContextSchema.parse(await created.definition.createContext(admission.request.input as never,{taskId:admission.task_id} as never));
 await expect(created.services.drama.preflight(context,signal,{} as never)).rejects.toThrow("drama_presentation_original_recipe");expect(asset.submits()).toBe(0);expect(f.requests).toHaveLength(0);
});
it("requires the original native stage review host for interactive execution before paid media",async()=>{
 const {createUtilityShortDramaTaskServiceFactory}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/services.js"),{f,options}=await dramaStoryboardHostFixture(),asset=f.f.f,admission=asset.f.admission;if("kind"in admission.request)throw Error("pipeline");asset.f.state.session.execution_policy={schema_version:1,mode:"interactive"};const presentation=await dramaPresentationFixture(f.f.input.template),created=createUtilityShortDramaTaskServiceFactory({...asset.hostOptions,authenticateGeneration:unavailableDramaGenerationAuthority,standardTaskServices:{create:()=>({services:{assets:{...asset.imageAssets,...f.options.assets}}})} as never,composition:()=>({sourceAuthority:options.authority,fullPipeline:{prepare:async()=>presentation,options:{runtime:{},utilityRoot:"unused"}}}) as never,audio:f.options.audio as never}).create(options.lease),context=shortDramaContextSchema.parse(await created.definition.createContext(admission.request.input as never,{taskId:admission.task_id} as never));
 await expect(created.services.drama.preflight(context,signal,{} as never)).rejects.toThrow("production_stage_review_host_required");expect(asset.submits()).toBe(0);expect(f.requests).toHaveLength(0);
});

it("rejects ordinary captions at native short-drama preflight before composition or paid media",async()=>{
 const {productionDigest}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/files.js"),{creationAdmissionIdentity}=await import("@onepix/agent-contracts"),{createUtilityShortDramaTaskServiceFactory}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/services.js"),{f,options}=await dramaStoryboardHostFixture(),asset=f.f.f,admission=asset.f.admission;
 if("kind"in admission.request||admission.document.work_kind!=="video")throw Error("Original video required");
 admission.document.shots[0]!.caption="Authored ordinary caption cannot be silently dropped";admission.request.input.work={id:admission.document.id,revision:admission.document.revision,digest:productionDigest(admission.document)};admission.input_digest=productionDigest(admission.request);admission.identity_digest=productionDigest(creationAdmissionIdentity(admission));
 let compositions=0,videos=0;
 const created=createUtilityShortDramaTaskServiceFactory({...asset.hostOptions,authenticateGeneration:unavailableDramaGenerationAuthority,standardTaskServices:{create:()=>({services:{assets:{...asset.imageAssets,...f.options.assets,generateVideo:async()=>{videos++;throw Error("No video allowed");}}}})} as never,composition:()=>({sourceAuthority:options.authority,fullPipeline:{prepare:async()=>{compositions++;throw Error("Caption conflict must precede composition");},options:{runtime:{},utilityRoot:"unused"}}}) as never,audio:f.options.audio as never}).create(options.lease),context=shortDramaContextSchema.parse(await created.definition.createContext(admission.request.input as never,{taskId:admission.task_id} as never));
 await expect(created.services.drama.preflight(context,signal,{} as never)).rejects.toThrow("drama_authoring_caption_conflict");expect([asset.submits(),f.requests.length,videos,compositions]).toEqual([0,0,0,0]);
});

it.each(["valid", "wrong_voice", "ambiguous", "missing_canonical"] as const)("checks retained voice continuity at authenticated native preflight before paid media: %s", async scenario => {
  const { productionDigest } = await import("../../../../packages/node-engine/src/internal/utility/short-drama/files.js");
  const { creationAdmissionIdentity } = await import("@onepix/agent-contracts");
  const { createUtilityShortDramaTaskServiceFactory } = await import("../../../../packages/node-engine/src/internal/utility/short-drama/services.js");
  const { creationPlanningWorkSnapshot } = await import("@onepix/agent-planning");
  const { shortDramaPipelineInputSchema } = await import("@onepix/application");
  const { assertCreationPlanningWorkNativeContinuity } = await import("../../../../packages/agent-planning/src/creation-work-authoring.js");
  const { f, options } = await dramaStoryboardHostFixture(), asset = f.f.f, admission = asset.f.admission;
  if ("kind" in admission.request || admission.document.work_kind !== "video") throw Error("Original video required");
  const input = shortDramaPipelineInputSchema.parse(admission.request.input);
  if (input.screenplay.kind !== "inline") throw Error("Original inline screenplay required");
  const canonical = structuredClone(input.screenplay.value), voice = input.characters[0]!.voice!;
  admission.document.continuity!.voice_pins = [{ id: "speaker", selection: { ...voice.selection }, voice_id: voice.voice_id, speed: voice.speed, locked: true }];
  admission.document.shots[scenario === "ambiguous" ? 0 : 1]!.continuity = { visuals: [], voice_pin_id: "speaker" };
  if (scenario === "ambiguous") {
    input.characters[1]!.voice = structuredClone(voice);
    input.shots[0]!.dialogue_cues = [{ utterance_id: "line_A", delivery: "on_screen" }, { utterance_id: "line_B", delivery: "on_screen" }];
    input.shots[0]!.speaker_targets = [{ slot: "left", instance_id: "person_A" }, { slot: "right", instance_id: "person_B" }];
    for (const shot of input.shots.slice(1)) { shot.dialogue_cues = []; shot.speaker_targets = []; }
  }
  if (scenario === "wrong_voice") voice.voice_id = "replacement";
  const original = await asset.hostOptions.resources.putJson("task_source_script", canonical, signal);
  const adopted = await asset.hostOptions.resources.putJson(admission.task_id, canonical, signal);
  input.screenplay = { kind: "retained", reference: original };
  input.work = { id: admission.document.id, revision: admission.document.revision, digest: productionDigest(admission.document) };
  admission.request.input = JSON.parse(JSON.stringify(input));
  admission.input_digest = productionDigest(admission.request);
  admission.identity_digest = productionDigest(creationAdmissionIdentity(admission));
  const snapshot = await creationPlanningWorkSnapshot(admission.document);
  expect(() => assertCreationPlanningWorkNativeContinuity(snapshot, input)).not.toThrow();
  const events: string[] = [], presentation = await dramaPresentationFixture(input.template);
  const created = createUtilityShortDramaTaskServiceFactory({
    ...asset.hostOptions, authenticateGeneration: unavailableDramaGenerationAuthority,
    standardTaskServices: { create: () => ({ services: { assets: { ...asset.imageAssets, ...f.options.assets } } }) } as never,
    composition: () => ({ sourceAuthority: options.authority, fullPipeline: { prepare: async () => { events.push("composition"); return presentation; }, options: { runtime: {}, utilityRoot: "unused" } } }) as never,
    audio: f.options.audio as never,
    reuse: { prepare: async () => { events.push("reuse"); }, resolve: async () => undefined, verify: async () => { throw Error("No paid reuse is authorized in this preflight fixture"); } },
    ...(scenario === "missing_canonical" ? {} : { retained: { adopt: async () => {
      events.push("canonical");
      return { original: { reference: original, value: canonical, copy: adopted }, adopted: { reference: adopted, value: canonical } };
    } } }),
  }).create(options.lease);
  const context = shortDramaContextSchema.parse(await created.definition.createContext(input as never, { taskId: admission.task_id } as never));
  const preflight = created.services.drama.preflight(context, signal, {} as never);
  if (scenario === "valid") {
    await expect(preflight).resolves.toBeDefined();
    expect(events).toEqual(["reuse", "canonical", "composition"]);
  } else {
    const reason = scenario === "wrong_voice" ? "creation_continuity_native:voice_mismatch" : scenario === "ambiguous" ? "creation_continuity_native:voice_pin_ambiguous" : "drama_screenplay_original_reader_missing";
    await expect(preflight).rejects.toThrow(reason);
    expect(events).toEqual(scenario === "missing_canonical" ? ["reuse"] : ["reuse", "canonical"]);
  }
  expect([asset.submits(), f.requests.length]).toEqual([0, 0]);
});
