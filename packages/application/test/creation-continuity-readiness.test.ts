import { expect, it } from "vitest";
import { artifactRefSchema, resourceRefSchema, videoCreationDocumentSchema, type VideoCreationDocumentV2 } from "@onepix/domain";
import { assertContinuityAuthoring, assertCreationContinuityReady, creationContinuityInvariantGuidance, creationContinuityReadiness, type PipelineAuthoring } from "../src/index.js";
import { assertCreationProposal } from "../src/creation/session-service.js";
import { creationFixture } from "./creation-fixture.js";

function ready(): VideoCreationDocumentV2 {
  const document = creationFixture();
  document.continuity = {
    schema_version: 1,
    requirements: [{ id: "cast", kind: "appearance", shot_ids: ["shot_1", "shot_2"], invariants: "The same two people keep their red scarf and blue coat.", visual_inputs: [{ pin_id: "cast_image", role: "reference_image" }] }],
    visual_pins: [{ id: "cast_image", kind: "character", artifact: { id: "image_a", revision: 0 }, locked: true }], voice_pins: [],
  };
  document.shots[0]!.continuity = { visuals: [{ pin_id: "cast_image", role: "reference_image" }] };
  document.shots[1]!.continuity = { visuals: [{ pin_id: "cast_image", role: "reference_image" }] };
  return document;
}
const authoring = (): PipelineAuthoring => ({ schema_version: 1, narration: false, visual_kind: "video", shots: [{ id: "shot_1", visual_kind: "video" }, { id: "shot_2", visual_kind: "video" }] });

it("admits fully realized scoped references and independent shots", () => {
  expect(creationContinuityReadiness(ready())).toEqual([]);
  expect(() => assertCreationContinuityReady(ready())).not.toThrow();
  expect(creationContinuityReadiness(creationFixture())).toEqual([{ code: "declaration_required" }]);
  const independent = ready(); independent.continuity!.requirements = [];
  expect(creationContinuityReadiness(independent)).toEqual([]);
});

it.each([
  { name: "required real input", change: (doc: VideoCreationDocumentV2) => { doc.continuity!.requirements![0]!.visual_inputs = []; }, code: "visual_input_required" },
  { name: "scope shot", change: (doc: VideoCreationDocumentV2) => { doc.continuity!.requirements![0]!.shot_ids[1] = "missing"; }, code: "shot_missing" },
  { name: "pin", change: (doc: VideoCreationDocumentV2) => { doc.continuity!.visual_pins = []; }, code: "visual_pin_missing" },
  { name: "pin lock", change: (doc: VideoCreationDocumentV2) => { doc.continuity!.visual_pins[0]!.locked = false; }, code: "visual_pin_unlocked" },
  { name: "exact image revision", change: (doc: VideoCreationDocumentV2) => { doc.continuity!.visual_pins[0]!.artifact.revision = 9; }, code: "visual_artifact_missing" },
  { name: "second shot input", change: (doc: VideoCreationDocumentV2) => { doc.shots[1]!.continuity!.visuals = []; }, code: "visual_association_missing" },
])("refuses ready when a declared $name is unrealized", ({ change, code }) => {
  const document = ready(); change(document);
  expect(creationContinuityReadiness(document)).toContainEqual(expect.objectContaining({ code, requirement_id: "cast" }));
  expect(() => assertCreationContinuityReady(document)).toThrow("creation_continuity_not_ready");
});

it("allows shared style guidance without inventing an image and emits it only for scoped shots", () => {
  const document = ready();
  document.continuity!.requirements = [{ id: "look", kind: "style", shot_ids: ["shot_1", "shot_2"], invariants: "Muted winter light and the same soft watercolor texture.", visual_inputs: [] }];
  expect(creationContinuityReadiness(document)).toEqual([]);
  expect(creationContinuityInvariantGuidance(document, "shot_1")).toContain("Muted winter light and the same soft watercolor texture.");
  expect(creationContinuityInvariantGuidance(document, "shot_2")).toBe(creationContinuityInvariantGuidance(document, "shot_1"));
  expect(creationContinuityInvariantGuidance(document, "shot_3")).toBe("");
});

