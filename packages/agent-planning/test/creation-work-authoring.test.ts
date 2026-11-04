import { expect, test } from "vitest";
import { constraintsSchema, preflightSafeJsonValue } from "@onepix/agent-contracts";
import { videoCreationDocumentSchema } from "@onepix/domain";
import { creationFixture } from "../../application/test/creation-fixture.js";
import { creationPlanningWorkSnapshot } from "../src/index.js";
import { assertCreationPlanningWorkAuthoring, assertCreationPlanningWorkPipeline } from "../src/creation-work-authoring.js";

test("keeps the maximum current shot set within the existing constraint node and byte budget", () => {
  const document = creationFixture();
  document.shots = Array.from({ length: 64 }, (_, index) => ({ ...document.shots[0]!, id: `shot_${index}_${"x".repeat(110)}`,
    intent: "Source prose stays with the work owner.", locked: { visual: false, duration: true, caption: false } }));
  document.timeline.clips = [];
  document.resource_bindings = [];
  const snapshot = creationPlanningWorkSnapshot(videoCreationDocumentSchema.parse(document));
  expect(snapshot?.shots).toHaveLength(64);
  expect(snapshot).not.toHaveProperty("artifacts");
  expect(snapshot?.shots[0]).not.toHaveProperty("intent");
  expect(constraintsSchema.safeParse({ language: "zh-CN", creation_work: snapshot }).success).toBe(true);
  expect(preflightSafeJsonValue(snapshot, { maxNodes: 1024, maxSerializedBytes: 32 * 1024, maxStringBytes: 1024, maxArrayItems: 64, maxObjectKeys: 32, maxDepth: 8 }).ok).toBe(true);
  expect(() => creationPlanningWorkSnapshot({ ...document, shots: [...document.shots, { ...document.shots[0]!, id: "shot_extra" }] })).toThrow();
});

test("retains normal editing freedom for unlocked shots and accepts the same rational locked clock", () => {
  const snapshot = creationPlanningWorkSnapshot(creationFixture())!;
  const first = snapshot.shots[0]!;
  const authoring = { schema_version: 1 as const, narration: false, visual_kind: "image" as const,
    output: { ...snapshot.output, fps: { numerator: 60, denominator: 2 } },
    shots: [{ id: first.id, visual_kind: "image" as const, duration_frames: first.duration_frames }] };
  expect(() => assertCreationPlanningWorkAuthoring(snapshot, undefined)).not.toThrow();
  first.locked.duration = true;
  expect(() => assertCreationPlanningWorkAuthoring(snapshot, authoring)).not.toThrow();
  expect(() => assertCreationPlanningWorkAuthoring(snapshot, { ...authoring, shots: [{ ...authoring.shots[0]!, id: "replacement" }] })).toThrow("stable shot identities");
});

test.each(["visual", "voice"] as const)("preserves a shot used by locked %s continuity independently of shot locks", kind => {
  const document = creationFixture(), shot = document.shots[0]!;
  document.continuity = { schema_version: 1, visual_pins: [], voice_pins: [] };
  if (kind === "visual") {
    document.continuity.visual_pins = [{ id: "character", kind: "character", artifact: { id: "image_a", revision: 0 }, locked: true }];
    shot.continuity = { visuals: [{ pin_id: "character", role: "reference_image" }] };
  } else {
    document.continuity.voice_pins = [{ id: "speaker", selection: { profile_id: "saved-profile", provider_id: "saved-provider", model_id: "saved-model" }, voice_id: "saved-voice", speed: 1, locked: true }];
    shot.continuity = { visuals: [], voice_pin_id: "speaker" };
  }
  const snapshot = creationPlanningWorkSnapshot(videoCreationDocumentSchema.parse(document))!;
  expect(snapshot.shots[0]).toMatchObject({ locked: { visual: false, duration: false, caption: false }, continuity_locked: true });
  const authoring = { schema_version: 1 as const, narration: false, visual_kind: "video" as const, shots: [{ id: shot.id, visual_kind: "video" as const }] };
  expect(() => assertCreationPlanningWorkAuthoring(snapshot, authoring)).not.toThrow();
  expect(() => assertCreationPlanningWorkAuthoring(snapshot, { ...authoring, shots: [{ id: "replacement", visual_kind: "video" }] })).toThrow("locked continuity shot identities");
  expect(() => assertCreationPlanningWorkAuthoring(snapshot, undefined)).toThrow("locked continuity shot identities");
  document.continuity.visual_pins.forEach(pin => { pin.locked = false; });
  document.continuity.voice_pins.forEach(pin => { pin.locked = false; });
  expect(() => assertCreationPlanningWorkAuthoring(creationPlanningWorkSnapshot(document), undefined)).not.toThrow();
  delete shot.continuity;
  document.continuity.visual_pins.forEach(pin => { pin.locked = true; });
  document.continuity.voice_pins.forEach(pin => { pin.locked = true; });
  expect(() => assertCreationPlanningWorkAuthoring(creationPlanningWorkSnapshot(document), undefined)).not.toThrow();
});

