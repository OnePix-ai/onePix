import {freshOutputRoot} from "../../../tests/support/invocation-output.js";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { artifactRefSchema } from "@onepix/domain";
import type { CompositionSourceBinding } from "../src/index.js";
import { planComposition } from "../src/index.js";
import { creationFixture } from "../../domain/test/creation-fixture.js";
import { context, digest, harness, imageBytes, imagePlan, output, taskId } from "./composition-fixture.js";

it("executes the required sixty-second 1080 by 1920 rational-clock capacity without raising supervisor guards", async () => {
  const h = await harness();
  try {
    const source = imageBytes([25, 45, 60], 192, 96, true);
    const raw = imagePlan([source]);
    raw.document.brief.output = { ...raw.document.brief.output, width: 1080, height: 1920, duration_frames: 1800 };
    raw.document.shots[0]!.duration_frames = 1800;
    raw.document.timeline.clips[0]!.duration_frames = 1800;
    raw.document.shots[0]!.visual_requirement = { motion: "required", description: "Measured source pan and zoom" };
    raw.document.shots[0]!.visual_motion = { kind: "image_pan_zoom", interpolation: "linear", from: { center_x: 0.5, center_y: 0.5, zoom: 1 }, to: { center_x: 0.65, center_y: 0.5, zoom: 2 } };
    h.values.set(raw.sources[0]!.artifact.digest, source);
    const job = planComposition({ document: raw.document, sources: raw.sources, output: raw.output });
    const result = await h.executor.execute(job, context);
    if (result.kind !== "composition-artifact") throw new Error("Expected measured composition");
    expect(result.evidence.video).toEqual({ width: 1080, height: 1920, frames: 1800, fps: { numerator: 30, denominator: 1 } });
    expect(result.evidence.audio).toBeNull();
    expect(result.evidence.motion[0]!.moving).toBe(true);
    expect(h.records).toHaveLength(1);
    const directory = freshOutputRoot("composition-capacity");
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "capacity-source.png"), source);
    await writeFile(join(directory, "capacity-60s-1080x1920.mp4"), h.published.get(result.artifact.digest)!);
    await writeFile(join(directory, "capacity-job.json"), JSON.stringify(job, null, 2));
    await writeFile(join(directory, "capacity-result.json"), JSON.stringify({ ...result, runtime: h.runtime.metadata }, null, 2));
  } finally { await rm(h.root, { recursive: true, force: true }); }
}, 180_000);

it.each([
  {name:"renders 18 independently voiced shots on a continuous 186-second clock",width:160,height:90,
    clips:Array.from({length:18},(_,index)=>({width:160,height:90,seconds:index<12?10:11}))},
  {name:"renders mixed native video sizes and source audio onto one 1080p master",width:1920,height:1080,
    clips:[{width:1920,height:1080,seconds:1},{width:1280,height:720,seconds:1},{width:854,height:480,seconds:1}]},
])("$name", async ({width,height,clips}) => {
  const h = await harness();
  try {
    const film = creationFixture();
    film.brief.title = "";
    const totalSeconds = clips.reduce((total,clip)=>total+clip.seconds,0);
    film.brief.output = { ...film.brief.output, width, height, duration_frames: totalSeconds * 30 };
    film.shots = [];
    film.timeline.clips = [];
    film.artifacts = [];
    film.audio_tracks = [];
    film.resource_bindings = [];
    const sources: CompositionSourceBinding[] = [];
    let startFrame = 0;
    for (const [index,clipSize] of clips.entries()) {
      const {seconds} = clipSize;
      const { bytes } = await h.run([
        "-f", "lavfi", "-i", `testsrc2=s=${clipSize.width}x${clipSize.height}:r=30`, "-f", "lavfi", "-i",
        `sine=frequency=${330 + index * 20}:sample_rate=48000`, "-t", String(seconds),
        "-c:v", "libx264", "-threads", "1", "-pix_fmt", "yuv420p", "-c:a", "aac",
      ], "mp4");
      const artifact = artifactRefSchema.parse({ schema_version: 1, task_id: taskId, kind: "video", digest: digest(bytes),
        id: `art_${String(index).padStart(26, "0")}` });
      h.values.set(artifact.digest, bytes);
      const probed = await h.executor.execute({ kind: "probe", operation: "collect_stable_probe",
        inspection: "composition", media: artifact }, context);
      if (probed.kind !== "composition-source") throw Error("Expected source timing");
      expect(probed.evidence).toMatchObject({kind:"video",width:clipSize.width,height:clipSize.height});
      const original = { id: `visual_${index}`, revision: 0 };
      const shotId = `shot_${index}`;
      const duration = seconds * 30;
      film.artifacts.push({ ...original, kind: "video", dependencies: [], content: artifact, digest: artifact.digest });
      film.shots.push({ id: shotId, intent: "Moving picture with location sound", duration_frames: duration,
        candidates: [original], selected_visual: original, locked: { visual: false, caption: false, duration: true } });
      const clip = { artifact: original, start_frame: startFrame, source_in_frame: 0, duration_frames: duration };
      film.timeline.clips.push({ ...clip, id: `picture_${index}`, shot_id: shotId });
      film.audio_tracks.push({ id: `source_${index}`, role: "source", locked: true,
        clips: [{ ...clip, id: `sound_${index}`, gain: 1 }] });
      sources.push({ original: { ...original, digest: artifact.digest }, artifact, evidence: probed.evidence });
      startFrame += duration;
    }
    const job = planComposition({ document: film, sources, output });
    const rendered = await h.executor.execute(job, context);
    if (rendered.kind !== "composition-artifact") throw Error("Expected rendered film");
    expect(rendered.evidence.video).toMatchObject({width,height,frames:totalSeconds*30});
    expect(rendered.evidence.audio).toMatchObject({ channels: 2, sample_rate: 48000, content_samples: totalSeconds * 48000 });
    expect(rendered.evidence.sources).toHaveLength(clips.length);
    const pcm = h.capturedPcms.get(rendered.evidence.audio!.pre_encode_digest)!;
    let startSample = 0;
    for (const [index,clip] of clips.entries()) {
      const middle = startSample + 12000;
      let crossings = 0;
      for (let sample=middle; sample<middle+24000; sample++) {
        if (pcm.readFloatLE((sample-1)*8)<=0 && pcm.readFloatLE(sample*8)>0) crossings++;
      }
      expect(Math.abs(crossings*2-(330+index*20))).toBeLessThanOrEqual(2);
      startSample += clip.seconds*48000;
    }
  } finally {
    await rm(h.root, { recursive: true, force: true });
  }
}, 180_000);
