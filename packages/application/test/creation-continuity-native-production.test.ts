import { expect, it } from "vitest";
import { assetSourceBindingSchema, creationContinuityReadiness, resourceRefSchema, videoCreationDocumentSchema } from "@onepix/domain";
import { assertContinuityAuthoring, assertContinuityNativeProduction, assertContinuityNativeProductionForPlanning, assertCreationNativeContinuityFacts, creationNativeContinuityFacts, shortDramaPipelineInputSchema } from "../src/index.js";
import { productionAuthoringFixture } from "./production-authoring-fixture.js";
import { productionFixture, digest } from "./production-snapshot-fixture.js";
import { assertCreationProposal } from "../src/creation/session-service.js";
import { assetFixture } from "./asset-preparation-fixture.js";

function fixture() {
  const document = productionFixture().document, input = shortDramaPipelineInputSchema.parse(productionAuthoringFixture());
  document.continuity = { schema_version: 1, visual_pins: [], voice_pins: [], requirements: [
    { id: "lead", kind: "character", shot_ids: ["S1", "S2"], invariants: "Keep the lead's identity and navy coat.", visual_inputs: [], preparation: { pipeline: "short-drama", subject_ids: ["A"] } },
    { id: "companion", kind: "appearance", shot_ids: ["S1", "S3"], invariants: "Keep the companion's identity and red scarf.", visual_inputs: [], preparation: { pipeline: "short-drama", subject_ids: ["B"] } },
    { id: "room", kind: "scene", shot_ids: ["S1", "S2", "S3"], invariants: "Use the same window table and winter lighting.", visual_inputs: [], preparation: { pipeline: "short-drama", subject_ids: ["room"] } },
  ] };
  for(const requirement of document.continuity.requirements!)for(const subjectId of requirement.preparation!.subject_ids){
    const assetId=requirement.kind==="scene"?subjectId:input.instances.find(row=>row.instance_id===input.characters.find(role=>role.role_id===subjectId)!.instance_id)!.asset_id;
    input.asset_preparation.plan.assets.find(row=>row.definition.asset_id===assetId)!.definition.invariants.push({id:`continuity_${requirement.id}`,kind:requirement.kind==="appearance"?"costume":"identity",value:requirement.invariants,locked:true});
  }
  input.work = { id: document.id, revision: document.revision, digest: digest(document) };
  return { document, input };
}

it("allows fresh fictional cast preparation through the actual native recipe mapping", () => {
  const { document, input } = fixture();
  expect(videoCreationDocumentSchema.safeParse(document).success).toBe(true);
  expect(creationContinuityReadiness(document)).toEqual([]);
  expect(() => assertContinuityNativeProduction(document, input)).not.toThrow();
});

it("accepts only exact existing description guidance when the selected asset has no locked invariant",()=>{
 const {document,input}=fixture(),definition=input.asset_preparation.plan.assets[0]!.definition,requirement=document.continuity!.requirements![0]!;
 definition.invariants=[];requirement.invariants=definition.description;
 expect(()=>assertContinuityNativeProduction(document,input)).not.toThrow();
 requirement.invariants=definition.description.slice(1);expect(()=>assertContinuityNativeProduction(document,input)).toThrow("creation_continuity_native:invariants_missing");
 requirement.invariants="New invented costume";expect(()=>assertContinuityNativeProduction(document,input)).toThrow("creation_continuity_native:invariants_missing");
 requirement.invariants=definition.description;definition.invariants=[{id:"original_lock",kind:"identity",value:"Keep the original navy coat.",locked:true}];expect(()=>assertContinuityNativeProduction(document,input)).toThrow("creation_continuity_native:invariants_missing");
});

it("does not let explicit native preparation become independent text-only standard authoring", () => {
  const { document } = fixture();
  expect(() => assertContinuityAuthoring(document, { schema_version: 1, narration: false, visual_kind: "video", shots: document.shots.map(shot => ({ id: shot.id, visual_kind: "video" })) })).toThrow("creation_continuity_authoring:native_preparation_required");
});

