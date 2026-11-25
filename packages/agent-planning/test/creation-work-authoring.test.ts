import { expect, test } from "vitest";
import { constraintsSchema, preflightSafeJsonValue } from "@onepix/agent-contracts";
import { defaultStyleBrand, resourceRefSchema, videoCreationDocumentSchema } from "@onepix/domain";
import { creationFixture } from "../../application/test/creation-fixture.js";
import { canonicalSha256, creationPlanningWorkSnapshot } from "../src/index.js";
import { assertCreationPlanningWorkAuthoring, assertCreationPlanningWorkPipeline, assertCreationPlanningWorkNativeContinuity, assertCreationPlanningWorkNativeStyle, normalizeCreationPlanningWorkNativeReference } from "../src/creation-work-authoring.js";
import { planningValidationFeedback } from "../src/planning-validation-diagnostic.js";

async function pendingSubjectFixture(kind:"character"|"appearance"="character",custom=false){
 const {shortDramaPipelineInputSchema}=await import("@onepix/application"),{productionAuthoringFixture}=await import("../../application/test/production-authoring-fixture.js"),{productionFixture,digest}=await import("../../application/test/production-snapshot-fixture.js"),input=shortDramaPipelineInputSchema.parse(productionAuthoringFixture()),document=productionFixture().document;
 const character=input.characters[0]!,instance=input.instances.find(row=>row.instance_id===character.instance_id)!,asset=input.asset_preparation.plan.assets.find(row=>row.definition.asset_id===instance.asset_id)!;
 const invariant="Retain the same cream fur, upright ears, yellow overalls and white shirt in every scoped shot.",sceneInvariant="Retain the same stone alley, crate positions and afternoon light.",styleInvariant="Use the same flat cartoon outlines and colors for every subject and background.";
 asset.definition.invariants=[];input.asset_preparation.plan.assets.find(row=>row.definition.category==="scene")!.definition.invariants=[];
 if(custom){asset.recipe.required_views=asset.recipe.required_views.map(angle=>angle==="front"?"custom":angle);asset.nodes[0]!.angle="custom";asset.nodes[0]!.custom_angle={yaw_degrees:45,pitch_degrees:0};for(const shot of input.shots)for(const view of shot.views.filter(view=>view.instance_id===instance.instance_id)){view.angle="custom";view.custom_angle={yaw_degrees:45,pitch_degrees:0};}}
 document.continuity={schema_version:1,visual_pins:[],voice_pins:[],requirements:[
  {id:"pending_subject",kind,shot_ids:["S1","S2"],visual_inputs:[],invariants:invariant,preparation:{pipeline:"short-drama",subject_ids:[character.role_id]}},
  {id:"pending_scene",kind:"scene",shot_ids:["S1","S2"],visual_inputs:[],invariants:sceneInvariant,preparation:{pipeline:"short-drama",subject_ids:["room"]}},
  {id:"global_look",kind:"style",shot_ids:["S1","S2"],visual_inputs:[],invariants:styleInvariant},
 ]};input.work={id:document.id,revision:document.revision,digest:digest(document)};
 return{document,input,snapshot:(await creationPlanningWorkSnapshot(document))!,invariant,styleInvariant,assetId:asset.definition.asset_id,instanceId:instance.instance_id};
}

