import { describe, expect, it } from "vitest";
import { artifactRefSchema, type ArtifactRef } from "@onepix/domain";

import {
  canonicalNarrationAudio,
  deriveAudioConcatDuration,
  isCanonicalNarrationAudioProbe,
  mediaJobSchema,
  planAudioConcat,
  type NormalizedProbe,
} from "@onepix/media";

const taskId = "task_01j00000000000000000000000";
const otherTaskId = "task_01j00000000000000000000001";

function artifact(
  index: number,
  owner = taskId,
  kind: "audio" | "video" = "audio",
): ArtifactRef {
  return artifactRefSchema.parse({
    digest: index.toString(16).padStart(64, "0"),
    id: `art_${index.toString(36).padStart(26, "0")}`,
    kind,
    schema_version: 1 as const,
    task_id: owner,
  });
}

function probe(duration: number, sampleRate = 48_000): NormalizedProbe {
  return {
    format: { duration, format_name: "mp3" },
    streams: [{
      channels: 1,
      codec_name: "mp3",
      codec_type: "audio",
      sample_rate: sampleRate,
    }],
  };
}

const inputs = [
  { artifact: artifact(1), probe: probe(0.75) },
  { artifact: artifact(2), probe: probe(1.25) },
] as const;

describe("narration audio concat", () => {
  it("plans exact ordered input evidence and canonical MP3 output", () => {
    const job = planAudioConcat({
      inputs,
      output: {
        id: "art_00000000000000000000000003",
        kind: "audio",
        schema_version: 1,
        task_id: taskId,
      },
    });

    expect(job).toEqual({
      audio: canonicalNarrationAudio,
      duration_ms: 2_000,
      inputs,
      kind: "concatAudio",
      operation: "normalize_and_concat",
      output: {
        id: "art_00000000000000000000000003",
        kind: "audio",
        schema_version: 1,
        task_id: taskId,
      },
      verification: "reprobe_audio_inputs_and_match",
    });
    expect(deriveAudioConcatDuration(inputs)).toBe(2_000);
    expect(Object.isFrozen(job)).toBe(true);
  });

  it("recognizes only canonical positive narration audio within tolerance", () => {
    expect(isCanonicalNarrationAudioProbe(probe(2), { duration_ms: 2_000 })).toBe(true);
    expect(isCanonicalNarrationAudioProbe(probe(2.25), { duration_ms: 2_000 })).toBe(true);
    expect(isCanonicalNarrationAudioProbe(probe(2.251), { duration_ms: 2_000 })).toBe(false);
    expect(isCanonicalNarrationAudioProbe(probe(2, 44_100))).toBe(false);
    expect(isCanonicalNarrationAudioProbe({ ...probe(2), format: { duration: 0, format_name: "mp3" } })).toBe(false);
  });

  it.each([
    { ...planAudioConcat({ inputs, output: { id: "art_00000000000000000000000003", kind: "audio", schema_version: 1, task_id: taskId } }), inputs: [inputs[0]] },
    { ...planAudioConcat({ inputs, output: { id: "art_00000000000000000000000003", kind: "audio", schema_version: 1, task_id: taskId } }), duration_ms: 1_999 },
    { ...planAudioConcat({ inputs, output: { id: "art_00000000000000000000000003", kind: "audio", schema_version: 1, task_id: taskId } }), output: { id: "art_00000000000000000000000003", kind: "video", schema_version: 1, task_id: taskId } },
    { ...planAudioConcat({ inputs, output: { id: "art_00000000000000000000000003", kind: "audio", schema_version: 1, task_id: taskId } }), inputs: [{ artifact: artifact(1, otherTaskId), probe: probe(0.75) }, inputs[1]] },
    { ...planAudioConcat({ inputs, output: { id: "art_00000000000000000000000003", kind: "audio", schema_version: 1, task_id: taskId } }), inputs: [{ artifact: artifact(1, taskId, "video"), probe: probe(0.75) }, inputs[1]] },
    { ...planAudioConcat({ inputs, output: { id: "art_00000000000000000000000003", kind: "audio", schema_version: 1, task_id: taskId } }), verification: "trust_inputs" },
  ])("rejects malformed or cross-task concat jobs %#", (job) => {
    expect(() => mediaJobSchema.parse(job)).toThrow();
  });
});