it.each(["remove", "scope", "kind", "input", "association"] as const)("preserves realized continuity across an Agent %s revision", mutation => {
  const before = ready(); if (mutation === "association") before.continuity!.visual_pins[0]!.locked = false;
  const after = structuredClone(before); after.revision++;
  const requirement = after.continuity!.requirements![0]!;
  if (mutation === "remove") after.continuity!.requirements = [];
  if (mutation === "scope") requirement.shot_ids = ["shot_1"];
  if (mutation === "kind") requirement.kind = "style";
  if (mutation === "input") requirement.visual_inputs = [];
  if (mutation === "association") { after.continuity!.visual_pins[0]!.locked = false; after.shots[1]!.continuity!.visuals = []; }
  expect(() => assertCreationProposal(before, after)).toThrow();
});

it("permits ordinary outfit refinement while retaining the exact cast, scope and image bindings", () => {
  const before = ready(), after = structuredClone(before); after.revision++;
  after.continuity!.requirements![0]!.invariants = "The same two people keep the red scarf; refine the blue coat to a navy winter coat.";
  expect(() => assertCreationProposal(before, after)).not.toThrow();
  expect(creationContinuityReadiness(after)).toEqual([]);
  expect(creationContinuityInvariantGuidance(after, "shot_2")).toContain("navy winter coat");
  expect(after.continuity!.visual_pins).toEqual(before.continuity!.visual_pins);
  expect(after.shots.map(shot => shot.continuity)).toEqual(before.shots.map(shot => shot.continuity));
});

it("repairs an unrealized draft scope and pending reference identity without releasing image locks", () => {
  const after = ready(), before = structuredClone(after); after.revision++;
  before.continuity!.requirements![0]!.shot_ids = ["shot_typo", "shot_2"];
  before.continuity!.requirements![0]!.visual_inputs = [{ pin_id: "pending_typo", role: "reference_image" }];
  before.continuity!.visual_pins = []; before.shots.forEach(shot => { delete shot.continuity; });
  expect(videoCreationDocumentSchema.safeParse(before).success).toBe(true);
  expect(() => assertCreationProposal(before, after)).not.toThrow();
  expect(creationContinuityReadiness(after)).toEqual([]);
});

it("allows a pending requirement to acquire its first exact reference", () => {
  const after = ready(), before = structuredClone(after); before.continuity!.requirements![0]!.visual_inputs = [];
  before.continuity!.visual_pins = []; before.shots.forEach(shot => { delete shot.continuity; }); after.revision++;
  expect(videoCreationDocumentSchema.safeParse(before).success).toBe(true);
  expect(() => assertCreationProposal(before, after)).not.toThrow();
});

it("preserves scoped shot IDs when admitting all workflow authoring", () => {
  expect(() => assertContinuityAuthoring(ready(), authoring())).not.toThrow();
  const changed = authoring(); changed.shots![1]!.id = "replacement";
  expect(() => assertContinuityAuthoring(ready(), changed)).toThrow("creation_continuity_authoring:shot_missing");
  expect(() => assertContinuityAuthoring(ready(), undefined)).toThrow("creation_continuity_authoring:shot_missing");
});

it.each(["source_work", "source", "source_artifact", "animation"] as const)("refuses replacing conditioned generation with %s", strategy => {
  const document = ready(), proposed = authoring(), shot = proposed.shots![0]!;
  if (strategy === "source_work") shot.source_work = { id: "image_a", revision: 0 };
  if (strategy === "source") shot.source = resourceRefSchema.parse({ schema_version: 1, id: `res_${"a".repeat(26)}`, task_id: "task_fixture", digest: "a".repeat(64) });
  if (strategy === "source_artifact") shot.source_artifact = artifactRefSchema.parse({ schema_version: 1, id: `art_${"v".repeat(26)}`, task_id: "task_fixture", kind: "video", digest: "a".repeat(64) });
  if (strategy === "animation") shot.animation = { mode: "none" };
  expect(() => assertContinuityAuthoring(document, proposed)).toThrow("creation_continuity_authoring:source_strategy_conflict");
});