test("retains required shared style shot identities even when guidance needs no image input", () => {
  const document = creationFixture();
  document.continuity = { schema_version: 1, visual_pins: [], voice_pins: [], requirements: [{ id: "look", kind: "style", shot_ids: ["shot_1", "shot_2"], invariants: "Consistent watercolor texture and winter lighting.", visual_inputs: [] }] };
  const snapshot = creationPlanningWorkSnapshot(document)!;
  expect(snapshot.shots[0]!.continuity_locked).toBe(true);
  expect(snapshot.shots[1]!.continuity_locked).toBe(true);
  expect(snapshot.shots[2]!.continuity_locked).toBe(false);
  expect(() => assertCreationPlanningWorkAuthoring(snapshot, undefined)).toThrow("locked continuity shot identities");
});

test("refuses replacing required reference conditioning with final-source reuse during planning", () => {
  const document = creationFixture();
  document.continuity = { schema_version: 1, visual_pins: [{ id: "hero", kind: "character", artifact: { id: "image_a", revision: 0 }, locked: true }], voice_pins: [] };
  document.shots[0]!.continuity = { visuals: [{ pin_id: "hero", role: "reference_image" }] };
  const snapshot = creationPlanningWorkSnapshot(document)!;
  const authoring = { schema_version: 1 as const, narration: false, visual_kind: "video" as const, shots: [{ id: "shot_1", visual_kind: "video" as const, source_work: { id: "image_a", revision: 0 } }] };
  expect(() => assertCreationPlanningWorkAuthoring(snapshot, authoring)).toThrow("conditioned generation");
});

test("routes new shared subject preparation only through native short-drama with exact work shots", () => {
  const document = creationFixture();
  document.continuity = { schema_version: 1, visual_pins: [], voice_pins: [], requirements: [{ id: "new_cast", kind: "character", shot_ids: ["shot_1", "shot_2"], invariants: "Keep the newly prepared cast and winter clothing.", visual_inputs: [], preparation: { pipeline: "short-drama", subject_ids: ["lead", "companion"] } }] };
  const snapshot = creationPlanningWorkSnapshot(document)!;
  expect(snapshot).toHaveProperty("required_pipeline", "short-drama");
  expect(() => assertCreationPlanningWorkPipeline(snapshot, "standard")).toThrow("must use short-drama");
  expect(() => assertCreationPlanningWorkPipeline(snapshot, "asset-based")).toThrow("must use short-drama");
  expect(() => assertCreationPlanningWorkPipeline(snapshot, "short-drama", document.shots.map(shot => ({ shot_id: shot.id })))).not.toThrow();
  expect(() => assertCreationPlanningWorkPipeline(snapshot, "short-drama", [{ shot_id: "replacement" }])).toThrow("original continuity shot identities");
});

test('retains a host-computed work digest and rejects native recipes using another reference',()=>{
 const document=creationFixture(),digest='b'.repeat(64),snapshot=creationPlanningWorkSnapshot(document,digest)!,reference={id:document.id,revision:document.revision,digest};
 expect(snapshot).toHaveProperty('digest',digest);
 expect(()=>assertCreationPlanningWorkPipeline(snapshot,'short-drama',document.shots.map(shot=>({shot_id:shot.id})),reference)).not.toThrow();
 for(const changed of [{...reference,digest:'a'.repeat(64)},{...reference,revision:reference.revision+1},{...reference,id:'other-work'}])expect(()=>assertCreationPlanningWorkPipeline(snapshot,'short-drama',document.shots.map(shot=>({shot_id:shot.id})),changed)).toThrow('original work reference');
});

test.each(['short-drama','asset-preparation','series-production'])('binds %s planning to a work reference without requiring a video shot snapshot',async kind=>{
 const {assertCreationPlanningWorkReference}=await import('../src/creation-work-authoring.js'),reference={id:'work_original',revision:2,digest:'b'.repeat(64)};
 expect(()=>assertCreationPlanningWorkReference(reference,kind,reference)).not.toThrow();
 expect(()=>assertCreationPlanningWorkReference(reference,kind,{...reference,digest:'a'.repeat(64)})).toThrow('original work reference');
});
