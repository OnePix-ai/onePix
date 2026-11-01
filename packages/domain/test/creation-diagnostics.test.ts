import { describe, expect, it } from "vitest";
import { creationDocumentSchema, videoCreationDocumentSchema, type CreationAudioTrack, type VideoCreationDocumentV2 } from "@onepix/domain";
import { creationFixture } from "./creation-fixture.js";

const audio = (id: string): CreationAudioTrack => ({ id, role: "source", locked: false, clips: [{ id: `${id}_clip`, artifact: { id: "local_video", revision: 0 }, start_frame: 0, duration_frames: 200, source_in_frame: 0, gain: 1 }] });
const soundWork = () => ({ ...creationFixture(), audio_tracks: [audio("speech"), audio("music")] });
const continuity = (work: VideoCreationDocumentV2) => {
  work.continuity = { schema_version: 1, visual_pins: [{ id: "visual", kind: "reference", artifact: { id: "image_a", revision: 0 }, locked: false }], voice_pins: [] };
  work.shots[0]!.continuity = { visuals: [{ pin_id: "visual", role: "first_frame" }] };
};
type Case = { name: string; change: (work: VideoCreationDocumentV2) => void; constraint: string; path: (string | number)[] };

describe("creation constraint diagnostic metadata", () => {
  it.each<Case>([
    { name: "duplicate shots", change: w => { w.shots.push(structuredClone(w.shots[0]!)); }, constraint: "shot_id_duplicate", path: ["shots", 3, "id"] },
    { name: "duplicate artifact revisions", change: w => { w.artifacts.push(structuredClone(w.artifacts[0]!)); }, constraint: "artifact_revision_duplicate", path: ["artifacts", 3, "revision"] },
    { name: "duplicate visual clips", change: w => { w.timeline.clips[1]!.id = "clip_1"; }, constraint: "visual_clip_id_duplicate", path: ["timeline", "clips", 1, "id"] },
    { name: "duplicate audio tracks", change: w => { w.audio_tracks[1]!.id = "speech"; }, constraint: "audio_track_id_duplicate", path: ["audio_tracks", 1, "id"] },
    { name: "globally duplicate audio clips", change: w => { w.audio_tracks[1]!.clips[0]!.id = "speech_clip"; }, constraint: "audio_clip_id_duplicate", path: ["audio_tracks", 1, "clips", 0, "id"] },
    { name: "missing candidate revision", change: w => { w.shots[0]!.candidates[0]!.revision = 99; }, constraint: "artifact_reference_unresolved", path: ["shots", 0, "candidates", 0] },
    { name: "wrong audio media kind", change: w => { w.audio_tracks[0]!.clips[0]!.artifact.id = "image_a"; }, constraint: "artifact_reference_media_kind_mismatch", path: ["audio_tracks", 0, "clips", 0, "artifact"] },
    { name: "missing artifact dependency", change: w => { w.artifacts[0]!.dependencies = [{ id: "missing", revision: 0 }]; }, constraint: "artifact_reference_unresolved", path: ["artifacts", 0, "dependencies", 0] },
    { name: "mismatched artifact content", change: w => { w.artifacts[0]!.digest = "b".repeat(64); }, constraint: "artifact_content_mismatch", path: ["artifacts", 0, "content"] },
    { name: "cyclic artifact dependencies", change: w => { w.artifacts[0]!.dependencies = [{ id: "image_a", revision: 0 }]; }, constraint: "artifact_dependency_cycle", path: ["artifacts", 0, "dependencies", 0] },
    { name: "duplicate continuity pins", change: w => { continuity(w); w.continuity!.visual_pins.push(structuredClone(w.continuity!.visual_pins[0]!)); }, constraint: "continuity_visual_pin_id_duplicate", path: ["continuity", "visual_pins", 1, "id"] },
    { name: "missing continuity artifact", change: w => { continuity(w); w.continuity!.visual_pins[0]!.artifact.revision = 99; }, constraint: "artifact_reference_unresolved", path: ["continuity", "visual_pins", 0, "artifact"] },
    { name: "missing continuity pin", change: w => { continuity(w); w.shots[0]!.continuity!.visuals[0]!.pin_id = "missing"; }, constraint: "continuity_visual_pin_unresolved", path: ["shots", 0, "continuity", "visuals", 0, "pin_id"] },
    { name: "missing voice pin", change: w => { continuity(w); w.shots[0]!.continuity!.voice_pin_id = "missing"; }, constraint: "continuity_voice_pin_unresolved", path: ["shots", 0, "continuity", "voice_pin_id"] },
    { name: "duplicate continuity inputs", change: w => { continuity(w); w.shots[0]!.continuity!.visuals.push({ pin_id: "visual", role: "first_frame" }); }, constraint: "shot_continuity_input_duplicate", path: ["shots", 0, "continuity", "visuals", 1] },
    { name: "duplicate singular continuity role", change: w => { continuity(w); w.shots[0]!.continuity!.visuals.push({ pin_id: "missing", role: "first_frame" }); }, constraint: "shot_continuity_role_duplicate", path: ["shots", 0, "continuity", "visuals", 1, "role"] },
    { name: "duplicate candidates", change: w => { w.shots[0]!.candidates.push({ id: "image_a", revision: 0 }); }, constraint: "candidate_duplicate", path: ["shots", 0, "candidates", 2] },
    { name: "selected visual outside candidates", change: w => { w.shots[0]!.candidates = []; }, constraint: "selected_visual_requires_candidate", path: ["shots", 0, "selected_visual"] },
    { name: "output clip overrun", change: w => { w.timeline.clips[2]!.duration_frames = 201; }, constraint: "clip_output_range_invalid", path: ["timeline", "clips", 2, "duration_frames"] },
    { name: "unsafe source range", change: w => { w.timeline.clips[0]!.source_in_frame = Number.MAX_SAFE_INTEGER; }, constraint: "clip_source_range_unsafe", path: ["timeline", "clips", 0, "source_in_frame"] },
    { name: "missing visual clip shot", change: w => { w.timeline.clips[0]!.shot_id = "missing"; }, constraint: "visual_clip_shot_unresolved", path: ["timeline", "clips", 0, "shot_id"] },
    { name: "incorrect selected visual", change: w => { w.timeline.clips[0]!.artifact.id = "image_b"; }, constraint: "visual_clip_requires_selected_visual", path: ["timeline", "clips", 0, "artifact"] },
    { name: "overlapping visual clips", change: w => { w.timeline.clips[1]!.start_frame = 199; }, constraint: "visual_clip_order_invalid", path: ["timeline", "clips", 1, "start_frame"] },
    { name: "shot duration disagreement", change: w => { w.timeline.clips[0]!.duration_frames = 199; }, constraint: "shot_clip_duration_mismatch", path: ["shots", 0, "duration_frames"] },
    { name: "nonadjacent transition", change: w => { w.timeline.transitions = [{ id: "t", kind: "cut", left_clip_id: "clip_1", right_clip_id: "clip_3", duration_frames: 0 }]; }, constraint: "transition_requires_adjacent_clips", path: ["timeline", "transitions", 0] },
    { name: "transition outside cores", change: w => { w.timeline.transitions = [{ id: "t", kind: "crossfade", left_clip_id: "clip_1", right_clip_id: "clip_2", duration_frames: 401 }]; }, constraint: "transition_window_out_of_bounds", path: ["timeline", "transitions", 0, "duration_frames"] },
    { name: "exclusive dialogue binding", change: w => { w.audio_tracks[0]!.clips[0]!.dialogue_binding = { schema_version: 1, utterance_id: "u", role_id: "r", binding_digest: "a".repeat(64) }; }, constraint: "dialogue_binding_requires_dialogue_track", path: ["audio_tracks", 0, "clips", 0, "dialogue_binding"] },
    { name: "narration binding target", change: w => { w.audio_tracks[0]!.role = "narration"; w.audio_tracks[0]!.clips[0]!.narration_binding = { schema_version: 1, shot_id: "missing", parts: ["text"] }; }, constraint: "narration_binding_requires_narration_shot", path: ["audio_tracks", 0, "clips", 0, "narration_binding"] },
    { name: "overlapping audio fades", change: w => { Object.assign(w.audio_tracks[0]!.clips[0]!, { fade_in_frames: 101, fade_out_frames: 100 }); }, constraint: "audio_fades_overlap", path: ["audio_tracks", 0, "clips", 0, "fade_out_frames"] },
    { name: "unordered gain envelope", change: w => { w.audio_tracks[0]!.clips[0]!.gain_envelope = [{ frame: 1, gain: 1 }, { frame: 1, gain: 0 }]; }, constraint: "audio_envelope_range_or_order_invalid", path: ["audio_tracks", 0, "clips", 0, "gain_envelope", 1, "frame"] },
    { name: "unordered audio clips", change: w => { w.audio_tracks[0]!.clips[0]!.start_frame = 1; w.audio_tracks[0]!.clips.push({ ...w.audio_tracks[0]!.clips[0]!, id: "next", start_frame: 0 }); }, constraint: "audio_clip_order_invalid", path: ["audio_tracks", 0, "clips", 1, "start_frame"] },
    { name: "invalid ducking source", change: w => { w.audio_tracks[1]!.ducking = { source_track_ids: ["missing"], ranges: [{ start_frame: 0, duration_frames: 200 }], gain: 0.5, attack_frames: 0, release_frames: 0 }; }, constraint: "ducking_source_invalid", path: ["audio_tracks", 1, "ducking", "source_track_ids", 0] },
    { name: "invalid ducking range", change: w => { w.audio_tracks[1]!.ducking = { source_track_ids: ["speech"], ranges: [{ start_frame: 0, duration_frames: 200 }], gain: 0.5, attack_frames: 101, release_frames: 100 }; }, constraint: "ducking_range_invalid", path: ["audio_tracks", 1, "ducking", "ranges", 0] },
    { name: "ducking dependency cycle", change: w => { w.audio_tracks[0]!.ducking = { source_track_ids: ["speech"], ranges: [{ start_frame: 0, duration_frames: 200 }], gain: 0.5, attack_frames: 0, release_frames: 0 }; }, constraint: "ducking_dependency_cycle", path: ["audio_tracks", 0, "ducking", "source_track_ids", 0] },
    { name: "missing binding target", change: w => { w.resource_bindings[0]!.target_shot_id = "missing"; }, constraint: "resource_binding_target_unresolved", path: ["resource_bindings", 0, "target_shot_id"] },
    { name: "output fps ratio", change: w => { w.brief.output.fps = { numerator: 121, denominator: 1 }; }, constraint: "output_fps_out_of_range", path: ["brief", "output", "fps"] },
    { name: "unsafe output frame limit", change: w => { w.brief.output.duration_tolerance_frames = Number.MAX_SAFE_INTEGER; }, constraint: "output_frame_limit_unsafe", path: ["brief", "output", "duration_tolerance_frames"] },
    { name: "pan zoom crop outside image", change: w => { w.shots[0]!.visual_motion = { kind: "image_pan_zoom", interpolation: "linear", from: { center_x: 0, center_y: 0.5, zoom: 1 }, to: { center_x: 0.5, center_y: 0.5, zoom: 1 } }; }, constraint: "image_crop_out_of_bounds", path: ["shots", 0, "visual_motion", "from"] },
  ])("locates $name without changing rejection", ({ change, constraint, path }) => {
    const work = soundWork();
    change(work);
    const parsed = videoCreationDocumentSchema.safeParse(work);
    expect(parsed.success).toBe(false);
    if (parsed.success) throw Error("expected rejection");
    expect(parsed.error.issues).toContainEqual(expect.objectContaining({ code: "custom", path, params: { constraint } }));
  });

  it.each(["asset_preparation", "series"] as const)("locates common artifact constraints for %s", work_kind => {
    const video = creationFixture();
    const common = { schema_version: 2, work_kind, id: video.id, revision: 0, brief: { title: "", objective: "", language: "zh-CN" }, artifacts: video.artifacts, resource_bindings: video.resource_bindings, ...(work_kind === "series" ? { series: {} } : { packages: [] }) };
    common.artifacts[0]!.dependencies = [{ id: "missing", revision: 0 }];
    common.artifacts[1]!.dependencies = [{ id: "image_b", revision: 0 }];
    common.artifacts.push(structuredClone(common.artifacts[0]!));
    common.artifacts[2]!.digest = "b".repeat(64);
    const parsed = creationDocumentSchema.safeParse(common);
    expect(parsed.success).toBe(false);
    if (parsed.success) throw Error("expected rejection");
    expect(parsed.error.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: ["artifacts", 3, "revision"], params: { constraint: "artifact_revision_duplicate" } }),
      expect.objectContaining({ path: ["artifacts", 0, "dependencies", 0], params: { constraint: "artifact_reference_unresolved" } }),
      expect.objectContaining({ path: ["artifacts", 1, "dependencies", 0], params: { constraint: "artifact_dependency_cycle" } }),
      expect.objectContaining({ path: ["artifacts", 2, "content"], params: { constraint: "artifact_content_mismatch" } }),
      expect.objectContaining({ path: ["resource_bindings", 0, "target_shot_id"], params: { constraint: "nonvideo_resource_binding_target_forbidden" } }),
    ]));
  });
});