it.each([
  { name: "work", mutate: (f: ReturnType<typeof fixture>) => { f.input.work.id = "different_work"; }, reason: "work_mismatch" },
  { name: "shot identity", mutate: (f: ReturnType<typeof fixture>) => { f.input.shots[0]!.shot_id = "replacement"; }, reason: "shot_identity_mismatch" },
  { name: "subject declaration", mutate: (f: ReturnType<typeof fixture>) => { f.document.continuity!.requirements![0]!.preparation!.subject_ids = ["unknown_role"]; }, reason: "subject_missing" },
  { name: "visible character scope", mutate: (f: ReturnType<typeof fixture>) => { f.document.continuity!.requirements![0]!.shot_ids.push("S3"); }, reason: "subject_not_in_shot" },
  { name: "exact scene asset", mutate: (f: ReturnType<typeof fixture>) => { f.document.continuity!.requirements![2]!.preparation!.subject_ids = ["scene"]; }, reason: "subject_missing" },
  { name: "outfit prompt conditioning", mutate: (f: ReturnType<typeof fixture>) => { f.input.asset_preparation.plan.assets[0]!.definition.invariants = []; }, reason: "invariants_missing" },
])("refuses a native recipe that drops required $name", ({ mutate, reason }) => {
  const f = fixture(); mutate(f);
  expect(() => assertContinuityNativeProduction(f.document, f.input)).toThrow(`creation_continuity_native:${reason}`);
});

it("maps character role IDs through their actual asset instance instead of assuming asset names match roles", () => {
  const { document, input } = fixture();
  input.characters[0]!.role_id = "lead_role";
  if (input.screenplay.kind !== "inline") throw Error("inline fixture required");
  input.screenplay.value.roles[0]!.role_id = "lead_role";
  input.screenplay.value.scenes[0]!.utterances[0]!.role_id = "lead_role";
  document.continuity!.requirements![0]!.preparation!.subject_ids = ["lead_role"];
  expect(shortDramaPipelineInputSchema.safeParse(input).success).toBe(true);
  expect(() => assertContinuityNativeProduction(document, input)).not.toThrow();
});

it("does not let planned native preparation erase an already intended real reference", () => {
  const { document } = fixture(), requirement = document.continuity!.requirements![0]!;
  requirement.visual_inputs = [{ pin_id: "unrealized_original", role: "reference_image" }];
  expect(creationContinuityReadiness(document)).toContainEqual(expect.objectContaining({ code: "visual_pin_missing", pin_id: "unrealized_original" }));
});

function originalReferenceFixture() {
  const f = fixture(), asset = f.input.asset_preparation.plan.assets[0]!;
  const source = assetSourceBindingSchema.parse({ ...assetFixture("human", ["front"], ["front"]).asset.sources[0]!, asset_id: asset.definition.asset_id });
  asset.sources = [source]; asset.definition.source_binding_ids = [source.id];
  asset.nodes[0]!.source_binding_id = source.id;
  const invariant = "Preserve the exact official face and winter coat";
  asset.definition.invariants.push({ id: "official_identity", kind: "identity", value: invariant, locked: true });
  f.document.artifacts.push({ id: "official_image", revision: 1, kind: "image", digest: source.source.digest, content: source.source, dependencies: [] });
  f.document.continuity!.visual_pins.push({ id: "official_character", kind: "character", artifact: { id: "official_image", revision: 1 }, locked: true });
  f.document.continuity!.requirements!.push({ id: "original_reference", kind: "character", shot_ids: ["S1", "S2"], invariants: invariant, visual_inputs: [{ pin_id: "official_character", role: "reference_image" }] });
  for (const shot of f.document.shots.filter(row => row.id === "S1" || row.id === "S2")) shot.continuity = { visuals: [{ pin_id: "official_character", role: "reference_image" }] };
  f.input.work.digest = digest(f.document);
  return f;
}

