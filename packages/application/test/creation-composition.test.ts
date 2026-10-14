import { expect, it } from "vitest";
import { compositionRequestSchema, selectedCompositionArtifacts } from "../src/creation/composition-contracts.js";
import { creationFixture } from "./creation-fixture.js";

it("selects only exact timeline and audio sources, leaving unused candidates intact", () => {
  const document = creationFixture();
  document.timeline.clips = [document.timeline.clips[0]!];
  expect(selectedCompositionArtifacts(document).map(source => source.id)).toEqual(["image_a"]);
  expect(document.artifacts).toHaveLength(3);
  document.audio_tracks = [{ id: "voice", role: "source", locked: false, clips: [{ id: "audio_1", artifact: { id: "local_video", revision: 0 }, start_frame: 0, duration_frames: 20, source_in_frame: 0, gain: 1 }] }];
  expect(selectedCompositionArtifacts(document).map(source => source.id)).toEqual(["image_a", "local_video"]);
  document.timeline.clips[0]!.artifact.revision = 5;
  expect(() => selectedCompositionArtifacts(document)).toThrow("composition_selected_source_missing");
});
it("requires an explicit authored output variant and bounded scoped source selection", () => {
  const request = { schema_version: 1, id: "compose_1", parent_operation_id: "generate_1", expected_parent_digest: "a".repeat(64), task_session_id: `task_session_${"a".repeat(26)}`, work: { kind: "existing", revision: 0 }, variant: { id: "preview_1", revision: 0, purpose: "preview", kind: "authored", policy_version: "composition-v1", title_policy: "first_visual_shot" }, styles: [], origins: [] };
  expect(compositionRequestSchema.parse(request)).toEqual(request);
  expect(() => compositionRequestSchema.parse({ ...request, variant: { ...request.variant, kind: "proxy", width: 320 } })).toThrow();
  expect(() => compositionRequestSchema.parse({ ...request, styles: [{ ref: { kind: "style", id: "style.test", revision: 0, digest: "a".repeat(64) } }] })).toThrow();
});