it("keeps unrelated authoring editable and refuses replacing a required exact style selection", () => {
  const independent = creationFixture(); independent.continuity = { schema_version: 1, visual_pins: [], voice_pins: [], requirements: [] };
  expect(() => assertContinuityAuthoring(independent, undefined)).not.toThrow();
  const document = ready();
  document.continuity!.requirements = [{ id: "look", kind: "style", shot_ids: ["shot_1", "shot_2"], invariants: "Same watercolor art style.", visual_inputs: [] }];
  const style = { id: "art_style", kind: "style" as const, scope: { kind: "global" as const }, revision: 0, digest: "a".repeat(64) };
  document.style_selection = { schema_version: 1, components: { art: style } };
  expect(() => assertContinuityAuthoring(document, authoring())).not.toThrow();
  const proposed = authoring(); proposed.style_selection = { schema_version: 1, components: { art: { ...style, revision: 1 } } };
  expect(() => assertContinuityAuthoring(document, proposed)).toThrow("creation_continuity_authoring:style_selection_changed");
});

it("preserves a required exact art selection across generic Agent revisions", () => {
  const before = ready(); before.continuity!.requirements![0]!.kind = "style";
  const style = { id: "art_style", kind: "style" as const, scope: { kind: "global" as const }, revision: 0, digest: "a".repeat(64) };
  before.style_selection = { schema_version: 1, components: { art: style } };
  const after = structuredClone(before); after.revision++; after.style_selection!.components!.art = { ...style, revision: 1 };
  expect(() => assertCreationProposal(before, after)).toThrow();
  const titles = { ...before, revision: before.revision + 1, style_selection: { ...before.style_selection, title_font: "zhuque-fangsong" as const } };
  expect(() => assertCreationProposal(before, titles)).not.toThrow();
  const captions = { ...before, revision: before.revision + 1, style_selection: { ...before.style_selection, subtitle_typography: { size_px: 36, color: "#EEEEEE" } } };
  expect(() => assertCreationProposal(before, captions)).not.toThrow();
  expect(() => assertContinuityAuthoring(before, { ...authoring(), style_selection: captions.style_selection })).not.toThrow();
  expect(() => assertContinuityAuthoring(before, { ...authoring(), style_selection: { schema_version: 1, subtitle_typography: { size_px: 36 } } })).not.toThrow();
});

it.each(["system", "packaged"] as const)("requires plans to reuse the exact accepted %s font in the same role", kind => {
  const document = ready();
  const pin = kind === "system" ? { kind, name: "Songti SC", resource: resourceRefSchema.parse({ schema_version: 1, id: `res_${"a".repeat(26)}`, task_id: "task_1", digest: "a".repeat(64) }) }
    : { kind, name: "Zhuque Fangsong", id: "zhuque-fangsong" as const, digest: "a".repeat(64) };
  const proposed = { ...authoring(), style_selection: { schema_version: 1 as const, title_font_pin: pin } };
  expect(() => assertContinuityAuthoring(document, proposed)).toThrow("creation_authoring_font_pin_unaccepted");
  document.style_selection = { schema_version: 1, subtitle_font_pin: pin };
  expect(() => assertContinuityAuthoring(document, proposed)).toThrow("creation_authoring_font_pin_unaccepted");
  document.style_selection.title_font_pin = pin;
  expect(() => assertContinuityAuthoring(document, proposed)).not.toThrow();
});

