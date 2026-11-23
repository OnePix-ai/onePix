import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { artifactRefSchema } from "@onepix/domain";
import { compositionSampleBoundary, planComposition } from "../../media/src/index.js";
import { context, digest, harness, imageBytes, imagePlan, taskId } from "../../media/test/composition-fixture.js";
import { compileAudioGainRange, compileDialogueRange } from "../src/creation-dialogue-range.js";

it.each(["dialogue", "source_mix", "gain"] as const)("renders a corrected %s window on the rational frame clock with identical picture and pre-encode sound outside it", async mode => {
  const h = await harness();
  try {
    const fps = { numerator: 30_000, denominator: 1_001 };
    const image = imageBytes([30, 45, 60]);
    const { document, sources, output } = imagePlan([image], fps);
    h.values.set(sources[0]!.artifact.digest, image);
    const audio = async (id: string, amplitude: number) => {
      const { bytes } = await h.run([
        "-f", "lavfi", "-i", `aevalsrc=${amplitude}|${amplitude}:s=48000:d=1.5`,
        "-c:a", "pcm_f32le",
      ], "wav");
      const content = artifactRefSchema.parse({ schema_version: 1, id: `art_${id.padEnd(26, "x")}`, kind: "audio", task_id: taskId, digest: digest(bytes) });
      h.values.set(content.digest, bytes);
      const inspected = await h.executor.execute({ kind: "probe", operation: "collect_stable_probe", inspection: "composition", media: content }, context);
      if (inspected.kind !== "composition-source" || inspected.evidence.kind !== "audio") throw Error("Expected owned audio evidence");
      const artifact = { id, revision: 0, kind: "audio" as const, content, digest: content.digest, dependencies: [] };
      return { artifact, binding: { original: { id, revision: 0, digest: content.digest }, artifact: content, evidence: inspected.evidence } };
    };
    const voice = await audio("voice", 0.15);
    const ambience = await audio("water", 0.05);
    const correction = await audio("corrected", 0.45);
    document.artifacts.push(voice.artifact, ambience.artifact);
    let original = voice.artifact.id;
    if (mode === "source_mix") {
      const { bytes } = await h.run([
        "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30000/1001:d=1.5",
        "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1.5",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
      ], "mp4");
      const visual = document.artifacts[0]!;
      const content = artifactRefSchema.parse({ ...sources[0]!.artifact, kind: "video", digest: digest(bytes) });
      h.values.set(content.digest, bytes);
      const inspected = await h.executor.execute({ kind: "probe", operation: "collect_stable_probe", inspection: "composition", media: content }, context);
      if (inspected.kind !== "composition-source" || inspected.evidence.kind !== "video" || !inspected.evidence.audio) {
        throw Error("Expected video with embedded audio");
      }
      original = visual.id;
      document.artifacts[0] = { id: original, revision: visual.revision, kind: "video", content, digest: content.digest, dependencies: [] };
      document.shots[0]!.locked.visual = true;
      sources[0] = { original: { id: original, revision: visual.revision, digest: content.digest }, artifact: content, evidence: inspected.evidence };
    }
    document.audio_tracks = [
      { id: "dialogue", role: mode === "source_mix" ? "source" : "dialogue", locked: false, clips: [{ id: "line", artifact: { id: original, revision: 0 }, start_frame: 0, duration_frames: 30, source_in_frame: 0, gain: 1 }] },
      { id: "ambience", role: "effect", locked: true, clips: [{ id: "river", artifact: { id: "water", revision: 0 }, start_frame: 0, duration_frames: 30, source_in_frame: 0, gain: 1 }] },
    ];
    const bindings = [...sources, voice.binding, ambience.binding];
    const before = await h.executor.execute(planComposition({ document, sources: bindings, output }), context);
    const range = { track_id: "dialogue", clip_id: "line", start_frame: 10, duration_frames: 10 };
    const afterDocument = mode === "gain"
      ? compileAudioGainRange(document, { ...range, gain_multiplier: 1.5, ramp_frames: 2 })
      : compileDialogueRange(document, { ...range, source: "patch", crossfade_frames: 2,
        ...(mode === "source_mix" ? { mode } : {}),
      }, new Map([["patch", correction.artifact]]));
    const after = await h.executor.execute(planComposition({
      document: afterDocument, sources: mode === "gain" ? bindings : [...bindings, correction.binding], output: { ...output, id: `art_${"r".repeat(26)}` },
    }), context);
    if (before.kind !== "composition-artifact" || after.kind !== "composition-artifact" || !before.evidence.audio || !after.evidence.audio) {
      throw Error("Expected exact pre-encode audio receipts");
    }
    const beforeSamples = h.capturedPcms.get(before.evidence.audio.pre_encode_digest)!;
    const afterSamples = h.capturedPcms.get(after.evidence.audio.pre_encode_digest)!;
    const boundary = (frame: number) => compositionSampleBoundary(frame, fps);
    const start = boundary(10) * 8;
    const end = boundary(20) * 8;
    expect(afterSamples.subarray(0, start).equals(beforeSamples.subarray(0, start))).toBe(true);
    expect(afterSamples.subarray(end).equals(beforeSamples.subarray(end))).toBe(true);
    const targetGain = mode === "gain" ? 0.275 : 0.5;
    expect(afterSamples.readFloatLE(boundary(15) * 8)).toBeCloseTo(targetGain, 5);
    const midpoint = Math.floor((boundary(10) + boundary(12)) / 2) * 8;
    expect(afterSamples.readFloatLE(midpoint)).toBeCloseTo((beforeSamples.readFloatLE(midpoint) + targetGain) / 2, 3);
    expect(after.evidence.video).toEqual(before.evidence.video);
    const picture = async (name: string, identity: string) => {
      const path = join(h.workspace.inputs, `${name}.mp4`);
      await writeFile(path, h.published.get(identity)!);
      return (await h.run(["-i", path, "-map", "0:v:0", "-c:v", "copy", "-f", "h264"], "h264")).bytes;
    };
    expect(await picture("after", after.artifact.digest)).toEqual(await picture("before", before.artifact.digest));
  } finally {
    await rm(h.root, { recursive: true, force: true });
  }
}, 60_000);