it("keeps exact original reference associations when native preparation also introduces a scene", () => {
  const { document, input } = originalReferenceFixture();
  expect(() => assertContinuityNativeProduction(document, input)).not.toThrow();
});

it("conditions generated character views on both exact pinned library images without claiming adopted views", () => {
  const { document, input } = originalReferenceFixture();
  const reference = input.asset_preparation.plan.assets[0]!.sources[0]!.source;
  const companion = { ...reference, id: `art_${"c".repeat(26)}`, digest: "c".repeat(64) };
  document.artifacts.push({ id: "companion_image", revision: 1, kind: "image", digest: companion.digest, content: companion, dependencies: [] });
  document.continuity!.visual_pins.push({ id: "companion_reference", kind: "character", artifact: { id: "companion_image", revision: 1 }, locked: true });
  const association = { pin_id: "companion_reference", role: "reference_image" as const };
  document.shots[0]!.continuity!.visuals.push(association);
  document.shots[2]!.continuity = { visuals: [association] };
  if (input.screenplay.kind !== "inline") throw Error("inline fixture required");
  for (const scene of input.screenplay.value.scenes) scene.utterances = [];
  for (const shot of input.shots) { shot.dialogue_cues = []; shot.speaker_targets = []; }
  for (const [index, exactReference] of [reference, companion].entries()) {
    const role = input.characters[index]!, originalRoleId = role.role_id;
    role.role_id = document.continuity!.visual_pins[index]!.id;
    input.screenplay.value.roles[index]!.role_id = role.role_id;
    const prepared = document.continuity!.requirements!.find(requirement => requirement.preparation?.subject_ids.includes(originalRoleId))!;
    prepared.preparation!.subject_ids = [role.role_id];
    const asset = input.asset_preparation.plan.assets[index]!;
    asset.sources = [];
    asset.definition.source_binding_ids = [];
    delete asset.nodes[0]!.source_binding_id;
    Object.assign(asset.nodes[0]!, { reference_artifact: exactReference });
  }
  input.work.digest = digest(document);

  expect(() => assertContinuityNativeProductionForPlanning(document, input)).not.toThrow();
  const scenePlan=structuredClone(input),assets=scenePlan.asset_preparation.plan.assets;
  delete assets[0]!.nodes[0]!.reference_artifact;
  assets[2]!.definition.invariants.push(...assets[0]!.definition.invariants.map(invariant=>({...invariant,id:`copied_${invariant.id}`})));
  assets[2]!.nodes[0]!.reference_artifact=reference;
  expect(() => assertContinuityNativeProductionForPlanning(document, scenePlan)).toThrow("creation_continuity_native:reference_missing");
  const wrongRole=structuredClone(input);
  wrongRole.characters[0]!.instance_id=input.characters[1]!.instance_id;
  wrongRole.characters[1]!.instance_id=input.characters[0]!.instance_id;
  const wrongRoleDocument=structuredClone(document);
  wrongRoleDocument.continuity!.requirements=wrongRoleDocument.continuity!.requirements!.filter(requirement=>requirement.kind==="scene"||!requirement.preparation);
  expect(() => assertContinuityNativeProductionForPlanning(wrongRoleDocument, wrongRole)).toThrow("creation_continuity_native:reference_missing");
  Object.assign(input.asset_preparation.plan.assets[1]!.nodes[0]!, { reference_artifact: reference });
  expect(() => assertContinuityNativeProductionForPlanning(document, input)).toThrow("creation_continuity_native:reference_missing");
});

it.each(["missing", "foreign", "unused", "invariants"] as const)("refuses native preparation that drops original reference %s conditioning", drift => {
  const { document, input } = originalReferenceFixture(), asset = input.asset_preparation.plan.assets[0]!;
  if (drift === "missing") asset.sources = [];
  if (drift === "foreign") asset.sources[0]!.source = { ...asset.sources[0]!.source, digest: "d".repeat(64) };
  if (drift === "unused") { delete asset.nodes[0]!.source_binding_id; asset.sources[0]!.known_view = "back"; }
  if (drift === "invariants") asset.definition.invariants = asset.definition.invariants.filter(row => row.id !== "official_identity");
  expect(() => assertContinuityNativeProduction(document, input)).toThrow(drift === "invariants" ? "creation_continuity_native:invariants_missing" : "creation_continuity_native:reference_missing");
});