test.each(["task", "shot", "unbound"] as const)("preserves frozen %s style authority while carrying unrelated native authoring into the plan", async binding => {
  const { document, input } = await pendingSubjectFixture();
  const preset = { kind: "style" as const, id: "onepix-neutral", scope: { kind: "global" as const }, revision: 1, digest: "a".repeat(64) };
  const camera = { ...preset, id: "selected-camera", digest: "b".repeat(64) };
  const components = { art: null, camera: binding === "task" ? null : camera };
  document.style_selection = binding === "shot" ? { schema_version: 1, preset, shots: [{ shot_id: "S1", components }] } : { schema_version: 1, preset, components };
  document.resource_bindings = binding === "unbound" ? [] : [{ ref: preset, dependencies: [camera], ...(binding === "shot" ? { target_shot_id: "S1" } : {}) }];
  if (binding === "task") delete document.continuity;
  const proposed: NonNullable<typeof input.style> = {
    schema_version: 1,
    locked_invariants: [{ id: "keep_outfit", kind: "costume", value: "Keep the original green sweater", locked: true }],
    brand: defaultStyleBrand,
    art: { schema_version: 1, medium: "3d-animation", palette: "pastels", texture: "clean", lighting: "dusk", details: "", reference_images: [], native_preset: null, policy: { importance: "preferred", mechanisms: ["prompt-guidance"] } },
    camera: { schema_version: 1, framing: "wide", angle: "eye-level", focal_intent: "", motion: "still", strength: 0, pacing: "balanced", transition: "cut", applies_to: ["image", "video"], policy: { importance: "preferred", mechanisms: ["prompt-guidance"] } },
  };
  input.style = proposed;
  input.asset_preparation.style = proposed;
  const snapshot = (await creationPlanningWorkSnapshot(document))!;
  const before = structuredClone(input);
  const normalized = normalizeCreationPlanningWorkNativeReference(snapshot, input);
  const { art: _art, camera: _camera, ...unowned } = proposed;
  expect(normalized.style).toEqual(binding === "unbound" ? proposed : unowned);
  expect(normalized.asset_preparation.style).toEqual(binding === "task" ? unowned : proposed);
  expect(normalized.output).toEqual(input.output);
  expect(normalized.storyboard).toEqual(input.storyboard);
  expect(normalized.asset_preparation.image).toEqual(input.asset_preparation.image);
  expect(input).toEqual(before);
  expect(() => assertCreationPlanningWorkNativeStyle(snapshot, normalized)).not.toThrow();
  if (binding === "unbound") {
    expect(() => assertCreationPlanningWorkNativeStyle(snapshot, input)).not.toThrow();
  } else {
    const expected = [
      { code: "custom", path: ["execution_request", "input", "style", "art"] },
      { code: "custom", path: ["execution_request", "input", "style", "camera"] },
      ...(binding === "task" ? [
        { code: "custom", path: ["execution_request", "input", "asset_preparation", "style", "art"] },
        { code: "custom", path: ["execution_request", "input", "asset_preparation", "style", "camera"] },
      ] : []),
    ];
    expect(() => assertCreationPlanningWorkNativeStyle(snapshot, input)).toThrow("Omit the inline component to preserve the frozen style selection");
    try { assertCreationPlanningWorkNativeStyle(snapshot, input); } catch (error) {
      expect(planningValidationFeedback(error, "validation")).toMatchObject({ kind: "validation", issues: expected });
    }
  }
  expect(normalizeCreationPlanningWorkNativeReference(snapshot, normalized)).toEqual(normalized);
});

test.each(["character","appearance"] as const)("carries pending %s invariants from host facts through exact scoped generated views without source pins",async kind=>{
 for(const custom of [false,true]){
  const f=await pendingSubjectFixture(kind,custom),before=structuredClone(f.input);
  expect(f.snapshot.native_continuity?.visuals).toEqual([]);expect(()=>assertCreationPlanningWorkNativeContinuity(f.snapshot,f.input)).toThrow("invariants_missing");
  const normalized=normalizeCreationPlanningWorkNativeReference(f.snapshot,f.input),asset=normalized.asset_preparation.plan.assets.find(row=>row.definition.asset_id===f.assetId)!;
  expect(asset.definition.invariants).toContainEqual({id:"onepix-continuity-0",kind:"other",value:f.invariant,locked:true});
  expect(()=>assertCreationPlanningWorkNativeContinuity(f.snapshot,normalized)).not.toThrow();expect(f.input).toEqual(before);
  expect(normalized.asset_preparation.style).toEqual(f.input.asset_preparation.style);expect(normalized.asset_preparation.plan.assets.flatMap(row=>row.definition.invariants).some(row=>row.value===f.styleInvariant)).toBe(false);
  expect(normalizeCreationPlanningWorkNativeReference(f.snapshot,normalized)).toEqual(normalized);
 }
});

