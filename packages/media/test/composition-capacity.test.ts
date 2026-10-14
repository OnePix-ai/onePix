import {freshOutputRoot} from "../../../tests/support/invocation-output.js";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { planComposition } from "../src/index.js";
import { context, harness, imageBytes, imagePlan } from "./composition-fixture.js";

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
