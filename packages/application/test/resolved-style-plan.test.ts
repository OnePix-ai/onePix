import { expect, it } from "vitest";
import { type StyleSourceRevision } from "@onepix/domain";
import { stylePlanInputFixture as fixture, stylePlanDigest as digest } from "./style-plan-fixture.js";
import { buildResolvedStylePlan, compileStylePrompt } from "../src/creation/resolved-style-plan.js";


it("pins exact sources and compiles art into the actual media prompt without claiming visual quality", () => {
  const input = fixture(), plan = buildResolvedStylePlan(input, digest);
  const prompt = compileStylePrompt("Two people in a cafe.", plan, "shot-1");
  expect(prompt).toContain("watercolor");
  expect(prompt).toContain("soft side light");
  expect(compileStylePrompt(prompt, plan, "shot-1")).toBe(prompt);
  expect(plan.shots[0]?.effects[0]).toMatchObject({ execution: "pending", mechanism: "prompt-guidance", visual_assessment: "not-assessed" });
  expect(plan.digest).toHaveLength(64);
  input.sources[2]!.body.description = "changed later";
  expect(compileStylePrompt("Two people in a cafe.", plan, "shot-1")).toBe(prompt);
});
it("rejects required unsupported effects before any generation service is entered", () => {
  expect(() => buildResolvedStylePlan(fixture(true), digest)).toThrow(/required.*native-parameter/u);
});
it("does not redraw existing media or replace locked shot treatment", () => {
  const input = fixture(); input.shots[0]!.existing = true; input.shots[0]!.locked = true;
  const plan = buildResolvedStylePlan(input, digest);
  expect(compileStylePrompt("Original", plan, "shot-1")).toBe("Original");
  expect(plan.shots[0]?.effects.every(effect => effect.execution === "not-applicable")).toBe(true);
});
it("projects an accepted image camera move into the actual bounded motion contract", () => {
  const input = fixture(), camera = input.sources[2]!;
  camera.body = { schema_version: 2, style_type: "camera", description: "", spec: { schema_version: 1, framing: "close-up", angle: "eye-level", focal_intent: "", motion: "push-in", strength: 0.5, pacing: "unspecified", transition: "unspecified", applies_to: ["image"], policy: { importance: "preferred", mechanisms: ["prompt-guidance", "local-motion"] } } };
  const rehash = (source: StyleSourceRevision) => { const { digest: _, ...ref } = source.metadata.ref; source.metadata.ref.digest = digest({ metadata: { ...source.metadata, ref }, body: source.body }); };
  rehash(camera);
  const preset = input.sources[0]!;
  if (preset.body.schema_version !== 2 || preset.body.style_type !== "preset") throw Error("Missing preset");
  preset.body.spec.art = null; preset.body.spec.camera = { ...camera.metadata.ref, kind: "style" }; rehash(preset);
  input.root = preset.metadata.ref; input.selection.preset = { ...preset.metadata.ref, kind: "style" };
  const shot = buildResolvedStylePlan(input, digest).shots[0]!;
  expect(shot.visual_motion).toEqual({ kind: "image_pan_zoom", interpolation: "linear", from: { zoom: 1, center_x: 0.5, center_y: 0.5 }, to: { zoom: 1.075, center_x: 0.5, center_y: 0.5 } });
});