test.each(["subject","instance","asset","scene-asset","visible","view","claimed-view","angle","custom-angle","adopted-view","duplicate-role","shared-instance","duplicate-instance","duplicate-asset","duplicate-view","duplicate-node","lock-collision","unverified-reference","visual-input","style-subject"] as const)("does not grant pending subject authority across %s",async boundary=>{
 const f=await pendingSubjectFixture("character",boundary==="custom-angle"),input=f.input,character=input.characters[0]!,instance=input.instances.find(row=>row.instance_id===f.instanceId)!,asset=input.asset_preparation.plan.assets.find(row=>row.definition.asset_id===f.assetId)!,shot=input.shots.find(row=>row.shot_id==="S2")!,view=shot.views.find(row=>row.instance_id===f.instanceId)!;
 if(boundary==="subject")f.snapshot.native_continuity!.requirements[0]!.preparation!.subject_ids=["unknown_subject"];
 if(boundary==="visual-input")f.snapshot.native_continuity!.requirements[0]!.visual_inputs=[{pin_id:"unverified_pin",role:"reference_image"}];
 if(boundary==="style-subject")f.snapshot.native_continuity!.requirements[0]!.kind="style";
 if(boundary==="instance")character.instance_id="unknown_instance";
 if(boundary==="asset")instance.asset_id="unknown_asset";
 if(boundary==="scene-asset")instance.asset_id="room";
 if(boundary==="visible")shot.visible_instance_ids=shot.visible_instance_ids.filter(id=>id!==f.instanceId);
 if(boundary==="view")shot.views=shot.views.filter(row=>row!==view);
 if(boundary==="claimed-view")view.view_id="claimed_existing_view";
 if(boundary==="angle")view.angle="top";
 if(boundary==="custom-angle")view.custom_angle={yaw_degrees:90,pitch_degrees:0};
 if(boundary==="adopted-view")asset.nodes[0]!.kind="adopt";
 if(boundary==="duplicate-role")input.characters.push({...character,instance_id:input.instances[1]!.instance_id});
 if(boundary==="shared-instance")input.characters[1]!.instance_id=f.instanceId;
 if(boundary==="duplicate-instance")input.instances.push(structuredClone(instance));
 if(boundary==="duplicate-asset")input.asset_preparation.plan.assets.push(structuredClone(asset));
 if(boundary==="duplicate-view")shot.views.push(structuredClone(view));
 if(boundary==="duplicate-node")asset.nodes.push({...asset.nodes[0]!,id:"ambiguous_front"});
 if(boundary==="lock-collision")asset.definition.invariants.push({id:"onepix-continuity-0",kind:"other",value:"Unrelated unlocked model text",locked:false});
 if(boundary==="unverified-reference"){const {artifactRefSchema}=await import("@onepix/domain");asset.nodes[0]!.reference_artifact=artifactRefSchema.parse({schema_version:1,task_id:"task_unverified",id:`art_${"a".repeat(26)}`,kind:"image",digest:"a".repeat(64)});}
 const normalized=normalizeCreationPlanningWorkNativeReference(f.snapshot,input);
 expect(normalized.asset_preparation.plan.assets.flatMap(row=>row.definition.invariants).some(row=>row.locked&&row.value===f.invariant)).toBe(false);
 if(boundary==="unverified-reference")expect(normalized.asset_preparation.plan.assets[0]!.nodes[0]!.reference_artifact).toEqual(asset.nodes[0]!.reference_artifact);
 expect(()=>assertCreationPlanningWorkNativeContinuity(f.snapshot,normalized)).toThrow();
});