it("allows authoring to name the same simple preset while retaining its required style", () => {
  const document = ready(); document.continuity!.requirements![0]!.kind = "style";
  const preset = { id: "preset_style", kind: "style" as const, scope: { kind: "global" as const }, revision: 0, digest: "a".repeat(64) };
  document.style_selection = { schema_version: 1, preset };
  expect(() => assertContinuityAuthoring(document, { ...authoring(), style: preset })).not.toThrow();
});

it("keeps single-shot creation available without a cross-shot declaration", () => {
  const document = creationFixture(); document.shots = document.shots.slice(0, 1);
  expect(creationContinuityReadiness(document)).toEqual([]);
});
it("recognizes global preparation style consumed by generated subject views without broadcasting identity",async()=>{
 const {productionAuthoringFixture}=await import("./production-authoring-fixture.js"),{shortDramaPipelineInputSchema,assertContinuityNativeProduction}=await import("../src/index.js"),input=shortDramaPipelineInputSchema.parse(productionAuthoringFixture()),document=creationFixture(),style="The same flat 2D cartoon treatment for all generated subjects.";
 document.shots.forEach((shot,i)=>{shot.id=input.shots[i]!.shot_id;});input.work.id=document.id;input.work.revision=document.revision;
 const scene=input.asset_preparation.plan.assets.find(row=>row.definition.category==="scene")!;
 document.continuity={schema_version:1,requirements:[{id:"global-look",kind:"style",shot_ids:input.shots.map(shot=>shot.shot_id),invariants:style,visual_inputs:[],preparation:{pipeline:"short-drama",subject_ids:[scene.definition.asset_id]}}],visual_pins:[],voice_pins:[]};
 input.asset_preparation.style={schema_version:1,locked_invariants:[{id:"shared-look",kind:"other",value:style,locked:true}]};
 expect(()=>assertContinuityNativeProduction(document,input)).not.toThrow();
 const usedNode=scene.nodes.find(node=>node.angle===input.layouts[0]!.scene.angle)!;usedNode.kind="adopt";expect(()=>assertContinuityNativeProduction(document,input)).toThrow("creation_continuity_native:invariants_missing");usedNode.kind="generate";
 document.continuity.requirements![0]!.kind="character";document.continuity.requirements![0]!.preparation!.subject_ids=[input.characters[0]!.role_id];expect(()=>assertContinuityNativeProduction(document,input)).toThrow("creation_continuity_native:invariants_missing");
 document.continuity.requirements![0]!.kind="style";document.continuity.requirements![0]!.preparation!.subject_ids=[scene.definition.asset_id];input.style=input.asset_preparation.style;delete input.asset_preparation.style;expect(()=>assertContinuityNativeProduction(document,input)).toThrow("creation_continuity_native:invariants_missing");
});

it("retains an exact adopted native take without requiring a second conditioned generation", () => {
  const document = ready();
  const shot = document.shots[0]!;
  const clip = document.timeline.clips.find(row => row.shot_id === shot.id)!;
  const adopted = { id: "adopted_native_take", revision: 0 };
  const content = artifactRefSchema.parse({ schema_version: 1, id: `art_${"v".repeat(26)}`, task_id: "task_fixture", kind: "video", digest: "a".repeat(64) });
  document.artifacts.push({ ...adopted, kind: "video", content, digest:content.digest, dependencies: [] });
  shot.selected_visual = adopted;
  shot.candidates = [...shot.candidates, adopted];
  shot.visual_motion = { kind: "native_video" };
  clip.artifact = adopted;
  const proposed = authoring();
  proposed.shots![0]!.source_work = adopted;
  expect(() => assertContinuityAuthoring(document, proposed)).not.toThrow();
  const artifact = document.artifacts.at(-1)!;
  if (artifact.kind !== "video") throw Error("fixture");
  artifact.placeholder = { schema_version: 1, kind: "storyboard", phase_id: "previous_phase" };
  expect(() => assertContinuityAuthoring(document, proposed)).toThrow("creation_continuity_authoring:source_strategy_conflict");
});
