import { expect, it } from "vitest";
import { compositionDocumentForVariant, compositionRequestSchema, compositionVariantSchema, selectedCompositionArtifacts } from "../src/creation/composition-contracts.js";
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

const prefixVariant = {id:"ready_prefix",revision:0,kind:"authored",purpose:"preview",policy_version:"composition-v1",title_policy:"first_visual_shot",preview_prefix_frames:200} as const;

it("projects only the contiguous adopted shot and preserves its clock, captions and original audio", () => {
  const document = creationFixture();
  document.shots[0]!.caption = "何为其然也？";
  document.timeline.clips[0]!.source_in_frame = 40;
  document.timeline.transitions = [{id:"boundary",kind:"crossfade",left_clip_id:"clip_1",right_clip_id:"clip_2",duration_frames:12}];
  document.audio_tracks = [{id:"river",role:"source",locked:true,clips:[{id:"bed",artifact:{id:"local_video",revision:0},start_frame:0,duration_frames:600,source_in_frame:12,gain:0.5}]}];
  const before=structuredClone(document);
  const preview = compositionDocumentForVariant(document,prefixVariant);
  expect(preview).toMatchObject({id:document.id,revision:document.revision,brief:{output:{duration_frames:200,duration_tolerance_frames:0}},shots:[{id:"shot_1",caption:"何为其然也？"}],timeline:{clips:[{id:"clip_1",source_in_frame:40}],transitions:[]},audio_tracks:[{locked:true,clips:[{duration_frames:200,source_in_frame:12,gain:0.5}]}]});
  expect(selectedCompositionArtifacts(preview).map(artifact=>artifact.id)).toEqual(["image_a","local_video"]);
  expect(document).toEqual(before);
});

it("cannot label an incomplete, placeholder, or unsafe audio projection as a final video", () => {
  const document = creationFixture();
  expect(compositionVariantSchema.safeParse({...prefixVariant,purpose:"export"}).success).toBe(false);
  expect(()=>compositionDocumentForVariant(document,{...prefixVariant,preview_prefix_frames:100})).toThrow("composition_ready_prefix_boundary_mismatch");
  const proxy=document.artifacts[1];
  if(proxy?.kind!=="image")throw Error("missing proxy fixture");
  proxy.placeholder={schema_version:1,kind:"storyboard",phase_id:"preview"};
  expect(()=>compositionDocumentForVariant(document,{...prefixVariant,preview_prefix_frames:400})).toThrow("composition_ready_prefix_placeholder");
  document.audio_tracks=[{id:"source",role:"source",locked:true,clips:[{id:"clip",artifact:{id:"local_video",revision:0},start_frame:0,duration_frames:600,source_in_frame:0,gain:1,fade_out_frames:450}]}];
  expect(()=>compositionDocumentForVariant(document,prefixVariant)).toThrow("composition_ready_prefix_audio_boundary");
});