test("keeps the maximum current shot set within the existing constraint node and byte budget", async () => {
  const document = creationFixture();
  document.shots = Array.from({ length: 64 }, (_, index) => ({ ...document.shots[0]!, id: `shot_${index}_${"x".repeat(110)}`,
    intent: "Source prose stays with the work owner.", locked: { visual: false, duration: true, caption: false } }));
  document.timeline.clips = [];
  document.resource_bindings = [];
  const snapshot = await creationPlanningWorkSnapshot(videoCreationDocumentSchema.parse(document));
  expect(snapshot?.shots).toHaveLength(64);
  expect(snapshot).not.toHaveProperty("artifacts");
  expect(snapshot?.shots[0]).not.toHaveProperty("intent");
  expect(constraintsSchema.safeParse({ language: "zh-CN", creation_work: snapshot }).success).toBe(true);
  expect(preflightSafeJsonValue(snapshot, { maxNodes: 1024, maxSerializedBytes: 32 * 1024, maxStringBytes: 1024, maxArrayItems: 64, maxObjectKeys: 32, maxDepth: 8 }).ok).toBe(true);
  await expect(creationPlanningWorkSnapshot({ ...document, shots: [...document.shots, { ...document.shots[0]!, id: "shot_extra" }] })).rejects.toThrow();
});

test("retains normal editing freedom for unlocked shots and accepts the same rational locked clock", async () => {
  const snapshot = (await creationPlanningWorkSnapshot(creationFixture()))!;
  const first = snapshot.shots[0]!;
  const authoring = { schema_version: 1 as const, narration: false, visual_kind: "image" as const,
    output: { ...snapshot.output, fps: { numerator: 60, denominator: 2 } },
    shots: [{ id: first.id, visual_kind: "image" as const, duration_frames: first.duration_frames }] };
  expect(() => assertCreationPlanningWorkAuthoring(snapshot, undefined)).not.toThrow();
  first.locked.duration = true;
  expect(() => assertCreationPlanningWorkAuthoring(snapshot, authoring)).not.toThrow();
  expect(() => assertCreationPlanningWorkAuthoring(snapshot, { ...authoring, shots: [{ ...authoring.shots[0]!, id: "replacement" }] })).toThrow("stable shot identities");
});

test.each(["visual", "voice"] as const)("preserves a shot used by locked %s continuity independently of shot locks", async kind => {
  const document = creationFixture(), shot = document.shots[0]!;
  document.continuity = { schema_version: 1, visual_pins: [], voice_pins: [] };
  if (kind === "visual") {
    document.continuity.visual_pins = [{ id: "character", kind: "character", artifact: { id: "image_a", revision: 0 }, locked: true }];
    shot.continuity = { visuals: [{ pin_id: "character", role: "reference_image" }] };
  } else {
    document.continuity.voice_pins = [{ id: "speaker", selection: { profile_id: "saved-profile", provider_id: "saved-provider", model_id: "saved-model" }, voice_id: "saved-voice", speed: 1, locked: true }];
    shot.continuity = { visuals: [], voice_pin_id: "speaker" };
  }
  const snapshot = (await creationPlanningWorkSnapshot(videoCreationDocumentSchema.parse(document)))!;
  expect(snapshot.shots[0]).toMatchObject({ locked: { visual: false, duration: false, caption: false }, continuity_locked: true });
  const authoring = { schema_version: 1 as const, narration: false, visual_kind: "video" as const, shots: [{ id: shot.id, visual_kind: "video" as const }] };
  expect(() => assertCreationPlanningWorkAuthoring(snapshot, authoring)).not.toThrow();
  expect(() => assertCreationPlanningWorkAuthoring(snapshot, { ...authoring, shots: [{ id: "replacement", visual_kind: "video" }] })).toThrow("locked continuity shot identities");
  expect(() => assertCreationPlanningWorkAuthoring(snapshot, undefined)).toThrow("locked continuity shot identities");
  document.continuity.visual_pins.forEach(pin => { pin.locked = false; });
  document.continuity.voice_pins.forEach(pin => { pin.locked = false; });
  const unlockedSnapshot = await creationPlanningWorkSnapshot(document);
  expect(() => assertCreationPlanningWorkAuthoring(unlockedSnapshot, undefined)).not.toThrow();
  delete shot.continuity;
  document.continuity.visual_pins.forEach(pin => { pin.locked = true; });
  document.continuity.voice_pins.forEach(pin => { pin.locked = true; });
  const unrelatedSnapshot = await creationPlanningWorkSnapshot(document);
  expect(() => assertCreationPlanningWorkAuthoring(unrelatedSnapshot, undefined)).not.toThrow();
});

