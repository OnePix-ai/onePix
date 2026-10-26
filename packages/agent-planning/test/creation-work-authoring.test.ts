import { expect, test } from "vitest";
import { constraintsSchema, preflightSafeJsonValue } from "@onepix/agent-contracts";
import { videoCreationDocumentSchema } from "@onepix/domain";
import { creationFixture } from "../../application/test/creation-fixture.js";
import { creationPlanningWorkSnapshot } from "../src/index.js";
import { assertCreationPlanningWorkAuthoring } from "../src/creation-work-authoring.js";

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
