import { expect, it } from "vitest";
import { compositionLimits } from "@onepix/media";
import type { CreationAudioTrack } from "@onepix/domain";
import { creationFixture } from "../../../../packages/domain/test/creation-fixture.js";
import { assertCreationAudioCapacity } from "../../../../packages/node-engine/src/internal/utility/task-session/creation-audio-capacity.js";

function work(count: number, distinct = false) {
  const document = creationFixture();
  const clips: CreationAudioTrack["clips"] = Array.from({ length: count }, (_, index) => ({
    id: `audio_${index}`, artifact: { id: distinct ? `source_${index}` : "original", revision: 0 },
    start_frame: index, duration_frames: 1, source_in_frame: 0, gain: 1,
  }));
  document.audio_tracks = [{ id: "voice", role: "dialogue", locked: false, clips }];
  return document;
}

it("refuses an additional clip when writing a revision would exceed the existing composer limit", () => {
  const before = work(compositionLimits.maxAudioClips);
  const after = work(compositionLimits.maxAudioClips + 1);
  expect(() => assertCreationAudioCapacity(before, after)).toThrow("creation_audio_clip_capacity");
  expect(() => assertCreationAudioCapacity(before, before)).not.toThrow();
  expect(() => assertCreationAudioCapacity(after, before)).not.toThrow();
});

it("checks distinct audio references rather than counting repeated uses of the same source", () => {
  const limit = Math.floor(compositionLimits.maxInputArguments / 8);
  const before = work(limit, true);
  expect(() => assertCreationAudioCapacity(before, work(limit + 1, true))).toThrow("creation_audio_source_capacity");
  const anotherUse = structuredClone(before);
  anotherUse.audio_tracks[0]!.clips.push({
    ...anotherUse.audio_tracks[0]!.clips[0]!, id: "repeated", start_frame: limit,
  });
  expect(() => assertCreationAudioCapacity(before, anotherUse)).not.toThrow();
});

it("accepts a repeat patch only when its resulting points fit the existing envelope capacity", () => {
  const before = work(1);
  before.audio_tracks[0]!.clips[0]!.gain_envelope = Array.from({ length: compositionLimits.maxEnvelopePoints }, (_, frame) => ({ frame, gain: 1 }));
  const after = structuredClone(before);
  after.audio_tracks[0]!.clips[0]!.gain_envelope!.push({ frame: compositionLimits.maxEnvelopePoints, gain: 1 });
  expect(() => assertCreationAudioCapacity(before, after)).toThrow("creation_audio_envelope_capacity");
  expect(() => assertCreationAudioCapacity(before, before)).not.toThrow();
});

it("counts a replacement against the existing total source limit without charging a reused visual", () => {
  const before = work(0);
  before.timeline.clips = Array.from({length:compositionLimits.maxSources}, (_,i)=>({
    id:`clip_${i}`,shot_id:`shot_${i}`,artifact:{id:`visual_${i}`,revision:0},start_frame:i,duration_frames:1,source_in_frame:0,
  }));
  const after = {...before,audio_tracks:work(1).audio_tracks};
  expect(()=>assertCreationAudioCapacity(before,after)).toThrow("creation_audio_source_capacity");
  after.audio_tracks[0]!.clips[0]!.artifact=before.timeline.clips[0]!.artifact;
  expect(()=>assertCreationAudioCapacity(before,after)).not.toThrow();
});