test("retains required shared style shot identities even when guidance needs no image input", async () => {
  const document = creationFixture();
  document.continuity = { schema_version: 1, visual_pins: [], voice_pins: [], requirements: [{ id: "look", kind: "style", shot_ids: ["shot_1", "shot_2"], invariants: "Consistent watercolor texture and winter lighting.", visual_inputs: [] }] };
  const snapshot = (await creationPlanningWorkSnapshot(document))!;
  expect(snapshot.shots[0]!.continuity_locked).toBe(true);
  expect(snapshot.shots[1]!.continuity_locked).toBe(true);
  expect(snapshot.shots[2]!.continuity_locked).toBe(false);
  expect(() => assertCreationPlanningWorkAuthoring(snapshot, undefined)).toThrow("locked continuity shot identities");
});

test("refuses replacing required reference conditioning with final-source reuse during planning", async () => {
  const document = creationFixture();
  document.continuity = { schema_version: 1, visual_pins: [{ id: "hero", kind: "character", artifact: { id: "image_a", revision: 0 }, locked: true }], voice_pins: [] };
  document.shots[0]!.continuity = { visuals: [{ pin_id: "hero", role: "reference_image" }] };
  const snapshot = (await creationPlanningWorkSnapshot(document))!;
  const authoring = { schema_version: 1 as const, narration: false, visual_kind: "video" as const, shots: [{ id: "shot_1", visual_kind: "video" as const, source_work: { id: "image_a", revision: 0 } }] };
  expect(() => assertCreationPlanningWorkAuthoring(snapshot, authoring)).toThrow("conditioned generation");
});

test("routes new shared subject preparation only through native short-drama with exact work shots", async () => {
  const document = creationFixture();
  document.continuity = { schema_version: 1, visual_pins: [], voice_pins: [], requirements: [{ id: "new_cast", kind: "character", shot_ids: ["shot_1", "shot_2"], invariants: "Keep the newly prepared cast and winter clothing.", visual_inputs: [], preparation: { pipeline: "short-drama", subject_ids: ["lead", "companion"] } }] };
  const snapshot = (await creationPlanningWorkSnapshot(document))!;
  expect(snapshot).toHaveProperty("required_pipeline", "short-drama");
  expect(() => assertCreationPlanningWorkPipeline(snapshot, "standard")).toThrow("must use short-drama");
  expect(() => assertCreationPlanningWorkPipeline(snapshot, "asset-based")).toThrow("must use short-drama");
  const native = { work: { id: snapshot.id, revision: snapshot.revision, digest: snapshot.digest }, output: snapshot.output, shots: document.shots.map(shot => ({ shot_id: shot.id, duration_policy: "explicit" as const, duration_frames: shot.duration_frames })) };
  expect(() => assertCreationPlanningWorkPipeline(snapshot, "short-drama", native)).not.toThrow();
  expect(() => assertCreationPlanningWorkPipeline(snapshot, "short-drama", { ...native, shots: [{ ...native.shots[0]!, shot_id: "replacement" }] })).toThrow("original continuity shot identities");
});

