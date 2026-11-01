import { expect, it } from "vitest";
import { videoCreationDocumentSchema } from "@onepix/domain";
import { creationFixture } from "./creation-fixture.js";

const requirement = () => ({ id: "cast", kind: "character", shot_ids: ["shot_1", "shot_2"], invariants: "Keep the same faces and winter clothing.", visual_inputs: [{ pin_id: "cast_reference", role: "reference_image" }] });
function draft() {
  return { ...creationFixture(), continuity: { schema_version: 1, visual_pins: [], voice_pins: [], requirements: [requirement()] } };
}

it("retains scoped continuity intent before its real reference pins are prepared", () => {
  const parsed = videoCreationDocumentSchema.safeParse(draft());
  expect(parsed.success).toBe(true);
  if (!parsed.success) throw parsed.error;
  expect(parsed.data.continuity).toMatchObject({ requirements: [requirement()] });
});

it.each([
  { name: "requirements", change: (value: ReturnType<typeof draft>) => value.continuity.requirements.push(requirement()), constraint: "continuity_requirement_id_duplicate", path: ["continuity", "requirements", 1, "id"] },
  { name: "scoped shots", change: (value: ReturnType<typeof draft>) => value.continuity.requirements[0]!.shot_ids.push("shot_1"), constraint: "continuity_requirement_shot_duplicate", path: ["continuity", "requirements", 0, "shot_ids", 2] },
  { name: "required inputs", change: (value: ReturnType<typeof draft>) => value.continuity.requirements[0]!.visual_inputs.push({ pin_id: "cast_reference", role: "reference_image" }), constraint: "continuity_requirement_input_duplicate", path: ["continuity", "requirements", 0, "visual_inputs", 1] },
])("rejects duplicate $name with a bounded diagnostic", ({ change, constraint, path }) => {
  const value = draft(); change(value);
  const result = videoCreationDocumentSchema.safeParse(value);
  expect(result.success).toBe(false);
  if (result.success) throw Error("expected rejection");
  expect(result.error.issues).toContainEqual(expect.objectContaining({ path, params: { constraint } }));
});

it("allows an explicit independent-shot declaration and rejects empty shared invariants", () => {
  const value = draft(); value.continuity.requirements = [];
  expect(videoCreationDocumentSchema.safeParse(value).success).toBe(true);
  value.continuity.requirements = [{ ...requirement(), invariants: "  " }];
  expect(videoCreationDocumentSchema.safeParse(value).success).toBe(false);
});

it("declares exact native subject preparation without inventing future image references", () => {
  const value = draft();
  value.continuity.requirements = [{ ...requirement(), visual_inputs: [], preparation: { pipeline: "short-drama", subject_ids: ["lead", "companion"] } } as ReturnType<typeof requirement>];
  const result = videoCreationDocumentSchema.safeParse(value);
  expect(result.success).toBe(true);
  if (!result.success) throw result.error;
  expect(result.data.continuity!.requirements![0]).toHaveProperty("preparation", { pipeline: "short-drama", subject_ids: ["lead", "companion"] });
});

it.each(["duplicate_subject", "existing_inputs", "unsupported_pipeline"] as const)("refuses ambiguous native continuity preparation: %s", mode => {
  const value = draft(), native = { ...requirement(), visual_inputs: mode === "existing_inputs" ? requirement().visual_inputs : [], preparation: { pipeline: mode === "unsupported_pipeline" ? "standard" : "short-drama", subject_ids: mode === "duplicate_subject" ? ["lead", "lead"] : ["lead"] } };
  value.continuity.requirements = [native];
  expect(videoCreationDocumentSchema.safeParse(value).success).toBe(false);
});