it.each(["adopt", "transform"] as const)("does not treat an unrelated dependency as original reference conditioning for %s", kind => {
  const { document, input } = originalReferenceFixture(), asset = input.asset_preparation.plan.assets[0]!, original = asset.sources[0]!;
  const foreign = assetSourceBindingSchema.parse({ ...original, id: "foreign_source", source: { ...original.source, id: `art_${"f".repeat(26)}`, digest: "f".repeat(64) } });
  asset.sources.push(foreign); asset.definition.source_binding_ids.push(foreign.id);
  const selected = asset.nodes[0]!, parent = asset.nodes[1]!;
  parent.kind = "generate"; parent.source_binding_id = original.id; parent.depends_on = [];
  selected.kind = kind; selected.source_binding_id = foreign.id; selected.depends_on = [parent.id];
  expect(() => assertContinuityNativeProduction(document, input)).toThrow("creation_continuity_native:reference_missing");
});

it("retains an original known view adopted implicitly without an explicit preparation node", () => {
  const { document, input } = originalReferenceFixture(), asset = input.asset_preparation.plan.assets[0]!;
  const front = asset.nodes.find(node => node.angle === "front")!;
  asset.nodes = asset.nodes.filter(node => node !== front).map(node => ({
    ...node, depends_on: node.depends_on.filter(id => id !== front.id),
  }));
  expect(() => assertContinuityNativeProduction(document, input)).not.toThrow();
});

it.each(["voice", "model", "speed"] as const)("retains the original %s of a pinned native speaker", drift => {
  const { document, input } = fixture(), voice = input.characters[0]!.voice!;
  document.continuity!.voice_pins.push({ id: "original_speaker", selection: { ...voice.selection }, voice_id: voice.voice_id, speed: voice.speed, locked: true });
  document.shots.find(row => row.id === "S2")!.continuity = { visuals: [], voice_pin_id: "original_speaker" };
  expect(() => assertContinuityNativeProduction(document, input)).not.toThrow();
  if (drift === "voice") voice.voice_id = "replacement";
  if (drift === "model") voice.selection.model_id = "replacement";
  if (drift === "speed") voice.speed = 1.1;
  expect(() => assertContinuityNativeProduction(document, input)).toThrow("creation_continuity_native:voice_mismatch");
});

it.each(["scope", "subject"] as const)("preserves native %s bindings after their production snapshot is realized", mutation => {
  const { document: before } = fixture();
  before.production = { schema_version: 1, recipe: { id: "short-drama", version: "1.0.0" }, snapshot: resourceRefSchema.parse({ schema_version: 1, id: `res_${"a".repeat(26)}`, task_id: "task_fixture", digest: "a".repeat(64) }) };
  const after = structuredClone(before); after.revision++;
  if(mutation==="scope")after.continuity!.requirements![0]!.shot_ids=["S1"];
  else after.continuity!.requirements![0]!.preparation!.subject_ids=["B"];
  expect(()=>assertCreationProposal(before,after)).toThrow();
});

function pinnedVoiceFixture() {
  const f = fixture(), voice = f.input.characters[0]!.voice!;
  f.document.continuity!.voice_pins.push({ id: "original_speaker", selection: { ...voice.selection }, voice_id: voice.voice_id, speed: voice.speed, locked: true });
  f.document.shots.find(row => row.id === "S2")!.continuity = { visuals: [], voice_pin_id: "original_speaker" };
  return f;
}