test('retains an exact host-computed work digest and rejects native recipes using another reference',async()=>{
 const document=creationFixture(),digest=await canonicalSha256(document),snapshot=(await creationPlanningWorkSnapshot(document,digest))!,reference={id:document.id,revision:document.revision,digest};
 expect(snapshot).toHaveProperty('digest',digest);
 const native={work:reference,output:snapshot.output,shots:document.shots.map(shot=>({shot_id:shot.id,duration_policy:'explicit' as const,duration_frames:shot.duration_frames}))};
 expect(()=>assertCreationPlanningWorkPipeline(snapshot,'short-drama',native)).not.toThrow();
 for(const changed of [{...reference,digest:'a'.repeat(64)},{...reference,revision:reference.revision+1},{...reference,id:'other-work'}])expect(()=>assertCreationPlanningWorkPipeline(snapshot,'short-drama',{...native,work:changed})).toThrow('original work identity');
 await expect(creationPlanningWorkSnapshot(document,'b'.repeat(64))).rejects.toThrow('original work reference');
});

test.each(['short-drama','asset-preparation','series-production'])('binds %s planning to a work reference without requiring a video shot snapshot',async kind=>{
 const {assertCreationPlanningWorkReference}=await import('../src/creation-work-authoring.js'),reference={id:'work_original',revision:2,digest:'b'.repeat(64)};
 expect(()=>assertCreationPlanningWorkReference(reference,kind,reference)).not.toThrow();
 expect(()=>assertCreationPlanningWorkReference(reference,kind,{...reference,digest:'a'.repeat(64)})).toThrow('original work reference');
});

