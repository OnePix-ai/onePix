import { describe, expect, it } from "vitest";
import { artifactRefSchema } from "@onepix/domain";
import { planComposition, type CompositionSourceBinding } from "../src/index.js";
import { imageBytes, imagePlan } from "./composition-fixture.js";

function film(samples: number, frames = 7) {
  const { document, sources, output } = imagePlan([imageBytes([90, 120, 140])], { numerator: 24, denominator: 1 });
  const binding = sources[0]!;
  const video = artifactRefSchema.parse({ ...binding.artifact, kind: "video" });
  const evidence: CompositionSourceBinding["evidence"] = {
    kind: "video", width: 160, height: 90, time_base: { numerator: 1, denominator: 24 },
    frames: Array.from({ length: frames }, (_, index) => ({ pts: String(index), duration: "1" })),
    audio: { sample_rate: 48000, channels: 2, samples },
  };
  const [clip] = document.timeline.clips;
  document.brief.output.duration_frames = 7;
  document.shots[0]!.duration_frames = 7;
  document.artifacts[0] = { ...document.artifacts[0]!, kind: "video", content: video };
  clip!.duration_frames = 7;
  document.audio_tracks = [{ id: "original", locked: true, role: "source", clips: [{
    id: "sound", artifact: clip!.artifact, source_in_frame: 0, start_frame: 0, duration_frames: 7, gain: 1,
  }] }];
  return { document, output, sources: [{ ...binding, artifact: video, evidence }] };
}

describe("original audio at a video edit-list boundary", () => {
  it("accounts for a millisecond-rounded MP4 ending without claiming decoder padding as content", () => {
    // 7 frames at 24 fps = 291.666… ms. The container declares only 291 ms.
    expect(planComposition(film(13968)).audio[0]).toMatchObject({
      source_samples: 13968, duration_samples: 14000, terminal_adjustment_samples: 32,
    });
  });

  it("still rejects truncated audio, non-terminal cuts and unrelated audio tracks", () => {
    const music = film(13968);
    music.document.audio_tracks[0]!.role = "music";
    for (const input of [film(13951), film(13968, 8), music]) {
      expect(() => planComposition(input)).toThrow(expect.objectContaining({ code: "SOURCE_RANGE" }));
    }
  });
});
