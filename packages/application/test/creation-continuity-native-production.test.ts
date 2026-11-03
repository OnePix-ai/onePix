import { expect, it } from "vitest";
import { creationContinuityReadiness, resourceRefSchema, videoCreationDocumentSchema } from "@onepix/domain";
import { assertContinuityAuthoring, assertContinuityNativeProduction, shortDramaPipelineInputSchema } from "../src/index.js";
import { productionAuthoringFixture } from "./production-authoring-fixture.js";
import { productionFixture, digest } from "./production-snapshot-fixture.js";
import { assertCreationProposal } from "../src/creation/session-service.js";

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
  input.shots.filter(shot => shot.speaking_role_id === "A").forEach(shot => { shot.speaking_role_id = "lead_role"; });
  document.continuity!.requirements![0]!.preparation!.subject_ids = ["lead_role"];
  expect(shortDramaPipelineInputSchema.safeParse(input).success).toBe(true);
  expect(() => assertContinuityNativeProduction(document, input)).not.toThrow();
});

it("does not let planned native preparation erase an already intended real reference", () => {
  const { document } = fixture(), requirement = document.continuity!.requirements![0]!;
  requirement.visual_inputs = [{ pin_id: "unrealized_original", role: "reference_image" }];
  expect(creationContinuityReadiness(document)).toContainEqual(expect.objectContaining({ code: "visual_pin_missing", pin_id: "unrealized_original" }));
});

it.each(["scope", "subject"] as const)("preserves native %s bindings after their production snapshot is realized", mutation => {
  const { document: before } = fixture();
  before.production = { schema_version: 1, recipe: { id: "short-drama", version: "1.0.0" }, snapshot: resourceRefSchema.parse({ schema_version: 1, id: `res_${"a".repeat(26)}`, task_id: "task_fixture", digest: "a".repeat(64) }) };
  const after = structuredClone(before); after.revision++;
  if(mutation==="scope")after.continuity!.requirements![0]!.shot_ids=["S1"];
  else after.continuity!.requirements![0]!.preparation!.subject_ids=["B"];
  expect(()=>assertCreationProposal(before,after)).toThrow();
});