test("plans retained voice continuity with structural proof while keeping inline voice checks strict", async () => {
  const { productionFixture, digest } = await import("../../application/test/production-snapshot-fixture.js");
  const { productionAuthoringFixture } = await import("../../application/test/production-authoring-fixture.js");
  const { shortDramaPipelineInputSchema } = await import("@onepix/application");
  const { assertCreationPlanningWorkNativeContinuity } = await import("../src/creation-work-authoring.js");
  const document = productionFixture().document, input = shortDramaPipelineInputSchema.parse(productionAuthoringFixture());
  const voice = input.characters[0]!.voice!, invariant = input.asset_preparation.plan.assets[0]!.definition.invariants[0]!.value;
  document.continuity = { schema_version: 1, visual_pins: [], voice_pins: [{ id: "speaker", selection: { ...voice.selection }, voice_id: voice.voice_id, speed: voice.speed, locked: true }], requirements: [
    { id: "lead", kind: "character", shot_ids: ["S2"], invariants: invariant, visual_inputs: [], preparation: { pipeline: "short-drama", subject_ids: ["A"] } },
  ] };
  document.shots[1]!.continuity = { visuals: [], voice_pin_id: "speaker" };
  input.work = { id: document.id, revision: document.revision, digest: digest(document) };
  const snapshot = (await creationPlanningWorkSnapshot(document))!, inline = structuredClone(input.screenplay);
  input.screenplay = { kind: "retained", reference: (await import("@onepix/domain")).resourceRefSchema.parse({ schema_version: 1, task_id: "task_script", id: `res_${"a".repeat(26)}`, digest: "a".repeat(64) }) };
  expect(() => assertCreationPlanningWorkNativeContinuity(snapshot, input)).not.toThrow();
  input.work.id = "different_work";
  expect(() => assertCreationPlanningWorkNativeContinuity(snapshot, input)).toThrow("creation_continuity_native:work_mismatch");
  input.work.id = document.id;
  input.asset_preparation.plan.assets[0]!.definition.invariants = [];
  expect(() => assertCreationPlanningWorkNativeContinuity(snapshot, input)).toThrow("creation_continuity_native:invariants_missing");
  input.asset_preparation.plan.assets[0]!.definition.invariants = [{ id: "identity", kind: "identity", value: invariant, locked: true }];
  input.screenplay = inline;
  input.characters[0]!.voice!.voice_id = "replacement";
  expect(() => assertCreationPlanningWorkNativeContinuity(snapshot, input)).toThrow("creation_continuity_native:voice_mismatch");
});
test("requires host-authenticated generic conditioning refs in a short-drama candidate", async () => {
  const { shortDramaPipelineInputSchema } = await import("@onepix/application");
  const { assertCreationPlanningWorkNativeContinuity, normalizeCreationPlanningWorkNativeReference } = await import("../src/creation-work-authoring.js");
  const { productionAuthoringFixture } = await import("../../application/test/production-authoring-fixture.js");
  const { assetFixture } = await import("../../application/test/asset-preparation-fixture.js");
  const { productionFixture, digest } = await import("../../application/test/production-snapshot-fixture.js");
  const input = shortDramaPipelineInputSchema.parse(productionAuthoringFixture());
  const document = productionFixture().document, original = document.artifacts.find(artifact => artifact.kind === "image")!;
  const source = original.content;
  if (typeof source === "string") throw Error("expected original image");
  const asset = input.asset_preparation.plan.assets[0]!, node = asset.nodes[0]!;
  const scene = input.asset_preparation.plan.assets[2]!.definition;
  document.continuity = {
    schema_version: 1, voice_pins: [],
    visual_pins: [{ id: input.characters[0]!.role_id, kind: "character", artifact: { id: original.id, revision: original.revision }, locked: true }],
    requirements: [{ id: "scene", kind: "scene", shot_ids: ["S1"], invariants: scene.invariants[0]!.value, visual_inputs: [],
      preparation: { pipeline: "short-drama", subject_ids: [scene.asset_id] } }],
  };
  document.shots[0]!.continuity = { visuals: [{ pin_id: input.characters[0]!.role_id, role: "reference_image" }] };
  input.work = { id: document.id, revision: document.revision, digest: digest(document) };
  node.reference_artifact = source;
  const snapshot = (await creationPlanningWorkSnapshot(document))!;

  expect(() => assertCreationPlanningWorkNativeContinuity(snapshot, input)).toThrow("creation_continuity_native:reference_missing");
  const trusted = { ...snapshot, asset_conditioning_references: [source] };
  expect(() => assertCreationPlanningWorkNativeContinuity(trusted, input)).not.toThrow();
  const withoutReference = structuredClone(input);
  delete withoutReference.asset_preparation.plan.assets[0]!.nodes[0]!.reference_artifact;
  const { planningValidationFeedback } = await import("../src/planning-validation-diagnostic.js");
  let failure: unknown;
  try { assertCreationPlanningWorkNativeContinuity(trusted, withoutReference); } catch (error) { failure = error; }
  expect(planningValidationFeedback(failure, "validation")).toMatchObject({
    kind: "guard", guard: "native_continuity_reference_missing", shot_number: 1,
  });
  asset.recipe.required_views.push("top");
  expect(() => assertCreationPlanningWorkNativeContinuity(trusted, input)).toThrow("asset_missing_view_not_authorized");
  asset.recipe.required_views.pop();
  const missing = structuredClone(input);
  delete missing.asset_preparation.plan.assets[0]!.nodes[0]!.reference_artifact;
  missing.asset_preparation.plan.assets[2]!.definition.invariants = [];
  const normalized = normalizeCreationPlanningWorkNativeReference(trusted, missing);
  expect(normalized.asset_preparation.plan.assets[0]!.nodes[0]!.reference_artifact).toEqual(source);
  expect(() => assertCreationPlanningWorkNativeContinuity(trusted, normalized)).not.toThrow();
  expect(missing.asset_preparation.plan.assets[0]!.nodes[0]!.reference_artifact).toBeUndefined();
  const conflicting = structuredClone(missing);
  const wrong = { ...source, digest: "d".repeat(64) };
  conflicting.asset_preparation.plan.assets[0]!.nodes[0]!.reference_artifact = wrong;
  const retainedConflict = normalizeCreationPlanningWorkNativeReference(trusted, conflicting);
  expect(retainedConflict.asset_preparation.plan.assets[0]!.nodes[0]!.reference_artifact).toEqual(wrong);
  expect(() => assertCreationPlanningWorkNativeContinuity(trusted, retainedConflict)).toThrow("creation_continuity_native:reference_missing");
  delete node.reference_artifact;
  const claimedView = { ...assetFixture().asset.sources[0]!, asset_id: asset.definition.asset_id, source };
  asset.sources = [claimedView];
  asset.definition.source_binding_ids = [claimedView.id];
  node.kind = "adopt";
  node.source_binding_id = claimedView.id;
  expect(() => assertCreationPlanningWorkNativeContinuity(trusted, input)).toThrow("creation_continuity_native:reference_missing");
});

