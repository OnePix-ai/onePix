import { artifactRefSchema, type VideoCreationDocumentV2 } from "@onepix/domain";
export function creationFixture(): VideoCreationDocumentV2 {
  const refs = ["image_a", "image_b", "local_video"].map((id) => ({
    id,
    revision: 0
  }));
  return {
    schema_version: 2, work_kind: "video",
    id: "work_1",
    revision: 0,
    brief: {
      title: "Silent film",
      objective: "Show three scenes",
      language: "zh-CN",
      output: {
        schema_version: 1,
        width: 1080,
        height: 1920,
        fps: {
          numerator: 30,
          denominator: 1
        },
        duration_frames: 600,
        duration_tolerance_frames: 0,
      }
    },
    shots: refs.map((ref, i) => ({
      id: `shot_${i + 1}`,
      intent: "A scene",
      duration_frames: 200,
      candidates: i < 2 ? refs.slice(0, 2).map(r => ({
        ...r
      })) : [{
          ...ref
        }],
      selected_visual: {
        ...ref
      },
      locked: {
        visual: false,
        duration: false,
        caption: false
      }
    })),
    artifacts: refs.map((ref, i) => ({
      ...ref,
      kind: i < 2 ? "image" as const : "video" as const,
      digest: "a".repeat(64),
      dependencies: [],
      content: artifactRefSchema.parse({
        schema_version: 1,
        id: `art_${String(i).padStart(26, "0")}`,
        task_id: "task_fixture",
        kind: i < 2 ? "image" : "video",
        digest: "a".repeat(64),
      })
    })),
    timeline: {
      clips: refs.map((ref, i) => ({
        id: `clip_${i + 1}`,
        shot_id: `shot_${i + 1}`,
        artifact: {
          ...ref
        },
        start_frame: i * 200,
        duration_frames: 200,
        source_in_frame: 0
      }))
    },
    audio_tracks: [],
    resource_bindings: [{
        ref: { id: "style_1", kind: "style", scope: { kind: "global" }, revision: 0, digest: "a".repeat(64) },
        target_shot_id: "shot_1"
      }],
  };
}