it("retains a pinned voice across every cue for the same canonical speaker without rewriting dialogue", () => {
  const { document, input } = pinnedVoiceFixture();
  if (input.screenplay.kind !== "inline") throw Error("inline fixture required");
  const lines = input.screenplay.value.scenes[0]!.utterances;
  lines.splice(1, 0, { ...lines[0]!, utterance_id: "line_A_second", text: "Keep this second canonical line exactly." });
  input.shots[1]!.dialogue_cues.push({ utterance_id: "line_A_second", delivery: "on_screen" });
  expect(shortDramaPipelineInputSchema.safeParse(input).success).toBe(true);
  const before = structuredClone(input.screenplay);
  expect(() => assertCreationNativeContinuityFacts(creationNativeContinuityFacts(document), input)).not.toThrow();
  expect(input.screenplay).toEqual(before);
  input.characters[0]!.voice!.voice_id = "replacement";
  expect(() => assertCreationNativeContinuityFacts(creationNativeContinuityFacts(document), input)).toThrow("creation_continuity_native:voice_mismatch");
});

it("refuses to assign one shot voice pin to multiple canonical speakers even when their voices match", () => {
  const { document, input } = pinnedVoiceFixture();
  document.shots[1]!.continuity = { visuals: [] };
  document.shots[0]!.continuity = { visuals: [], voice_pin_id: "original_speaker" };
  input.characters[1]!.voice = structuredClone(input.characters[0]!.voice!);
  input.shots[0]!.dialogue_cues = [
    { utterance_id: "line_A", delivery: "on_screen" },
    { utterance_id: "line_B", delivery: "on_screen" },
  ];
  input.shots[0]!.speaker_targets = [{ slot: "left", instance_id: "person_A" }, { slot: "right", instance_id: "person_B" }];
  for (const shot of input.shots.slice(1)) { shot.dialogue_cues = []; shot.speaker_targets = []; }
  expect(shortDramaPipelineInputSchema.safeParse(input).success).toBe(true);
  expect(() => assertCreationNativeContinuityFacts(creationNativeContinuityFacts(document), input)).toThrow("creation_continuity_native:voice_pin_ambiguous");
});

it("checks a retained screenplay voice pin against the supplied original canonical screenplay", () => {
  const { document, input } = pinnedVoiceFixture();
  if (input.screenplay.kind !== "inline") throw Error("inline fixture required");
  const canonicalScreenplay = structuredClone(input.screenplay.value);
  input.screenplay = { kind: "retained", reference: resourceRefSchema.parse({ schema_version: 1, id: `res_${"a".repeat(26)}`, task_id: "task_fixture", digest: "a".repeat(64) }) };
  expect(() => assertContinuityNativeProductionForPlanning(document, input)).not.toThrow();
  expect(() => assertCreationNativeContinuityFacts(creationNativeContinuityFacts(document), input, canonicalScreenplay)).not.toThrow();
  expect(() => assertCreationNativeContinuityFacts(creationNativeContinuityFacts(document), input)).toThrow("creation_continuity_native:screenplay_required");
  input.characters[0]!.voice!.voice_id = "replacement";
  expect(() => assertCreationNativeContinuityFacts(creationNativeContinuityFacts(document), input, canonicalScreenplay)).toThrow("creation_continuity_native:voice_mismatch");
});

it("retained voice planning cannot defer exact original visual source conditioning", () => {
  const { document, input } = originalReferenceFixture(), voice = input.characters[0]!.voice!;
  document.continuity!.voice_pins.push({ id: "speaker", selection: { ...voice.selection }, voice_id: voice.voice_id, speed: voice.speed, locked: true });
  document.shots[1]!.continuity!.voice_pin_id = "speaker";
  input.screenplay = { kind: "retained", reference: resourceRefSchema.parse({ schema_version: 1, id: `res_${"a".repeat(26)}`, task_id: "task_fixture", digest: "a".repeat(64) }) };
  expect(() => assertContinuityNativeProductionForPlanning(document, input)).not.toThrow();
  const source = input.asset_preparation.plan.assets[0]!.sources[0]!;
  source.source = { ...source.source, digest: "d".repeat(64) };
  expect(() => assertContinuityNativeProductionForPlanning(document, input)).toThrow("creation_continuity_native:reference_missing");
});