test("binds omitted and matching artifact or resource sources to the locked Standard shot's selected original before review", async () => {
  const {normalizeCreationPlanningWorkAuthoring} = await import("../src/creation-work-authoring.js");
  const document = creationFixture();
  const shot = document.shots[2]!;
  shot.locked.visual = true;
  const work = (await creationPlanningWorkSnapshot(document))!;
  const proposed = {schema_version:1 as const,narration:false,visual_kind:"video" as const,shots:[
    {id:shot.id,visual_kind:"video" as const,source_audio:{gain:1,locked:true}},
  ]};
  const bound = normalizeCreationPlanningWorkAuthoring(work, proposed, "standard");
  expect(bound?.shots?.[0]?.source_work).toEqual(shot.selected_visual);
  expect(bound?.shots?.[0]?.source_audio).toEqual(proposed.shots[0]!.source_audio);
  expect(proposed.shots[0]).not.toHaveProperty("source_work");
  expect(()=>assertCreationPlanningWorkAuthoring(work, proposed, "standard")).toThrow("locked visual source");
  expect(()=>assertCreationPlanningWorkAuthoring(work, bound, "standard")).not.toThrow();
  const artifact = document.artifacts.find(item=>item.id===shot.selected_visual?.id)!;
  if (artifact.kind!=="video") throw Error("Expected video");
  const explicit = {...proposed,shots:[{...proposed.shots[0]!,source_artifact:artifact.content}]};
  expect(normalizeCreationPlanningWorkAuthoring(work, explicit, "standard")).toEqual(bound);
  expect(explicit.shots[0]!.source_artifact).toEqual(artifact.content);
  expect(normalizeCreationPlanningWorkAuthoring(work, explicit, "asset-based")?.shots?.[0]?.source_artifact).toEqual(artifact.content);
  const resource = resourceRefSchema.parse({ schema_version: 1, id: `res_${"a".repeat(26)}`, task_id: artifact.content.task_id, digest: artifact.digest });
  const resourceProposal = { ...proposed, shots: [{ ...proposed.shots[0]!, source: resource }] };
  expect(normalizeCreationPlanningWorkAuthoring(work, resourceProposal, "standard")).toEqual(bound);
  expect(resourceProposal.shots[0]!.source).toEqual(resource);
  expect(normalizeCreationPlanningWorkAuthoring(work, resourceProposal, "asset-based")?.shots?.[0]?.source).toEqual(resource);
  for (const alternate of [{source_work:{id:"other",revision:0}}, {source_artifact:{...artifact.content, digest:"b".repeat(64)}}, {source:resourceRefSchema.parse({...resource,digest:"b".repeat(64)})}, {selection:{provider_id:"fixture",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"model"}}, {visual_kind:"image" as const}, {video_size:{width:854,height:480}}]) {
    expect(()=>normalizeCreationPlanningWorkAuthoring(work, {...proposed,shots:[{id:shot.id, visual_kind:"video", ...alternate}]}, "standard")).toThrow("locked visual source");
  }
  expect(()=>normalizeCreationPlanningWorkAuthoring(work, proposed, "asset-based")).toThrow("locked visual source");
  artifact.placeholder={schema_version:1,kind:"storyboard",phase_id:"draft"};
  const pending = (await creationPlanningWorkSnapshot(document))!;
  expect(()=>normalizeCreationPlanningWorkAuthoring(pending, proposed, "standard")).toThrow("locked visual source");
  shot.locked.visual = false;
  const unlocked = (await creationPlanningWorkSnapshot(document))!;
  expect(normalizeCreationPlanningWorkAuthoring(unlocked, explicit, "standard")?.shots?.[0]?.source_artifact).toEqual(artifact.content);
});
