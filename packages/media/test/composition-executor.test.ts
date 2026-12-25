import { PNG } from "pngjs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { applyCreationEdit, artifactRefSchema } from "@onepix/domain";
import { compositionSampleBoundary, planComposition, type CompositionPlanInput } from "../src/index.js";
import { context, digest, harness, imageBytes, imagePlan, rasterBytes, taskId } from "./composition-fixture.js";
import { compositionGraph, mediaFilter, fitFilter } from "../src/node/composition-graph.js";
import { executeComposition } from "../src/node/composition-execution.js";
import type { CompositionIO } from "../src/node/composition-inspection.js";
import * as compositionInspection from "../src/node/composition-inspection.js";
import type { ArtifactStore } from "@onepix/application";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

it("applies a trusted composition input allowance to the kernel while preserving the default aggregate limit", async () => {
 const raw=imagePlan([imageBytes([1,2,3]),imageBytes([4,5,6]),imageBytes([7,8,9])]);
 // Reuse one synthetic byte buffer to test accounting without encoding three large files.
 const bytes=new Uint8Array(96*1024*1024),reached=Error("Third source reached decoded inspection");
 const inspect=vi.spyOn(compositionInspection,"inspectCompositionMedia").mockImplementation(async(_io,path)=>{
  const index=Number(path);
  if(index===2)throw reached;
  return{evidence:raw.sources[index]!.evidence};
 });
 try{
  const io={context,snapshot:async(ref)=>({bytes,path:String(raw.sources.findIndex(row=>row.artifact.id===ref.id))})} as CompositionIO;
  await expect(executeComposition(raw.job,io,{} as ArtifactStore)).rejects.toMatchObject({code:"LIMIT",affected_ids:[raw.sources[2]!.original.id]});
  expect(inspect).toHaveBeenCalledTimes(2);
  inspect.mockClear();
  await expect(executeComposition(raw.job,{...io,context:{...context,compositionMaxInputBytes:384*1024*1024}},{} as ArtifactStore)).rejects.toBe(reached);
  expect(inspect).toHaveBeenCalledTimes(3);
 }finally{inspect.mockRestore();}
});

it("validates and forwards the host-only input allowance through the media executor", async () => {
 const h=await harness();roots.push(h.root);
 const source=imageBytes([1,2,3]),raw=imagePlan([source]);
 h.values.set(raw.sources[0]!.artifact.digest,source);
 await expect(h.executor.execute(raw.job,{...context,compositionMaxInputBytes:source.byteLength-1})).rejects.toMatchObject({diagnostic:{composition_code:"LIMIT"}});
 for(const compositionMaxInputBytes of [0,1.5,NaN,384*1024*1024+1]){
  await expect(h.executor.execute(raw.job,{...context,compositionMaxInputBytes})).rejects.toMatchObject({diagnostic:{code:"MEDIA_INPUT_INVALID"}});
 }
 expect(h.records).toHaveLength(0);
});
it("paints bounded style shapes with real accent pixels and rounded transparent corners", async () => {
  const h = await harness(); roots.push(h.root);
  const source = imageBytes([15, 25, 35]); const raw = imagePlan([source]);
  h.values.set(raw.sources[0]!.artifact.digest, source);
  const scenes = [{ ...raw.job.scenes[0]!, layers: [{ kind: "media" }, { kind: "shape", id: "accent", rect: { x: 20, y: 20, width: 70, height: 50 }, color: "#FF3C24", opacity: 1, border_color: "#FFFFFF", border_width_px: 2, corner_radius_px: 10 }] }];
  const result = await h.executor.execute(planComposition({ document: raw.document, sources: raw.sources, output: raw.output, scenes }), context);
  if (result.kind !== "composition-artifact") throw Error("Expected shape composition");
  const path = join(h.workspace.inputs, "style-shapes.mp4"); await writeFile(path, h.published.get(result.artifact.digest)!);
  const decoded = await h.run(["-i", path, "-frames:v", "1", "-an", "-c:v", "rawvideo", "-pix_fmt", "rgb24", "-f", "rawvideo"], "rgb");
  const pixel = (x: number, y: number) => [...decoded.bytes.subarray((y * 160 + x) * 3, (y * 160 + x) * 3 + 3)];
  expect(pixel(50, 45)[0]).toBeGreaterThan(230);
  expect(pixel(50, 45)[1]).toBeLessThan(90);
  expect(pixel(20, 20)[0]).toBeLessThan(50);
  expect(pixel(50, 20)[1]).toBeGreaterThan(170);
}, 60_000);
it("fits a controlled logo image into bounded geometry and paints real pixels",async()=>{
 const h=await harness();roots.push(h.root);const source=imageBytes([15,25,35]),raw=imagePlan([source]),logo=imageBytes([20,240,40]);
 h.values.set(raw.sources[0]!.artifact.digest,source);
 const artifact=artifactRefSchema.parse({schema_version:1,id:`art_${"l".repeat(26)}`,task_id:taskId,kind:"image",digest:digest(logo)});h.values.set(artifact.digest,logo);
 const scenes=[{...raw.job.scenes[0]!,layers:[{kind:"media"},{kind:"image",id:"logo",artifact,rect:{x:100,y:10,width:40,height:30},fit:"contain",opacity:1,corner_radius_px:0}]}];
 const result=await h.executor.execute(planComposition({document:raw.document,sources:raw.sources,output:raw.output,scenes}),context);
 if(result.kind!=="composition-artifact")throw Error("Expected logo composition");
 const path=join(h.workspace.inputs,"logo.mp4");await writeFile(path,h.published.get(result.artifact.digest)!);
 const decoded=await h.run(["-i",path,"-frames:v","1","-an","-c:v","rawvideo","-pix_fmt","rgb24","-f","rawvideo"],"rgb");
 const pixel=(x:number,y:number)=>[...decoded.bytes.subarray((y*160+x)*3,(y*160+x)*3+3)];
 expect(pixel(120,25)[1]).toBeGreaterThan(210);expect(pixel(90,25)[1]).toBeLessThan(70);
 expect(result.evidence.rasters[0]?.artifact).toEqual(artifact);
},60000);
it("respects ordered transparent planes, actual rounded media and output visibility", async () => {
  const h = await harness(); roots.push(h.root);
  const source = imageBytes([240, 0, 0]); const raw = imagePlan([source]);
  h.values.set(raw.sources[0]!.artifact.digest, source);
  const under = rasterBytes([0, 0, 240], { x: 0, y: 0, width: 159, height: 89 });
  const flash = rasterBytes([0, 240, 0], { x: 70, y: 35, width: 20, height: 20 });
  const raster = (id: string, bytes: Uint8Array, coordinate_space: "scene" | "output", start_frame: number, duration_frames: number) => {
    const artifact = artifactRefSchema.parse({ schema_version: 1, id: `art_${id.repeat(26)}`, task_id: taskId, kind: "image", digest: digest(bytes) });
    h.values.set(artifact.digest, bytes);
    return { kind: "raster" as const, id, artifact, revision: 0, coordinate_space, start_frame, duration_frames };
  };
  const scenes = [{ shot_id: "shot_1", background: "#000000", media: { rect: { x: 40, y: 20, width: 80, height: 40 }, fit: "cover", position: "center", corner_radius_px: 10 }, layers: [raster("u", under, "scene", 0, 30), { kind: "media" }, raster("f", flash, "output", 2, 2)] }];
  const result = await h.executor.execute(planComposition({ document: raw.document, sources: raw.sources, output: raw.output, scenes }), context);
  if (result.kind !== "composition-artifact") throw new Error("Expected composition");
  const path = join(h.workspace.inputs, "planes.mp4"); await writeFile(path, h.published.get(result.artifact.digest)!);
  const decoded = await h.run(["-i", path, "-an", "-c:v", "rawvideo", "-pix_fmt", "rgb24", "-f", "rawvideo"], "rgb");
  const pixel = (frame: number, x: number, y: number) => [...decoded.bytes.subarray((frame * 160 * 90 + y * 160 + x) * 3, (frame * 160 * 90 + y * 160 + x) * 3 + 3)];
  for (const frame of [0, 1, 4, 29]) expect(pixel(frame, 80, 45)[0]).toBeGreaterThan(220);
  for (const frame of [2, 3]) expect(pixel(frame, 80, 45)[1]).toBeGreaterThan(220);
  expect(pixel(0, 41, 21)[2]).toBeGreaterThan(200);
  expect(pixel(0, 10, 10)[2]).toBeGreaterThan(220);
  expect(result.evidence.rasters.map(plane => plane.id)).toEqual(["u", "f"]);
}, 60_000);

it("publishes nothing for cancellation or source bytes with the wrong digest", async () => {
  const h = await harness(); roots.push(h.root);
  const source = imageBytes([240, 0, 0]); const raw = imagePlan([source]);
  const controller = new AbortController(); controller.abort();
  await expect(h.executor.execute(raw.job, { ...context, signal: controller.signal })).rejects.toMatchObject({ diagnostic: { code: "MEDIA_CANCELLED" } });
  h.values.set(raw.sources[0]!.artifact.digest, imageBytes([0, 0, 240]));
  await expect(h.executor.execute(raw.job, context)).rejects.toMatchObject({ diagnostic: { code: "MEDIA_INPUT_INVALID" } });
  expect(h.records).toHaveLength(0);
}, 60_000);
it("publishes a real exact-frame silent composition", async () => {
  const h = await harness(); roots.push(h.root);
  const bytes = [imageBytes([240, 0, 0]), imageBytes([0, 0, 240])];
  const { job } = imagePlan(bytes);
  job.sources.forEach((source, i) => h.values.set(source.artifact.digest, bytes[i]!));
  const result = await h.executor.execute(job, context);
  expect(result.kind).toBe("composition-artifact");
  if (result.kind !== "composition-artifact") throw new Error("Expected measured composition");
  expect(result.evidence.video).toMatchObject({ width: 160, height: 90, frames: 60, fps: { numerator: 30, denominator: 1 } });
  expect(result.evidence.audio).toBeNull();
  expect(h.records).toHaveLength(1);
}, 60_000);

it.each(["jpeg", "webp", "oriented-jpeg"])("decodes actual %s still pixels while retaining the original source bytes", async format => {
  const h = await harness(); roots.push(h.root);
  const png = imageBytes([25, 45, 60], 192, 96, true); const inputPath = join(h.workspace.inputs, "source.png"); await writeFile(inputPath, png);
  const encoded = await h.run(["-i", inputPath, "-frames:v", "1", ...(format === "webp" ? ["-c:v", "libwebp", "-lossless", "1"] : ["-c:v", "mjpeg", "-q:v", "2", "-update", "1"])], format === "webp" ? "webp" : "jpg");
  let bytes = encoded.bytes;
  if (format === "oriented-jpeg") {
    const exif = Buffer.alloc(32); exif.write("Exif\0\0", 0, "binary"); exif.write("II", 6); exif.writeUInt16LE(42, 8); exif.writeUInt32LE(8, 10); exif.writeUInt16LE(1, 14); exif.writeUInt16LE(0x112, 16); exif.writeUInt16LE(3, 18); exif.writeUInt32LE(1, 20); exif.writeUInt16LE(6, 24);
    bytes = Buffer.concat([bytes.subarray(0, 2), Buffer.from([255, 225, 0, 34]), exif, bytes.subarray(2)]);
  }
  const raw = imagePlan([png]); const artifact = artifactRefSchema.parse({ ...raw.sources[0]!.artifact, digest: digest(bytes) });
  h.values.set(artifact.digest, bytes);
  const inspected = await h.executor.execute({ kind: "probe", operation: "collect_stable_probe", inspection: "composition", media: artifact }, context);
  if (inspected.kind !== "composition-source") throw new Error("Expected still evidence");
  const width = format === "oriented-jpeg" ? 96 : 192; const height = format === "oriented-jpeg" ? 192 : 96;
  expect(inspected.evidence).toMatchObject({ kind: "image", width, height, orientation: format === "oriented-jpeg" ? 6 : 1 });
  raw.document.brief.output = { ...raw.document.brief.output, width, height };
  raw.document.artifacts[0] = { ...raw.document.artifacts[0]!, kind: "image", content: artifact, digest: artifact.digest };
  raw.sources[0] = { original: { ...raw.sources[0]!.original, digest: artifact.digest }, artifact, evidence: inspected.evidence };
  const result = await h.executor.execute(planComposition({ document: raw.document, sources: raw.sources, output: raw.output }), context);
  if (result.kind !== "composition-artifact") throw new Error("Expected composition");
  expect(result.evidence.sources[0]!.artifact.digest).toBe(digest(bytes));
  const path = join(h.workspace.inputs, "still.mp4"); await writeFile(path, h.published.get(result.artifact.digest)!);
  const decoded = await h.run(["-i", path, "-frames:v", "1", "-an", "-c:v", "rawvideo", "-pix_fmt", "rgb24", "-f", "rawvideo"], "rgb");
  const x = format === "oriented-jpeg" ? 47 : 75; const y = format === "oriented-jpeg" ? 75 : 48;
  expect(decoded.bytes[(y * width + x) * 3]).toBeGreaterThan(230);
}, 60_000);

it("rejects actual animated WebP and corrupt still containers without publication", async () => {
  const h = await harness(); roots.push(h.root);
  const animated = await h.run(["-f", "lavfi", "-i", "testsrc2=s=160x90:r=2", "-frames:v", "2", "-c:v", "libwebp_anim", "-loop", "0"], "webp");
  const artifact = (bytes: Uint8Array) => artifactRefSchema.parse({ schema_version: 1, id: `art_${"b".repeat(26)}`, task_id: taskId, kind: "image", digest: digest(bytes) });
  const animationRef = artifact(animated.bytes); h.values.set(animationRef.digest, animated.bytes);
  await expect(h.executor.execute({ kind: "probe", operation: "collect_stable_probe", inspection: "composition", media: animationRef }, context)).rejects.toMatchObject({ diagnostic: { composition_code: "MISSING_CONTENT", affected_ids: [animationRef.id] } });
  for (const bytes of [Buffer.from([255, 216, 255, 225, 127, 255, 1]), Buffer.from("RIFF\xff\xff\xff\x7fWEBPVP8X", "binary")]) {
    const ref = artifact(bytes); h.values.set(ref.digest, bytes);
    await expect(h.executor.execute({ kind: "probe", operation: "collect_stable_probe", inspection: "composition", media: ref }, context)).rejects.toMatchObject({ diagnostic: { composition_code: "SOURCE_TIMING", affected_ids: [ref.id] } });
  }
  expect(h.records).toHaveLength(0);
}, 60_000);

it.each([{ numerator: 30, denominator: 1 }, { numerator: 30000, denominator: 1001 }])("renders exact odd crossfade weights and internal dual handles at $numerator/$denominator", async fps => {
  const h = await harness(); roots.push(h.root);
  const bytes = [imageBytes([240, 0, 0]), imageBytes([0, 0, 240]), imageBytes([0, 240, 0])];
  const raw = imagePlan(bytes, fps);
  raw.document.timeline.transitions = [
    { id: "fade_1", kind: "crossfade", left_clip_id: "clip_1", right_clip_id: "clip_2", duration_frames: 5 },
    { id: "fade_2", kind: "crossfade", left_clip_id: "clip_2", right_clip_id: "clip_3", duration_frames: 7 },
  ];
  raw.sources.forEach((source, i) => h.values.set(source.artifact.digest, bytes[i]!));
  const result = await h.executor.execute(planComposition({ document: raw.document, sources: raw.sources, output: raw.output }), context);
  if (result.kind !== "composition-artifact") throw new Error("Expected measured composition");
  expect(result.evidence.video.frames).toBe(90);
  const path = join(h.workspace.inputs, "composed.mp4"); await writeFile(path, h.published.get(result.artifact.digest)!);
  const decoded = await h.run(["-i", path, "-an", "-vf", "select='between(n,27,33)'", "-fps_mode", "passthrough", "-c:v", "rawvideo", "-pix_fmt", "rgb24", "-f", "rawvideo"], "rgb");
  expect(decoded.bytes.length).toBe(7 * 160 * 90 * 3);
  for (const [i, incoming] of [0, 0, 0.2, 0.4, 0.6, 0.8, 1].entries()) {
    const offset = i * 160 * 90 * 3 + (45 * 160 + 80) * 3;
    expect(Math.abs(decoded.bytes[offset]! - 240 * (1 - incoming))).toBeLessThan(8);
    expect(Math.abs(decoded.bytes[offset + 2]! - 240 * incoming)).toBeLessThan(8);
  }
}, 60_000);

it.each([false, true])("measures actual image movement before overlays (marker=$0)", async marker => {
  const h = await harness(); roots.push(h.root);
  const bytes = imageBytes([25, 45, 60], 192, 96, marker);
  const raw = imagePlan([bytes]);
  raw.document.shots[0]!.visual_requirement = { motion: "required", description: "Move across the marker" };
  raw.document.shots[0]!.visual_motion = { kind: "image_pan_zoom", interpolation: "linear", from: { center_x: 0.5, center_y: 0.5, zoom: 1 }, to: { center_x: 0.65, center_y: 0.5, zoom: 2 } };
  h.values.set(raw.sources[0]!.artifact.digest, bytes);
  const execute = h.executor.execute(planComposition({ document: raw.document, sources: raw.sources, output: raw.output }), context);
  if (!marker) {
    await expect(execute).rejects.toMatchObject({ diagnostic: { composition_code: "MOTION_UNFULFILLED", affected_ids: ["clip_1"] } });
    expect(h.records).toHaveLength(0);
  } else {
    const result = await execute; if (result.kind !== "composition-artifact") throw new Error("Expected composition");
    expect(result.evidence.motion[0]).toMatchObject({ moving: true, compared_frames: 30, sample_width: 64, sample_height: 64 });
  }
}, 60_000);

it.each(["#FFFFFF", "#000000"])("measures transparent black subject movement against the authored %s background", async background => {
  const h = await harness(); roots.push(h.root);
  const png = new PNG({ width: 192, height: 96 });
  for (let y = 30; y < 66; y++) for (let x = 65; x < 90; x++) png.data.set([0, 0, 0, 255], (y * 192 + x) * 4);
  const bytes = PNG.sync.write(png); const raw = imagePlan([bytes]);
  h.values.set(raw.sources[0]!.artifact.digest, bytes);
  raw.document.shots[0]!.visual_requirement = { motion: "required", description: "Visible black subject movement" };
  raw.document.shots[0]!.visual_motion = { kind: "image_pan_zoom", interpolation: "linear", from: { center_x: 0.5, center_y: 0.5, zoom: 1 }, to: { center_x: 0.65, center_y: 0.5, zoom: 2 } };
  const scenes = [{ shot_id: "shot_1", background, media: { rect: { x: 0, y: 0, width: 160, height: 90 }, fit: "contain", position: "center", corner_radius_px: 0 }, layers: [{ kind: "media" }] }];
  const execute = h.executor.execute(planComposition({ document: raw.document, sources: raw.sources, output: raw.output, scenes }), context);
  if (background === "#000000") {
    await expect(execute).rejects.toMatchObject({ diagnostic: { composition_code: "MOTION_UNFULFILLED", affected_ids: ["clip_1"] } });
    expect(h.records).toHaveLength(0); return;
  }
  const result = await execute; if (result.kind !== "composition-artifact") throw new Error("Expected composition");
  expect(result.evidence.motion[0]).toMatchObject({ moving: true, compared_frames: 30, threshold: 0.5 });
  expect(result.evidence.motion[0]!.max_mean_difference).toBeGreaterThan(0.5);
  const path = join(h.workspace.inputs, "alpha-motion.mp4"); await writeFile(path, h.published.get(result.artifact.digest)!);
  const decoded = await h.run(["-i", path, "-an", "-c:v", "rawvideo", "-pix_fmt", "gray", "-f", "rawvideo"], "gray");
  const pixels = 160 * 90; expect(decoded.bytes.length).toBe(30 * pixels);
  let maximum = 0;
  for (let frame = 1; frame < 30; frame++) {
    let difference = 0;
    for (let pixel = 0; pixel < pixels; pixel++) difference += Math.abs(decoded.bytes[frame * pixels + pixel]! - decoded.bytes[(frame - 1) * pixels + pixel]!);
    maximum = Math.max(maximum, difference / pixels);
  }
  expect(maximum).toBeGreaterThan(0.5);
}, 60_000);

it("fulfills shot movement when the authored image shot is split into one-frame clips", async () => {
  const h = await harness(); roots.push(h.root);
  const bytes = imageBytes([25, 45, 60], 192, 96, true); const raw = imagePlan([bytes]);
  raw.document.shots[0]!.visual_requirement = { motion: "required", description: "Move across the marker" };
  raw.document.shots[0]!.visual_motion = { kind: "image_pan_zoom", interpolation: "linear", from: { center_x: 0.5, center_y: 0.5, zoom: 1 }, to: { center_x: 0.65, center_y: 0.5, zoom: 2 } };
  raw.document.timeline.clips = Array.from({ length: 30 }, (_, frame) => ({ ...raw.document.timeline.clips[0]!, id: `split_${frame}`, start_frame: frame, duration_frames: 1 }));
  h.values.set(raw.sources[0]!.artifact.digest, bytes);
  const result = await h.executor.execute(planComposition({ document: raw.document, sources: raw.sources, output: raw.output }), context);
  if (result.kind !== "composition-artifact") throw new Error("Expected composition");
  expect(result.evidence.motion[0]).toMatchObject({ shot_id: "shot_1", compared_frames: 30, moving: true });
}, 60_000);

it.each([false, true])("uses real video source offsets for both independent transition handles (one frame short=$0)", async short => {
  const h = await harness(); roots.push(h.root);
  const bytes = [imageBytes([0, 0, 240]), imageBytes([0, 0, 0]), imageBytes([0, 240, 0])];
  const raw = imagePlan(bytes);
  const generated = await h.run(["-f", "lavfi", "-i", "nullsrc=s=160x90:r=30,format=rgb24,geq=r='N*5':g=0:b=0", "-frames:v", short ? "37" : "45", "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p"], "mp4");
  const artifact = artifactRefSchema.parse({ ...raw.sources[1]!.artifact, kind: "video", digest: digest(generated.bytes) });
  h.values.set(artifact.digest, generated.bytes);
  const inspected = await h.executor.execute({ kind: "probe", operation: "collect_stable_probe", inspection: "composition", media: artifact }, context);
  if (inspected.kind !== "composition-source") throw new Error("Expected source evidence");
  raw.document.artifacts[1] = { ...raw.document.artifacts[1]!, kind: "video", content: artifact, digest: artifact.digest };
  raw.sources[1] = { original: { ...raw.sources[1]!.original, digest: artifact.digest }, artifact, evidence: inspected.evidence };
  raw.document.timeline.clips[1]!.source_in_frame = 4;
  raw.document.shots[1]!.visual_motion = { kind: "native_video" };
  raw.document.timeline.transitions = [
    { id: "fade_in", kind: "crossfade", left_clip_id: "clip_1", right_clip_id: "clip_2", duration_frames: 5 },
    { id: "fade_out", kind: "crossfade", left_clip_id: "clip_2", right_clip_id: "clip_3", duration_frames: 7 },
  ];
  h.values.set(raw.sources[0]!.artifact.digest, bytes[0]!); h.values.set(raw.sources[2]!.artifact.digest, bytes[2]!);
  if (short) {
    expect(() => planComposition({ document: raw.document, sources: raw.sources, output: raw.output })).toThrow(expect.objectContaining({ code: "SOURCE_RANGE", affected_ids: ["clip_2"] }));
    expect(h.records).toHaveLength(0); return;
  }
  const result = await h.executor.execute(planComposition({ document: raw.document, sources: raw.sources, output: raw.output }), context);
  if (result.kind !== "composition-artifact") throw new Error("Expected composition");
  const path = join(h.workspace.inputs, "handles.mp4"); await writeFile(path, h.published.get(result.artifact.digest)!);
  const decoded = await h.run(["-i", path, "-an", "-c:v", "rawvideo", "-pix_fmt", "rgb24", "-f", "rawvideo"], "rgb");
  for (const [frame, rgb] of [[29, [3, 0, 192]], [30, [8, 0, 144]], [31, [15, 0, 96]], [32, [24, 0, 48]], [33, [35, 0, 0]], [59, [118, 69, 0]], [60, [97, 103, 0]]] as const) {
    const offset = (frame * 160 * 90 + 45 * 160 + 80) * 3;
    for (let channel = 0; channel < 3; channel++) expect(Math.abs(decoded.bytes[offset + channel]! - rgb[channel]!)).toBeLessThan(9);
  }
  expect(result.evidence.video.frames).toBe(90);
}, 60_000);

it.each([
  {lengths:[313,313,481,327], frames:1434},
  {lengths:[1435,1416,1416,1320], frames:5587},
  {lengths:[2040,2040,2040], frames:6120},
])("cuts four local clips or a long episode at 24 fps with frame-aligned original audio ($frames frames)", async ({lengths, frames}) => {
  const h = await harness(); roots.push(h.root);
  const raw = imagePlan([imageBytes([20,30,40])], {numerator:24,denominator:1});
  const work = raw.document;
  work.brief.output.duration_frames = frames;
  const audio = { id:"original_audio", role:"source" as const, locked:true, clips:work.audio_tracks.flatMap(t=>t.clips) };
  work.audio_tracks = [audio];
  let start_frame = 0;
  for (const [i, duration_frames] of lengths.entries()) {
    const generated = await h.run(["-f","lavfi","-i","testsrc2=s=160x90:r=24","-f","lavfi","-i",
      `sine=frequency=${300*(i+1)}:sample_rate=48000`,"-t",String(Math.ceil(duration_frames/24)+1),
      "-c:v","libx264","-preset","ultrafast","-pix_fmt","yuv420p","-c:a","aac"], "mp4");
    const artifact = artifactRefSchema.parse({...raw.output,id:`art_${String(i).padStart(26,"0")}`,digest:digest(generated.bytes)});
    h.values.set(artifact.digest,generated.bytes);
    const probe = await h.executor.execute({kind:"probe",operation:"collect_stable_probe",inspection:"composition",media:artifact},context);
    if (probe.kind!=="composition-source" || probe.evidence.kind!=="video") throw Error("Expected video");
    const ref = {id:`video_${i}`,revision:0};
    work.artifacts[i] = {...ref,kind:"video",content:artifact,digest:artifact.digest,dependencies:[]};
    raw.sources[i] = {original:{...ref,digest:artifact.digest},artifact,evidence:probe.evidence};
    const shot_id = `shot_${i+1}`;
    work.shots[i] = {...work.shots[0]!,id:shot_id,duration_frames,candidates:[ref],selected_visual:ref,visual_motion:{kind:"native_video"}};
    const window = {artifact:ref,start_frame,duration_frames,source_in_frame:0};
    work.timeline.clips[i] = {...window,id:`clip_${i}`,shot_id};
    audio.clips.push({...window,id:`audio_${i}`,gain:1});
    start_frame += duration_frames;
  }
  const result = await h.executor.execute(planComposition({document:work,sources:raw.sources,output:raw.output}),context);
  if (result.kind!=="composition-artifact" || !result.evidence.audio) throw Error("Expected composition with audio");
  expect(result.evidence.video.frames).toBe(frames);
  const bytes = h.published.get(result.artifact.digest)!;
  expect(digest(bytes)).toBe(result.artifact.digest);
  const pcm = await decodeAudio(h,bytes,"four-clips");
  // 48 kHz stereo f32. Check the tones one frame either side of each cut
  // so silence, a missing source or an off-by-one trim is detected.
  expect(pcm.length/8).toBeGreaterThanOrEqual(frames*2000);
  expect(pcm.length/8).toBeLessThan(frames*2000+1024);
  for (const [i,clip] of audio.clips.entries()) {
    for (const frame of [clip.start_frame,clip.start_frame+clip.duration_frames-1]) {
      let crossings=0;
      for (let sample=frame*2000+200;sample<frame*2000+1800;sample++) {
        if (pcm.readFloatLE((sample-1)*8)<=0 && pcm.readFloatLE(sample*8)>0) crossings++;
      }
      expect(Math.abs(crossings-10*(i+1))).toBeLessThanOrEqual(1);
    }
  }
},180_000);

it("preserves actual video-source audio through a visual-only replacement", async () => {
  const h = await harness(); roots.push(h.root);
  const generated = await h.run(["-f", "lavfi", "-i", "testsrc2=s=160x90:r=30", "-f", "lavfi", "-i", "sine=frequency=660:sample_rate=48000:duration=1.2", "-t", "1.2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac"], "mp4");
  const raw = imagePlan([imageBytes([20, 30, 40])]);
  const artifact = artifactRefSchema.parse({ ...raw.sources[0]!.artifact, kind: "video", digest: digest(generated.bytes) });
  h.values.set(artifact.digest, generated.bytes);
  const inspected = await h.executor.execute({ kind: "probe", operation: "collect_stable_probe", inspection: "composition", media: artifact }, context);
  if (inspected.kind !== "composition-source") throw new Error("Expected source evidence");
  raw.document.artifacts[0] = { ...raw.document.artifacts[0]!, kind: "video", content: artifact, digest: artifact.digest };
  raw.sources[0] = { original: { ...raw.sources[0]!.original, digest: artifact.digest }, artifact, evidence: inspected.evidence };
  raw.document.audio_tracks = [{ id: "source_audio", role: "source", locked: true, clips: [{ id: "source_audio_clip", artifact: { id: raw.sources[0]!.original.id, revision: 0 }, start_frame: 0, source_in_frame: 0, duration_frames: 30, gain: 1 }] }];
  const first = await h.executor.execute(planComposition({ document: raw.document, sources: raw.sources, output: raw.output }), context);
  if (first.kind !== "composition-artifact" || !first.evidence.audio) throw new Error("Expected audio composition");
  const replacementBytes = imageBytes([0, 0, 240]);
  const replacement = artifactRefSchema.parse({ ...artifact, kind: "image", id: `art_${"r".repeat(26)}`, digest: digest(replacementBytes) });
  h.values.set(replacement.digest, replacementBytes);
  raw.document.artifacts.push({ id: "replacement", revision: 0, kind: "image", content: replacement, digest: replacement.digest, dependencies: [] });
  raw.sources.push({ original: { id: "replacement", revision: 0, digest: replacement.digest }, artifact: replacement, evidence: { kind: "image", width: 160, height: 90, orientation: 1, pixel_digest: digest(PNG.sync.read(Buffer.from(replacementBytes)).data) } });
  raw.document.shots[0]!.candidates.push({ id: "replacement", revision: 0 });
  raw.document.shots[0]!.selected_visual = { id: "replacement", revision: 0 };
  raw.document.timeline.clips[0]!.artifact = { id: "replacement", revision: 0 };
  const second = await h.executor.execute(planComposition({ document: raw.document, sources: raw.sources, output: { ...raw.output, id: `art_${"q".repeat(26)}` } }), context);
  if (second.kind !== "composition-artifact" || !second.evidence.audio) throw new Error("Expected audio composition");
  expect(second.evidence.audio.pre_encode_digest).toBe(first.evidence.audio.pre_encode_digest);
  expect(second.evidence.sources.find(source => source.original.id === raw.sources[0]!.original.id)).toEqual(first.evidence.sources[0]);
  const before = await decodeAudio(h, h.published.get(first.artifact.digest)!, "source-before");
  const after = await decodeAudio(h, h.published.get(second.artifact.digest)!, "source-after");
  expect(after).toEqual(before);
}, 60_000);

async function addAudio(h: Awaited<ReturnType<typeof harness>>, raw: CompositionPlanInput, frames = 60, inputBytes?: Uint8Array) {
  const bytes = inputBytes ?? (await h.run(["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2.2", "-c:a", "pcm_s16le"], "wav")).bytes;
  const artifact = artifactRefSchema.parse({ schema_version: 1, id: `art_${"a".repeat(26)}`, task_id: taskId, kind: "audio", digest: digest(bytes) });
  h.values.set(artifact.digest, bytes);
  const inspected = await h.executor.execute({ kind: "probe", operation: "collect_stable_probe", inspection: "composition", media: artifact }, context);
  if (inspected.kind !== "composition-source" || inspected.evidence.kind !== "audio") throw new Error("Expected audio source evidence");
  raw.document.artifacts.push({ id: "sound", revision: 0, kind: "audio", digest: artifact.digest, content: artifact, dependencies: [] });
  raw.sources.push({ original: { id: "sound", revision: 0, digest: artifact.digest }, artifact, evidence: inspected.evidence });
  raw.document.audio_tracks = [{ id: "music", role: "music", locked: true, clips: [{ id: "music_clip", artifact: { id: "sound", revision: 0 }, start_frame: 0, source_in_frame: 0, duration_frames: frames, gain: 0.5 }] }];
}

it("validates a continuous 255 second AAC score independently of the video frame cap",async()=>{
 const h=await harness();roots.push(h.root);
 const raw=imagePlan([imageBytes([20,30,40])]);
 const {bytes}=await h.run(["-f","lavfi","-i","sine=frequency=440:sample_rate=48000:duration=255","-c:a","aac"],"mp4");
 await addAudio(h,raw,6120,bytes);
 const evidence=raw.sources[1]!.evidence;
 expect(evidence.kind==="audio"&&evidence.audio.samples).toBeGreaterThanOrEqual(255*48000);
},90000);

it("premixes 23 distinct audio sources and retains the first and last on one clock",async()=>{
  const h=await harness(); roots.push(h.root);
  const bytes=imageBytes([20,30,40]),raw=imagePlan([bytes]);
  h.values.set(raw.sources[0]!.artifact.digest,bytes);
  await addAudio(h,raw,1);
  const track=raw.document.audio_tracks[0]!;
  for(let i=1;i<23;i++){
    const id="sound_"+i, source=structuredClone(raw.sources[1]!);
    source.original.id=id;
    source.artifact=artifactRefSchema.parse({...source.artifact,id:"art_"+String(i).padStart(26,"0")});
    raw.sources.push(source);
    const original=raw.document.artifacts[1]!;
    if(original.kind!=="audio")throw Error("expected audio artifact");
    raw.document.artifacts.push({...original,id,content:source.artifact});
    track.clips.push({...track.clips[0]!,id:"music_"+i,start_frame:i,artifact:{id,revision:0}});
  }
  const result=await h.executor.execute(planComposition({document:raw.document,sources:raw.sources,output:raw.output}),context);
  if(result.kind!=="composition-artifact")throw Error("expected composition");
  const pcm=await decodeAudio(h,h.published.get(result.artifact.digest)!,"premix");
  for(const i of [0,22])expect(rms(pcm,i*1600+150,i*1600+1450)).toBeGreaterThan(0.01);
  expect(rms(pcm,24*1600,28*1600)).toBeLessThan(0.001);
},90_000);

it("renders finite music without narration and records rational audio sample extent", async () => {
  const h = await harness(); roots.push(h.root);
  const bytes = [imageBytes([60, 0, 0]), imageBytes([0, 0, 60])]; const raw = imagePlan(bytes, { numerator: 30000, denominator: 1001 });
  raw.sources.forEach((source, i) => h.values.set(source.artifact.digest, bytes[i]!));
  const input: CompositionPlanInput = { document: raw.document, sources: raw.sources, output: raw.output };
  await addAudio(h, input);
  const result = await h.executor.execute(planComposition(input), context);
  if (result.kind !== "composition-artifact") throw new Error("Expected composition");
  expect(result.evidence.audio).toMatchObject({ content_samples: 96096, sample_rate: 48000, channels: 2 });
  expect(result.evidence.audio).toMatchObject({ pre_encode_samples: 96096 });
  expect(result.evidence.audio!.padding_rms).toBeGreaterThanOrEqual(0);
  expect(result.evidence.audio!.terminal_padding_samples).toBeLessThan(1024);
}, 60_000);

it.each(["WAV", "MP3 with a cover"])("adds a soundtrack to retained visuals without changing decoded video frames (%s)", async format => {
  const h = await harness(); roots.push(h.root);
  const images = [imageBytes([180, 0, 0]), imageBytes([0, 0, 180])];
  const original = imagePlan(images);
  original.sources.forEach((source, index) => h.values.set(source.artifact.digest, images[index]!));
  const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Composition must use local sources"));
  try {
    const before = await h.executor.execute(original.job, context);
    if (before.kind !== "composition-artifact") throw new Error("Expected original composition");
    expect(before.evidence.audio).toBeNull();

    const revision: CompositionPlanInput = {
      document: { ...structuredClone(original.document), revision: original.document.revision + 1 },
      sources: [...original.sources],
      output: { ...original.output, id: `art_${"m".repeat(26)}` },
    };
    let soundtrack: Uint8Array | undefined;
    if (format === "MP3 with a cover") {
      const cover = join(h.workspace.inputs, "cover.png");
      await writeFile(cover, imageBytes([0, 180, 0]));
      soundtrack = (await h.run(["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2.2",
        "-i", cover, "-map", "0:a:0", "-map", "1:v:0", "-c:a", "libmp3lame", "-c:v", "mjpeg",
        "-disposition:v:0", "attached_pic", "-id3v2_version", "3"], "mp3")).bytes;
    }
    await addAudio(h, revision, 60, soundtrack);
    const after = await h.executor.execute(planComposition(revision), context);
    if (after.kind !== "composition-artifact") throw new Error("Expected composition with music");
    expect(after.evidence.sources.filter(source => source.artifact.kind !== "audio")).toEqual(before.evidence.sources);
    expect(after.evidence.audio).toMatchObject({ content_samples: 96000, sample_rate: 48000, channels: 2 });

    const frameHashes = async (bytes: Uint8Array, name: string) => {
      const path = join(h.workspace.inputs, `${name}.mp4`);
      await writeFile(path, bytes);
      const { bytes: hashes } = await h.run(["-i", path, "-map", "0:v:0", "-f", "framemd5"], "framemd5");
      return hashes.toString().split("\n").filter(line => line.startsWith("0,"));
    };
    const originalFrames = await frameHashes(h.published.get(before.artifact.digest)!, "retained-original");
    const output = h.published.get(after.artifact.digest)!;
    expect(originalFrames).toHaveLength(60);
    expect(await frameHashes(output, "retained-with-music")).toEqual(originalFrames);
    const decoded = await decodeAudio(h, output, "retained-soundtrack");
    expect(rms(decoded, 24000, 48000)).toBeCloseTo(0.0442, 2);
    expect(network).not.toHaveBeenCalled();
  } finally { network.mockRestore(); }
}, 60_000);

it.each([
  { fps: { numerator: 24, denominator: 1 }, frames: 25 },
  { fps: { numerator: 60000, denominator: 1001 }, frames: 60 },
  { fps: { numerator: 1, denominator: 1 }, frames: 2 },
])("exports $fps.numerator/$fps.denominator CFR and preserves the exact timeline audio", async ({ fps, frames }) => {
  const h = await harness(); roots.push(h.root);
  const image = imageBytes([60, 20, 20]);
  const canonical = { numerator: 30000, denominator: 1001 };
  const raw = imagePlan([image], canonical);
  h.values.set(raw.sources[0]!.artifact.digest, image);
  await addAudio(h, raw, 30);
  const document = { ...raw.document, delivery_fps: fps };
  const job = planComposition({ document, sources: raw.sources, output: raw.output });
  expect(job.output_spec).toMatchObject({ fps: canonical, duration_frames: 30 });
  expect(job.clips[0]).toMatchObject({ start_frame: 0, duration_frames: 30 });
  const result = await h.executor.execute(job, context);
  if (result.kind !== "composition-artifact") throw Error("Expected composition");
  expect(result.evidence.video).toMatchObject({ fps, frames });
  expect(result.evidence.decoded_visual?.coverage.total_frames).toBe(frames);
  expect(result.probe.streams.find(stream => stream.codec_type === "video")?.r_frame_rate).toBe(`${fps.numerator}/${fps.denominator}`);
  expect(result.evidence.audio).toMatchObject({
    content_samples: 48048,
    pre_encode_samples: 48048,
    mix_windows: [{ clip_id: "clip_1", start_sample: 0, end_sample: 48048 }],
  });
}, 60_000);

it("resamples the video after overlay timing at the canonical cadence", async () => {
  const h = await harness(); roots.push(h.root);
  const source = imageBytes([240, 0, 0]);
  const raw = imagePlan([source]);
  h.values.set(raw.sources[0]!.artifact.digest, source);
  const overlay = rasterBytes([0, 240, 0], { x: 70, y: 35, width: 20, height: 20 });
  const artifact = artifactRefSchema.parse({ schema_version: 1, id: `art_${"f".repeat(26)}`, task_id: taskId, kind: "image", digest: digest(overlay) });
  h.values.set(artifact.digest, overlay);
  const scenes = [{ ...raw.job.scenes[0]!, layers: [{ kind: "media" }, {
    kind: "raster", id: "flash", artifact, revision: 0, coordinate_space: "output", start_frame: 2, duration_frames: 2,
  }] }];
  const document = { ...raw.document, delivery_fps: { numerator: 60, denominator: 1 } };
  const result = await h.executor.execute(planComposition({ document, sources: raw.sources, output: raw.output, scenes }), context);
  if (result.kind !== "composition-artifact") throw Error("Expected composition");
  const path = join(h.workspace.inputs, "resampled-overlay.mp4");
  await writeFile(path, h.published.get(result.artifact.digest)!);
  const decoded = await h.run(["-i", path, "-an", "-frames:v", "9", "-c:v", "rawvideo", "-pix_fmt", "rgb24", "-f", "rawvideo"], "rgb");
  const greens = Array.from({ length: 9 }, (_, frame) => decoded.bytes[(frame * 160 * 90 + 45 * 160 + 80) * 3 + 1]! > 150);
  expect(greens).toEqual([false, false, false, false, true, true, true, true, false]);
  expect(result.evidence.video.frames).toBe(60);
}, 60_000);

it("records the measured mix in each exact clip window, including deliberate silence", async () => {
  const h = await harness(); roots.push(h.root);
  const bytes = [imageBytes([60, 0, 0]), imageBytes([0, 0, 60])];
  const raw = imagePlan(bytes, { numerator: 30000, denominator: 1001 });
  raw.sources.forEach((source, i) => h.values.set(source.artifact.digest, bytes[i]!));
  await addAudio(h, raw, 30);
  const result = await h.executor.execute(planComposition({ document: raw.document, sources: raw.sources, output: raw.output }), context);
  if (result.kind !== "composition-artifact") throw new Error("Expected composition");
  expect(result.evidence.audio).toMatchObject({
    mix_windows: [
      { clip_id: "clip_1", start_sample: 0, end_sample: 48048, rms: expect.any(Number), peak: expect.any(Number) },
      { clip_id: "clip_2", start_sample: 48048, end_sample: 96096, rms: 0, peak: 0, longest_digital_silence_samples: 48048 },
    ],
  });
  const audible = result.evidence.audio?.mix_windows?.[0];
  expect(audible?.peak).toBeCloseTo(0.0625, 3);
  expect(audible?.rms).toBeCloseTo(0.0442, 3);
  expect(audible?.longest_digital_silence_samples).toBeLessThan(10);
}, 60_000);

it("compensates limiter latency and trims the exact rational source/destination sample phase", async () => {
  const h = await harness(); roots.push(h.root);
  const source = imageBytes([30, 0, 0]); const raw = imagePlan([source], { numerator: 30000, denominator: 1001 });
  h.values.set(raw.sources[0]!.artifact.digest, source);
  const input: CompositionPlanInput = { document: raw.document, sources: raw.sources, output: raw.output };
  await addAudio(h, input, 27);
  const clip = input.document.audio_tracks[0]!.clips[0]!; clip.start_frame = 3; clip.gain = 4;
  input.document.audio_tracks.push({ id: "second", role: "effect", locked: false, clips: [{ ...clip, id: "second_clip" }] });
  const job = planComposition(input);
  expect(job.audio[0]).toMatchObject({ start_sample: 4805, duration_samples: 43243, source_samples: 43244, terminal_adjustment_samples: -1 });
  const result = await h.executor.execute(job, context);
  if (result.kind !== "composition-artifact" || !result.evidence.audio) throw new Error("Expected controlled audio");
  const pcm = h.capturedPcms.get(result.evidence.audio.pre_encode_digest)!;
  expect(pcm.length).toBe(48048 * 8);
  expect(pcm.subarray(0, 4805 * 8).every(byte => byte === 0)).toBe(true);
  expect(Math.abs(pcm.readFloatLE(4806 * 8))).toBeGreaterThan(0.001);
  let peak = 0; for (let offset = 0; offset < pcm.length; offset += 4) peak = Math.max(peak, Math.abs(pcm.readFloatLE(offset)));
  expect(peak).toBeGreaterThan(0.94); expect(peak).toBeLessThanOrEqual(0.95001);
  const decoded = await decodeAudio(h, h.published.get(result.artifact.digest)!, "rational-onset");
  expect(rms(decoded, 7000, 14000)).toBeGreaterThan(0.5);
  expect(rms(decoded, 0, 3500)).toBeLessThan(0.001);
}, 60_000);

it("allows exactly one explicit terminal zero sample after a sufficient finite source interval", async () => {
  const h = await harness(); roots.push(h.root);
  const source = imageBytes([30, 0, 0]); const raw = imagePlan([source], { numerator: 30000, denominator: 1001 });
  h.values.set(raw.sources[0]!.artifact.digest, source);
  const input: CompositionPlanInput = { document: raw.document, sources: raw.sources, output: raw.output };
  await addAudio(h, input, 29); input.document.audio_tracks[0]!.clips[0]!.source_in_frame = 1;
  const job = planComposition(input);
  expect(job.audio[0]).toMatchObject({ start_sample: 0, duration_samples: 46447, source_start_sample: 1602, source_samples: 46446, terminal_adjustment_samples: 1 });
  const result = await h.executor.execute(job, context);
  if (result.kind !== "composition-artifact" || !result.evidence.audio) throw new Error("Expected controlled audio");
  const pcm = h.capturedPcms.get(result.evidence.audio.pre_encode_digest)!;
  expect(rms(pcm, 44000, 46400)).toBeGreaterThan(0.04);
  expect(pcm.subarray(46446 * 8).every(byte => byte === 0)).toBe(true);
}, 60_000);

it("retains the entire 1.75-second narration tail and pads its last partial frame with silence",async()=>{
 const h=await harness();roots.push(h.root);
 const image=imageBytes([30,60,90]),raw:CompositionPlanInput=imagePlan([image]);h.values.set(raw.sources[0]!.artifact.digest,image);
 raw.document.brief.output.duration_frames=60;raw.document.shots[0]!.duration_frames=60;raw.document.timeline.clips[0]!.duration_frames=60;
 const generated=await h.run(["-f","lavfi","-i","sine=frequency=440:sample_rate=48000:duration=1.75","-c:a","pcm_s16le"],"wav"),before=Buffer.from(generated.bytes);
 const artifact=artifactRefSchema.parse({schema_version:1,id:`art_${"n".repeat(26)}`,task_id:taskId,kind:"audio",digest:digest(before)});h.values.set(artifact.digest,before);
 const inspected=await h.executor.execute({kind:"probe",operation:"collect_stable_probe",inspection:"composition",media:artifact},context);
 if(inspected.kind!=="composition-source")throw Error("Expected measured narration");
 expect(inspected.evidence).toMatchObject({kind:"audio",audio:{samples:84000}});
 raw.document.artifacts.push({id:"whole_voice",revision:0,kind:"audio",digest:artifact.digest,content:artifact,dependencies:[]});
 raw.sources.push({original:{id:"whole_voice",revision:0,digest:artifact.digest},artifact,evidence:inspected.evidence});
 raw.document.audio_tracks=[{id:"voice",role:"narration",locked:true,clips:[{id:"voice_clip",artifact:{id:"whole_voice",revision:0},start_frame:0,duration_frames:53,source_in_frame:0,gain:1,narration_binding:{schema_version:1,shot_id:raw.document.shots[0]!.id,parts:["Entire voice."]}}]}];
 const job=planComposition({document:raw.document,sources:raw.sources,output:raw.output});expect(job.audio[0]).toMatchObject({source_samples:84000,duration_samples:84800,terminal_adjustment_samples:800});
 const result=await h.executor.execute(job,context);if(result.kind!=="composition-artifact"||!result.evidence.audio)throw Error("Expected measured composition");
 const pcm=h.capturedPcms.get(result.evidence.audio.pre_encode_digest)!;
 expect(pcm.length).toBe(96000*8);expect(rms(pcm,83500,83999)).toBeGreaterThan(0.01);expect(Math.abs(pcm.readFloatLE(83999*8))).toBeGreaterThan(0.001);
 expect(pcm.subarray(84000*8).every(byte=>byte===0)).toBe(true);
 expect(h.values.get(artifact.digest)).toEqual(before);
 const forged=structuredClone(job);forged.audio[0]!.terminal_adjustment_samples=799;
 await expect(h.executor.execute(forged,context)).rejects.toMatchObject({diagnostic:{code:"MEDIA_INPUT_INVALID"}});
 expect(h.records).toHaveLength(1);
},60_000);

it.each([
 {frames:53,fps:{numerator:30,denominator:1}},
 {frames:257,fps:{numerator:30,denominator:1}},
 {frames:53,fps:{numerator:30000,denominator:1001}},
 {frames:53,fps:{numerator:2100030000,denominator:70071001}},
])("preserves the exact AAC content interval on a nonmillisecond movie clock ($frames frames, $fps)",async({frames,fps})=>{
 const h=await harness();roots.push(h.root);
 const image=imageBytes([30,60,90]),raw:CompositionPlanInput=imagePlan([image],fps);h.values.set(raw.sources[0]!.artifact.digest,image);
 raw.document.brief.output.duration_frames=frames;raw.document.shots[0]!.duration_frames=frames;raw.document.timeline.clips[0]!.duration_frames=frames;
 const sourceSamples=frames===257?410112:84000;
 const generated=await h.run(["-f","lavfi","-i",`sine=frequency=440:sample_rate=48000:duration=${frames===257?"8.544":"1.75"}`,"-c:a","pcm_s16le"],"wav");
 const source=Buffer.from(generated.bytes),artifact=artifactRefSchema.parse({schema_version:1,id:`art_${"n".repeat(26)}`,task_id:taskId,kind:"audio",digest:digest(source)});h.values.set(artifact.digest,source);
 const inspected=await h.executor.execute({kind:"probe",operation:"collect_stable_probe",inspection:"composition",media:artifact},context);
 if(inspected.kind!=="composition-source"||inspected.evidence.kind!=="audio")throw Error("Expected exact narration source");
 expect(inspected.evidence.audio.samples).toBe(sourceSamples);
 raw.document.artifacts.push({id:"whole_voice",revision:0,kind:"audio",digest:artifact.digest,content:artifact,dependencies:[]});
 raw.sources.push({original:{id:"whole_voice",revision:0,digest:artifact.digest},artifact,evidence:inspected.evidence});
 raw.document.audio_tracks=[{id:"voice",role:"narration",locked:true,clips:[{id:"voice_clip",artifact:{id:"whole_voice",revision:0},start_frame:0,duration_frames:frames,source_in_frame:0,gain:1,narration_binding:{schema_version:1,shot_id:raw.document.shots[0]!.id,parts:["Entire voice."]}}]}];
 const result=await h.executor.execute(planComposition({document:raw.document,sources:raw.sources,output:raw.output}),context);
 if(result.kind!=="composition-artifact"||!result.evidence.audio)throw Error("Expected verified AAC composition");
 const samples=compositionSampleBoundary(frames,fps),audio=result.evidence.audio,pcm=h.capturedPcms.get(audio.pre_encode_digest)!;
 expect(result.evidence.video.frames).toBe(frames);
 expect(audio.content_samples).toBe(samples);expect(audio.pre_encode_samples).toBe(samples);
 expect(audio.decoded_samples-audio.terminal_padding_samples).toBe(samples);expect(audio.terminal_padding_samples).toBeGreaterThanOrEqual(0);expect(audio.terminal_padding_samples).toBeLessThan(1024);
 expect(pcm.length).toBe(samples*8);expect(rms(pcm,sourceSamples-1024,sourceSamples)).toBeGreaterThan(0.01);
 expect(pcm.subarray(sourceSamples*8).every(byte=>byte===0)).toBe(true);expect(h.values.get(artifact.digest)).toEqual(source);
},60_000);

it("rejects a valid frame-rate ratio whose exact movie clock exceeds the muxer's integer capacity before reading sources",async()=>{
 const raw=imagePlan([imageBytes([30,60,90])],{numerator:2147483647,denominator:71582788});
 let reads=0;
 const io={context,snapshot:async()=>{reads++;throw Error("Unexpected source read before clock validation");}} as unknown as CompositionIO;
 await expect(executeComposition(raw.job,io,{} as ArtifactStore)).rejects.toMatchObject({code:"LIMIT",affected_ids:[raw.document.id],message:expect.stringContaining("movie clock")});
 expect(reads).toBe(0);
});

it("measures gain-envelope interpolation and endpoint holds in controlled PCM", async () => {
  const h = await harness(); roots.push(h.root);
  const sources = [imageBytes([30, 0, 0]), imageBytes([0, 30, 0])]; const raw = imagePlan(sources);
  raw.sources.forEach((source, i) => h.values.set(source.artifact.digest, sources[i]!));
  const input: CompositionPlanInput = { document: raw.document, sources: raw.sources, output: raw.output };
  await addAudio(h, input);
  input.document.audio_tracks[0]!.clips[0]!.gain_envelope = [{ frame: 12, gain: 0.25 }, { frame: 24, gain: 1 }, { frame: 36, gain: 1 }, { frame: 48, gain: 0.5 }];
  const result = await h.executor.execute(planComposition(input), context);
  if (result.kind !== "composition-artifact" || !result.evidence.audio) throw new Error("Expected controlled audio");
  const pcm = h.capturedPcms.get(result.evidence.audio.pre_encode_digest)!;
  const plateau = rms(pcm, 40000, 56000);
  expect(rms(pcm, 4000, 16000) / plateau).toBeCloseTo(0.25, 2);
  expect(rms(pcm, 81000, 94000) / plateau).toBeCloseTo(0.5, 2);
  expect(rms(pcm, 28000, 29600) / plateau).toBeCloseTo(0.625, 1);
}, 60_000);

async function videoInput(h: Awaited<ReturnType<typeof harness>>, mode: "vfr" | "short" | "frozen") {
  const generated = await h.run(["-f", "lavfi", "-i", mode === "frozen" ? "color=c=red:s=160x90:r=30" : "testsrc2=s=160x90:r=30",
    ...(mode === "vfr" ? ["-vf", "setpts='if(lt(N,10),N,10+2*(N-10))/(30*TB)'", "-fps_mode", "vfr"] : []),
    "-frames:v", mode === "short" ? "12" : "35", "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-video_track_timescale", "30000"], "mp4");
  const raw = imagePlan([imageBytes([20, 30, 40])]);
  const artifact = artifactRefSchema.parse({ ...raw.sources[0]!.artifact, kind: "video", digest: digest(generated.bytes) });
  h.values.set(artifact.digest, generated.bytes);
  const inspected = await h.executor.execute({ kind: "probe", operation: "collect_stable_probe", inspection: "composition", media: artifact }, context);
  if (inspected.kind !== "composition-source" || inspected.evidence.kind !== "video") throw new Error("Expected decoded video evidence");
  raw.document.artifacts[0] = { ...raw.document.artifacts[0]!, kind: "video", content: artifact, digest: artifact.digest };
  raw.document.shots[0]!.visual_motion = { kind: "native_video" };
  raw.document.shots[0]!.visual_requirement = { motion: "required", description: "Visible source movement" };
  raw.sources[0] = { original: { ...raw.sources[0]!.original, digest: artifact.digest }, artifact, evidence: inspected.evidence };
  return { document: raw.document, sources: raw.sources, output: raw.output };
}

function coverBeforeVideoTrack(mp4: Buffer): Buffer {
  function boxes(bytes: Buffer) {
    const result: Array<{ type: string; bytes: Buffer }> = [];
    for (let offset = 0; offset < bytes.length;) {
      const size = bytes.readUInt32BE(offset);
      if (size < 8 || offset + size > bytes.length) throw new Error("Unexpected synthetic MP4 box size");
      result.push({ type: bytes.toString("ascii", offset + 4, offset + 8), bytes: bytes.subarray(offset, offset + size) });
      offset += size;
    }
    return result;
  }
  return Buffer.concat(boxes(mp4).map(box => {
    if (box.type !== "moov") return box.bytes;
    const children = boxes(box.bytes.subarray(8));
    const cover = children.find(child => child.type === "udta");
    if (!cover) throw new Error("The synthetic MP4 cover metadata is missing");
    // FFprobe numbers streams in atom order. Move the cover ahead of trak
    // within moov without changing box lengths or offsets outside moov.
    return Buffer.concat([box.bytes.subarray(0, 8), cover.bytes, ...children.filter(child => child !== cover).map(child => child.bytes)]);
  }));
}

it("renders and verifies motion from the actual video when an attached cover is the first stream", async () => {
  const h = await harness(); roots.push(h.root);
  const cover = await h.run(["-f", "lavfi", "-i", "color=c=yellow:s=64x64", "-frames:v", "1", "-c:v", "mjpeg"], "jpg");
  const container = await h.run(["-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=1.2", "-i", cover.path,
    "-map", "1:v:0", "-map", "0:v:0", "-c:v:0", "copy", "-c:v:1", "libx264", "-disposition:v:0", "attached_pic", "-movflags", "+faststart"], "mp4");
  const bytes = coverBeforeVideoTrack(container.bytes), path = join(h.workspace.inputs, "first-stream-is-cover.mp4");
  await writeFile(path, bytes);
  const probe = await h.runner.run({ executable: "ffprobe", argv: ["-v", "error", "-show_entries", "stream=index,width,height:stream_disposition=attached_pic", "-of", "json", path],
    cwd: h.workspace.work, correlationId: context.correlationId, signal: context.signal, timeoutMs: 15000, logBudgetBytes: 16384 });
  if (!probe.ok) throw new Error("Failed to inspect synthetic covered video");
  expect(JSON.parse(probe.stdout).streams).toEqual([
    { index: 0, width: 64, height: 64, disposition: { attached_pic: 1 } },
    { index: 1, width: 160, height: 90, disposition: { attached_pic: 0 } },
  ]);

  const raw = imagePlan([imageBytes([20, 30, 40])]);
  const artifact = artifactRefSchema.parse({ ...raw.sources[0]!.artifact, kind: "video", digest: digest(bytes) });
  h.values.set(artifact.digest, bytes);
  const inspected = await h.executor.execute({ kind: "probe", operation: "collect_stable_probe", inspection: "composition", media: artifact }, context);
  if (inspected.kind !== "composition-source" || inspected.evidence.kind !== "video") throw new Error("Expected actual video evidence");
  expect(inspected.evidence).toMatchObject({ width: 160, height: 90 });
  expect(inspected.evidence.frames).toHaveLength(36);
  raw.document.artifacts[0] = { ...raw.document.artifacts[0]!, kind: "video", content: artifact, digest: artifact.digest };
  raw.document.shots[0]!.visual_motion = { kind: "native_video" };
  raw.document.shots[0]!.visual_requirement = { motion: "required", description: "Visible source movement" };
  raw.sources[0] = { original: { ...raw.sources[0]!.original, digest: artifact.digest }, artifact, evidence: inspected.evidence };

  const output = await h.executor.execute(planComposition({ document: raw.document, sources: raw.sources, output: raw.output }), context);
  if (output.kind !== "composition-artifact") throw new Error("Expected composition");
  expect(output.evidence.video).toMatchObject({ width: 160, height: 90, frames: 30 });
  expect(output.evidence.motion).toEqual([expect.objectContaining({ moving: true, compared_frames: 30 })]);
}, 60_000);

it("does not admit AAC terminal padding as authored source content", async () => {
  const h = await harness(); roots.push(h.root);
  const generated = await h.run(["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=0.99", "-c:a", "aac"], "m4a");
  const artifact = artifactRefSchema.parse({ schema_version: 1, id: `art_${"a".repeat(26)}`, task_id: taskId, kind: "audio", digest: digest(generated.bytes) });
  h.values.set(artifact.digest, generated.bytes);
  const inspected = await h.executor.execute({ kind: "probe", operation: "collect_stable_probe", inspection: "composition", media: artifact }, context);
  if (inspected.kind !== "composition-source" || inspected.evidence.kind !== "audio") throw new Error("Expected audio evidence");
  expect(inspected.evidence.audio.samples).toBe(47_520);
}, 60_000);

it("normalizes a genuinely varying-PTS source while preserving decoded coverage", async () => {
  const h = await harness(); roots.push(h.root);
  const raw = await videoInput(h, "vfr");
  const evidence = raw.sources[0]!.evidence;
  if (evidence.kind !== "video") throw new Error("Expected video");
  expect(new Set(evidence.frames.map(frame => frame.duration)).size).toBeGreaterThan(1);
  const result = await h.executor.execute(planComposition(raw), context);
  if (result.kind !== "composition-artifact") throw new Error("Expected composition");
  expect(result.evidence.video.frames).toBe(30);
  expect(result.evidence.motion[0]!.moving).toBe(true);
}, 60_000);

it("measures contiguous native trims as one shot while preserving every authored clip", async () => {
  const h = await harness(); roots.push(h.root);
  const raw = await videoInput(h, "vfr");
  raw.document.timeline.clips = Array.from({ length: 30 }, (_, frame) => ({ ...raw.document.timeline.clips[0]!, id: `native_${frame}`, start_frame: frame, source_in_frame: frame, duration_frames: 1 }));
  const result = await h.executor.execute(planComposition(raw), context);
  if (result.kind !== "composition-artifact") throw new Error("Expected composition");
  expect(result.evidence.motion[0]).toMatchObject({ shot_id: "shot_1", compared_frames: 30, moving: true });
  expect(result.evidence.motion[0]!.clip_ids).toHaveLength(30);
  expect(result.evidence.video.frames).toBe(30);
}, 60_000);

it("rejects a short actual source despite forged longer numeric admission evidence", async () => {
  const h = await harness(); roots.push(h.root);
  const raw = await videoInput(h, "short");
  expect(() => planComposition(raw)).toThrow(expect.objectContaining({ code: "SOURCE_RANGE", affected_ids: ["clip_1"] }));
  const source = raw.sources[0]!;
  if (source.evidence.kind !== "video") throw new Error("Expected video");
  source.evidence.frames = Array.from({ length: 35 }, (_, i) => ({ pts: String(i * 1000), duration: "1000" }));
  await expect(h.executor.execute(planComposition(raw), context)).rejects.toMatchObject({ diagnostic: { composition_code: "SOURCE_RANGE", affected_ids: ["clip_1"] } });
  expect(h.records).toHaveLength(0);
}, 60_000);

it("rejects a frozen native video as unmet required movement", async () => {
  const h = await harness(); roots.push(h.root);
  await expect(h.executor.execute(planComposition(await videoInput(h, "frozen")), context))
    .rejects.toMatchObject({ diagnostic: { composition_code: "MOTION_UNFULFILLED", affected_ids: ["clip_1"] } });
  expect(h.records).toHaveLength(0);
}, 60_000);

it("does not count native movement cropped out of the visible media rectangle", async () => {
  const h = await harness(); roots.push(h.root);
  const raw = await videoInput(h, "vfr");
  const generated = await h.run(["-f", "lavfi", "-i", "testsrc2=s=40x90:r=30", "-vf", "pad=160:90:0:0:black", "-frames:v", "35", "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p"], "mp4");
  const artifact = artifactRefSchema.parse({ ...raw.sources[0]!.artifact, digest: digest(generated.bytes) });
  h.values.set(artifact.digest, generated.bytes);
  const inspected = await h.executor.execute({ kind: "probe", operation: "collect_stable_probe", inspection: "composition", media: artifact }, context);
  if (inspected.kind !== "composition-source") throw new Error("Expected source evidence");
  raw.sources[0] = { original: { ...raw.sources[0]!.original, digest: artifact.digest }, artifact, evidence: inspected.evidence };
  raw.document.artifacts[0] = { ...raw.document.artifacts[0]!, kind: "video", digest: artifact.digest, content: artifact };
  const scenes = structuredClone(planComposition(raw).scenes);
  scenes[0]!.media = { rect: { x: 50, y: 0, width: 40, height: 90 }, fit: "cover", position: "center", corner_radius_px: 0 };
  await expect(h.executor.execute(planComposition({ ...raw, scenes }), context)).rejects.toMatchObject({ diagnostic: { composition_code: "MOTION_UNFULFILLED", affected_ids: ["clip_1"] } });
  expect(h.records).toHaveLength(0);
}, 60_000);

async function decodeAudio(h: Awaited<ReturnType<typeof harness>>, bytes: Uint8Array, name: string) {
  const path = join(h.workspace.inputs, `${name}.mp4`); await writeFile(path, bytes);
  return (await h.run(["-i", path, "-map", "0:a:0", "-vn", "-c:a", "pcm_f32le", "-f", "f32le"], "f32")).bytes;
}
function rms(bytes: Uint8Array, start: number, end: number) {
  const pcm = Buffer.from(bytes); let squares = 0;
  for (let sample = start; sample < end; sample++) squares += pcm.readFloatLE(sample * 8) ** 2;
  return Math.sqrt(squares / (end - start));
}

it("preserves explicit mono gain and does not attenuate music when a silent track is added", async () => {
  const h = await harness(); roots.push(h.root);
  const bytes = [imageBytes([60, 0, 0]), imageBytes([0, 0, 60])]; const raw = imagePlan(bytes);
  raw.sources.forEach((source, i) => h.values.set(source.artifact.digest, bytes[i]!));
  const input: CompositionPlanInput = { document: raw.document, sources: raw.sources, output: raw.output }; await addAudio(h, input);
  const first = await h.executor.execute(planComposition(input), context); if (first.kind !== "composition-artifact") throw new Error("Expected composition");
  const pcm = await decodeAudio(h, h.published.get(first.artifact.digest)!, "gain");
  // The generated mono sine has peak 0.125. Gain 0.5 and duplication preserve 0.0625 peak per channel.
  expect(rms(pcm, 24000, 48000)).toBeCloseTo(0.0442, 2);
  input.document.audio_tracks.push({ id: "silent", role: "effect", locked: false, clips: [{ ...input.document.audio_tracks[0]!.clips[0]!, id: "silent_clip", gain: 0 }] });
  input.output = { ...input.output, id: `art_${"y".repeat(26)}` };
  const second = await h.executor.execute(planComposition(input), context); if (second.kind !== "composition-artifact") throw new Error("Expected composition");
  const added = await decodeAudio(h, h.published.get(second.artifact.digest)!, "silent-track");
  expect(Math.abs(rms(added, 24000, 48000) - rms(pcm, 24000, 48000))).toBeLessThan(0.001);
}, 60_000);

it("measures independent fades and scheduled ducking in decoded PCM", async () => {
  const h = await harness(); roots.push(h.root);
  const bytes = [imageBytes([60, 0, 0]), imageBytes([0, 0, 60])]; const raw = imagePlan(bytes);
  raw.sources.forEach((source, i) => h.values.set(source.artifact.digest, bytes[i]!));
  const input: CompositionPlanInput = { document: raw.document, sources: raw.sources, output: raw.output }; await addAudio(h, input);
  const music = input.document.audio_tracks[0]!; music.clips[0]!.fade_in_frames = 6; music.clips[0]!.fade_out_frames = 6;
  input.document.audio_tracks.push({ id: "voice", role: "narration", locked: false, clips: [{ ...music.clips[0]!, id: "voice_clip", start_frame: 10, duration_frames: 40, gain: 0 }] });
  music.ducking = { source_track_ids: ["voice"], ranges: [{ start_frame: 10, duration_frames: 40 }], gain: 0.25, attack_frames: 3, release_frames: 3 };
  const result = await h.executor.execute(planComposition(input), context); if (result.kind !== "composition-artifact") throw new Error("Expected composition");
  const pcm = await decodeAudio(h, h.published.get(result.artifact.digest)!, "ducking");
  const normal = rms(pcm, 11200, 14400);
  expect(rms(pcm, 32000, 48000) / normal).toBeCloseTo(0.25, 1);
  expect(rms(pcm, 0, 1200)).toBeLessThan(normal * 0.2);
  expect(rms(pcm, 94800, 96000)).toBeLessThan(normal * 0.2);
}, 60_000);

// Keep the real graph and native runner; showinfo is an observation-only filter.
async function observeFittedGraph(
  h: Awaited<ReturnType<typeof harness>>, job: ReturnType<typeof planComposition>,
  paths: string | string[], reference: boolean, output: "rgb24" | "rgba", name: string,
) {
  const inputPaths = typeof paths === "string" ? [paths] : paths;
  expect(inputPaths).toHaveLength(job.sources.length);
  const inputs = new Map(job.sources.map((source, index) => [
    source.original.id + "@" + source.original.revision,
    { path: inputPaths[index]!, evidence: source.evidence },
  ] as const));
  const built = compositionGraph(job, inputs, new Map());
  expect(built.inputCount).toBe(job.sources.length);
  expect(built.audioGraph).toBe("");
  let nextClip = 0, firstLabel = "";
  const lines = built.graph.split(";\n").map(line => {
    const prefix = line.match(/^\[\d+:[vV]:0\]/u)?.[0];
    if (!prefix) return line;
    const clipIndex = nextClip++, clip = job.clips[clipIndex]!;
    const label = line.match(/\[(c\d+)\]$/u)?.[1];
    if (!label) throw Error("Expected the actual source media chain");
    if (clipIndex === 0) firstLabel = label;
    const source = inputs.get(clip.source_id)!;
    const fit = fitFilter(job, clip.shot_id);
    // The comparison changes only source chains back to the previous order.
    const chain = reference ? prefix + mediaFilter(job, clip, source.evidence) + "," + fit + "[" + label + "]" : line;
    expect(chain.split(fit)).toHaveLength(2);
    return chain.replace(fit, fit + ",showinfo@fit_probe_" + clipIndex);
  });
  expect(nextClip).toBe(job.clips.length);
  let graph = lines.join(";\n").replace("format=yuv420p[vout]", "format=yuv420p,showinfo@output_probe[vout]");
  let map = "vout";
  if (output === "rgba") {
    expect(job.clips).toHaveLength(1);
    // Final yuv420p is opaque. Tap media AFTER its complete fit+timing chain.
    // Still consume the unchanged complete scene graph, retaining its negotiation.
    const firstEnd = graph.indexOf(";\n"), original = graph.slice(0, firstEnd);
    const suffix = "[" + firstLabel + "]";
    expect(original.endsWith(suffix)).toBe(true);
    graph = original.slice(0, -suffix.length) + "[fit_branch];\n[fit_branch]split=2[" + firstLabel + "][media_probe]" +
      graph.slice(firstEnd) + ";\n[vout]nullsink";
    map = "media_probe";
  }
  const script = join(h.workspace.work, name + ".ffgraph");
  await writeFile(script, graph, { flag: "wx" });
  const candidate = await h.workspace.createCandidate(output === "rgba" ? "rgba" : "rgb");
  const actual = await h.runner.run({
    executable: "ffmpeg",
    argv: ["-hide_banner", "-loglevel", "info", "-y", ...built.argv,
      "-filter_complex_script", script, "-map", "[" + map + "]", "-an",
      "-fps_mode", "passthrough", "-c:v", "rawvideo", "-pix_fmt", output,
      "-f", "rawvideo", candidate.path],
    candidateRoot: candidate.root, candidatePaths: [candidate.path], cwd: h.workspace.work,
    correlationId: context.correlationId, signal: context.signal, timeoutMs: 60_000, logBudgetBytes: 262144,
  });
  if (!actual.ok) throw Error(JSON.stringify(actual.diagnostic));
  const frames = (filter: string) => [...actual.stderr.matchAll(new RegExp(
    "\\[showinfo@" + filter + "[^\\]]*\\]\\s+n:\\s*(\\d+)\\s+pts:\\s*(-?\\d+)", "gu",
  ))].map(match => ({ n: Number(match[1]), pts: Number(match[2]) }));
  const fits = job.clips.map((_, index) => frames("fit_probe_" + index));
  return { bytes: await readFile(candidate.path), fit: fits[0]!, fits, frames: frames("output_probe"), stderr: actual.stderr };
}

const fittedStillCases = [
  { fit: "contain" as const, position: "top" as const },
  { fit: "contain" as const, position: "bottom" as const },
  { fit: "cover" as const, position: "top" as const },
  { fit: "cover" as const, position: "bottom" as const },
].flatMap(geometry => [
  { ...geometry, clock: "30/1", fps: { numerator: 30, denominator: 1 } },
  { ...geometry, clock: "30000/1001", fps: { numerator: 30000, denominator: 1001 } },
]);

it.each(fittedStillCases)(
  "fits a static $fit/$position image once at $clock with identical RGB and alpha",
  async ({ fit, position, fps }) => {
    const h = await harness(); roots.push(h.root);
    // Deliberately asymmetric bands, transparent holes and half-alpha holes.
    // Both fits really scale by 1/2; only contain pads and only cover crops.
    const height = fit === "contain" ? 40 : 160;
    const png = new PNG({ width: 160, height });
    for (let y = 0; y < height; y++) for (let x = 0; x < 160; x++) {
      const hole = fit === "contain" ? y >= 24 && y < 36 : y >= 24 && y < 56 || y >= 104 && y < 136;
      const alpha = hole && x >= 64 && x < 96 ? (x < 80 ? 0 : 128) : 255;
      png.data.set(y < height / 2 ? [240, 0, 0, alpha] : [0, 0, 240, alpha], (y * 160 + x) * 4);
    }
    const bytes = PNG.sync.write(png), raw = imagePlan([bytes], fps);
    const scene = {
      shot_id: "shot_1", background: "#005000",
      media: { rect: { x: 40, y: 20, width: 80, height: 40 }, fit, position, corner_radius_px: 8 },
      layers: [{ kind: "media" as const }],
    };
    const job = planComposition({ document: raw.document, sources: raw.sources, output: raw.output, scenes: [scene] });
    const inputPath = join(h.workspace.inputs, "fitted-source.png");
    await writeFile(inputPath, bytes);
    const actual = await observeFittedGraph(h, job, inputPath, false, "rgb24", "actual-rgb");
    // Causal RED: the old graph actually runs the whole fit/geq chain 30 times.
    expect(actual.fit.map(frame => frame.n)).toEqual([0]);
    expect(actual.frames).toEqual(Array.from({ length: 30 }, (_, n) => ({ n, pts: n })));
    const clock = actual.stderr.split("\n").find(line => line.includes("showinfo@output_probe") && line.includes("config in time_base:"));
    expect(clock).toMatch(new RegExp("time_base:\\s*" + fps.denominator + "/" + fps.numerator + "(?:,|\\s)"));
    expect(actual.bytes.length).toBe(30 * 160 * 90 * 3);

    const reference = await observeFittedGraph(h, job, inputPath, true, "rgb24", "reference-rgb");
    expect(reference.fit.map(frame => frame.n)).toEqual(Array.from({ length: 30 }, (_, n) => n));
    expect(reference.frames).toEqual(actual.frames);
    expect(actual.bytes.equals(reference.bytes)).toBe(true);
    const alpha = await observeFittedGraph(h, job, inputPath, false, "rgba", "actual-rgba");
    const oldAlpha = await observeFittedGraph(h, job, inputPath, true, "rgba", "reference-rgba");
    expect(alpha.fit).toHaveLength(1);
    expect(oldAlpha.fit).toHaveLength(30);
    expect(alpha.bytes.length).toBe(30 * 80 * 40 * 4);
    expect(alpha.bytes.equals(oldAlpha.bytes)).toBe(true);

    const rgba = (frame: number, x: number, y: number) =>
      [...alpha.bytes.subarray((frame * 80 * 40 + y * 80 + x) * 4, (frame * 80 * 40 + y * 80 + x) * 4 + 4)];
    const rgb = (frame: number, x: number, y: number) =>
      [...actual.bytes.subarray((frame * 160 * 90 + y * 160 + x) * 3, (frame * 160 * 90 + y * 160 + x) * 3 + 3)];
    const yOffset = fit === "contain" && position === "bottom" ? 20 : 0;
    const holeY = fit === "contain" ? yOffset + 15 : 20;
    const color = fit === "cover" && position === "top" ? [240, 0, 0] : [0, 0, 240];
    for (const frame of [0, 29]) {
      expect(rgba(frame, 34, holeY)[3]).toBe(0);
      // Bicubic/format quantization may round half alpha by one; old/new bytes must still match exactly.
      expect(Math.abs(rgba(frame, 44, holeY)[3]! - 128)).toBeLessThanOrEqual(1);
      expect(rgba(frame, 60, holeY)).toEqual([...color, 255]);
      const roundedY = fit === "contain" && position === "bottom" ? 39 : 0;
      expect(rgba(frame, 0, roundedY)[3]).toBe(0);
      expect(rgba(frame, 8, roundedY)[3]).toBe(255);
      if (fit === "contain") {
        expect(rgba(frame, 60, position === "top" ? 35 : 5)[3]).toBe(0);
        expect(rgba(frame, 60, yOffset + 5)).toEqual([240, 0, 0, 255]);
        expect(rgba(frame, 60, yOffset + 15)).toEqual([0, 0, 240, 255]);
      }
      for (const [channel, expected] of [0, 80, 0].entries()) {
        expect(Math.abs(rgb(frame, 40 + 34, 20 + holeY)[channel]! - expected)).toBeLessThan(8);
      }
      const mixed = color.map((value, channel) => Math.round(value * 128 / 255 + [0, 80, 0][channel]! * 127 / 255));
      for (let channel = 0; channel < 3; channel++) {
        expect(Math.abs(rgb(frame, 40 + 44, 20 + holeY)[channel]! - mixed[channel]!)).toBeLessThan(8);
      }
    }
    for (let frame = 1; frame < 30; frame++) {
      expect(alpha.bytes.subarray(frame * 80 * 40 * 4, (frame + 1) * 80 * 40 * 4)
        .equals(alpha.bytes.subarray(0, 80 * 40 * 4))).toBe(true);
    }
  }, 60_000,
);

it.each(["image_pan_zoom", "video"] as const)(
  "retains per-frame fit for actual %s input",
  async kind => {
    const h = await harness(); roots.push(h.root);
    const bytes = imageBytes([25, 45, 60], 192, 96, true), raw = imagePlan([bytes]);
    let inputPath = join(h.workspace.inputs, "moving-source.png");
    if (kind === "image_pan_zoom") {
      await writeFile(inputPath, bytes);
      raw.document.shots[0]!.visual_requirement = { motion: "required", description: "Move across the marker" };
      raw.document.shots[0]!.visual_motion = {
        kind: "image_pan_zoom", interpolation: "linear",
        from: { center_x: 0.5, center_y: 0.5, zoom: 1 }, to: { center_x: 0.65, center_y: 0.5, zoom: 2 },
      };
    } else {
      const generated = await h.run([
        "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30", "-frames:v", "40",
        "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p",
      ], "mp4");
      inputPath = generated.path;
      const artifact = artifactRefSchema.parse({ ...raw.sources[0]!.artifact, kind: "video", digest: digest(generated.bytes) });
      h.values.set(artifact.digest, generated.bytes);
      const inspected = await h.executor.execute({ kind: "probe", operation: "collect_stable_probe", inspection: "composition", media: artifact }, context);
      if (inspected.kind !== "composition-source") throw Error("Expected actual video evidence");
      raw.document.artifacts[0] = { ...raw.document.artifacts[0]!, kind: "video", content: artifact, digest: artifact.digest };
      raw.sources[0] = { original: { ...raw.sources[0]!.original, digest: artifact.digest }, artifact, evidence: inspected.evidence };
      raw.document.timeline.clips[0]!.source_in_frame = 4;
      raw.document.shots[0]!.visual_motion = { kind: "native_video" };
    }
    const job = planComposition({ document: raw.document, sources: raw.sources, output: raw.output });
    const actual = await observeFittedGraph(h, job, inputPath, false, "rgb24", "moving-actual");
    const reference = await observeFittedGraph(h, job, inputPath, true, "rgb24", "moving-reference");
    expect(actual.fit.map(frame => frame.n)).toEqual(Array.from({ length: 30 }, (_, n) => n));
    expect(actual.frames).toEqual(Array.from({ length: 30 }, (_, n) => ({ n, pts: n })));
    expect(actual.bytes.length).toBe(30 * 160 * 90 * 3);
    expect(actual.bytes.equals(reference.bytes)).toBe(true);
    expect(actual.bytes.subarray(0, 160 * 90 * 3).equals(actual.bytes.subarray(29 * 160 * 90 * 3))).toBe(false);
  }, 60_000,
);


function pngWithNonSquarePixels(bytes: Buffer): Buffer {
  expect(bytes.subarray(12, 16).toString("ascii")).toBe("IHDR");
  const payload = Buffer.alloc(13);
  payload.write("pHYs", 0, "ascii");
  payload.writeUInt32BE(4, 4); payload.writeUInt32BE(3, 8); payload[12] = 0;
  let crc = 0xffffffff;
  for (const byte of payload) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  const chunk = Buffer.alloc(21);
  chunk.writeUInt32BE(9, 0); payload.copy(chunk, 4); chunk.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 17);
  return Buffer.concat([bytes.subarray(0, 33), chunk, bytes.subarray(33)]);
}

// Independent pre-optimization single-scene oracle: background and every ordered
// plane are evaluated on the original frame clock, before split/trim/concat.
function originalSingleSceneGraph(job: ReturnType<typeof planComposition>) {
  const clip = job.clips[0]!, source = job.sources[0]!, scene = job.scenes[0]!;
  const total = clip.duration_frames + clip.before_frames + clip.after_frames;
  const fps = `${job.output_spec.fps.numerator}/${job.output_spec.fps.denominator}`;
  const tb = `${job.output_spec.fps.denominator}/${job.output_spec.fps.numerator}`;
  const rasterIndexes = new Map(scene.layers.filter(plane => plane.kind === "raster").map((plane, index) => [plane.id, index + 1]));
  const graph = [
    `[0:v:0]setsar=1,${fitFilter(job, clip.shot_id)},${mediaFilter(job, clip, source.evidence)}[old_media]`,
    `color=c=${scene.background}:s=${job.output_spec.width}x${job.output_spec.height}:r=${fps},trim=end_frame=${total},format=rgba,settb=expr=${tb},setpts=N[old_background]`,
  ];
  let current = "old_background", serial = 0;
  for (const plane of scene.layers) {
    if (plane.kind === "raster" && plane.coordinate_space === "output") continue;
    const next = `old_plane_${serial++}`;
    if (plane.kind === "media") graph.push(`[${current}][old_media]overlay=x=${scene.media.rect.x}:y=${scene.media.rect.y}:format=auto:shortest=1[${next}]`);
    else if (plane.kind === "raster") {
      const clock = `${clip.shot_prefix_frames}+min(${clip.duration_frames - 1},max(0,n-${clip.before_frames}))`;
      graph.push(`[${current}][${rasterIndexes.get(plane.id)}:v:0]overlay=x=0:y=0:format=auto:enable='gte(${clock},${plane.start_frame})*lt(${clock},${plane.start_frame + plane.duration_frames})'[${next}]`);
    }
    current = next;
  }
  graph.push(`[${current}]split=1[old_copy]`);
  graph.push(`[old_copy]trim=start_frame=0:end_frame=${total},setpts=PTS-STARTPTS[old_segment]`);
  graph.push(`[old_segment]concat=n=1:v=1:a=0,settb=expr=${tb},setpts=N[old_joined]`);
  current = "old_joined";
  for (const plane of scene.layers) {
    if (plane.kind !== "raster" || plane.coordinate_space !== "output") continue;
    const next = `old_output_${serial++}`;
    graph.push(`[${current}][${rasterIndexes.get(plane.id)}:v:0]overlay=x=0:y=0:format=auto:enable='gte(n,${plane.start_frame})*lt(n,${plane.start_frame + plane.duration_frames})'[${next}]`);
    current = next;
  }
  graph.push(`[${current}]format=yuv420p[vout]`);
  return graph.join(";\n");
}

async function observeWholeScene(
  h: Awaited<ReturnType<typeof harness>>, graph: string, argv: string[],
  output: "rgb24" | "rgba" | "yuv420p", name: string,
) {
  const lines = graph.split(";\n");
  const split = lines.findIndex(line => line.includes("split=1"));
  expect(split).toBeGreaterThan(0);
  const local = lines.slice(0, split).findLastIndex(line => line.includes("overlay="));
  expect(local).toBeGreaterThan(0);
  lines[local] = lines[local]!.replace(/(\[[\w]+\])$/u, ",showinfo@scene_work$1");
  let map = "vout";
  if (output === "rgba") {
    // Tap the COMPLETE scene after its original timing chain, retaining the
    // unchanged final graph for format negotiation and output-overlay consumption.
    lines[split] = lines[split]!.replace("split=1", "split=2") + "[scene_rgba]";
    lines.push("[scene_rgba]showinfo@final_clock[scene_rgba_clock]", "[vout]nullsink"); map = "scene_rgba_clock";
  } else lines[lines.length - 1] = lines.at(-1)!.replace("[vout]", ",showinfo@final_clock[vout]");
  const script = join(h.workspace.work, name + ".ffgraph"), candidate = await h.workspace.createCandidate("raw");
  await writeFile(script, lines.join(";\n"), { flag: "wx" });
  const result = await h.runner.run({ executable: "ffmpeg", argv: ["-hide_banner", "-loglevel", "info", "-y", ...argv,
    "-filter_complex_script", script, "-map", `[${map}]`, "-an", "-fps_mode", "passthrough", "-c:v", "rawvideo", "-pix_fmt", output, "-f", "rawvideo", candidate.path],
    candidateRoot: candidate.root, candidatePaths: [candidate.path], cwd: h.workspace.work,
    correlationId: context.correlationId, signal: context.signal, timeoutMs: 60_000, logBudgetBytes: 262144 });
  if (!result.ok) throw Error(JSON.stringify(result.diagnostic));
  const frames = (filter: string) => [...result.stderr.matchAll(new RegExp("\\[showinfo@" + filter + "[^\\]]*\\]\\s+n:\\s*(\\d+)\\s+pts:\\s*(-?\\d+)", "gu"))]
    .map(match => ({ n: Number(match[1]), pts: Number(match[2]) }));
  return { bytes: await readFile(candidate.path), scene: frames("scene_work"), frames: frames("final_clock"), stderr: result.stderr };
}

it.each([
  { fps: { numerator: 30, denominator: 1 }, partial: false, fit: "contain" as const, mediaFirst: false },
  { fps: { numerator: 30000, denominator: 1001 }, partial: false, fit: "contain" as const, mediaFirst: false },
  { fps: { numerator: 30, denominator: 1 }, partial: true, fit: "contain" as const, mediaFirst: false },
  { fps: { numerator: 30000, denominator: 1001 }, partial: true, fit: "contain" as const, mediaFirst: false },
  { fps: { numerator: 30, denominator: 1 }, partial: false, fit: "cover" as const, mediaFirst: true },
  { fps: { numerator: 30000, denominator: 1001 }, partial: false, fit: "cover" as const, mediaFirst: true },
])("composes an invariant scene once while retaining exact timed-plane pixels ($fps, partial=$partial, fit=$fit, mediaFirst=$mediaFirst)", async ({ fps, partial, fit, mediaFirst }) => {
  const h = await harness(); roots.push(h.root);
  const png = new PNG({ width: 161, height: 43 });
  for (let y = 0; y < 43; y++) for (let x = 0; x < 161; x++) {
    png.data.set([x < 80 ? 240 : 20, y < 20 ? 30 : 160, 40, x >= 35 && x < 80 ? (x < 55 ? 0 : 128) : 255], (y * 161 + x) * 4);
  }
  const sourceBytes = pngWithNonSquarePixels(PNG.sync.write(png)), raw = imagePlan([sourceBytes], fps);
  const sourcePath = join(h.workspace.inputs, "scene-source.png"); await writeFile(sourcePath, sourceBytes);
  const probe = await h.runner.run({ executable: "ffprobe", argv: ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=sample_aspect_ratio", "-of", "json", sourcePath],
    cwd: h.workspace.work, correlationId: context.correlationId, signal: context.signal, timeoutMs: 60_000, logBudgetBytes: 262144 });
  if (!probe.ok) throw Error(JSON.stringify(probe.diagnostic));
  expect(JSON.parse(probe.stdout).streams).toEqual([{ sample_aspect_ratio: "4:3" }]);
  const rasterPaths = new Map<string, string>();
  const plane = async (id: string, color: [number, number, number], rect: { x: number; y: number; width: number; height: number }, alpha: number, coordinate_space: "scene" | "output", start_frame: number, duration_frames: number) => {
    const raster = PNG.sync.read(Buffer.from(rasterBytes(color, rect)));
    for (let offset = 3; offset < raster.data.length; offset += 4) if (raster.data[offset]) raster.data[offset] = alpha;
    const bytes = PNG.sync.write(raster), path = join(h.workspace.inputs, id + ".png");
    await writeFile(path, bytes); rasterPaths.set(id, path);
    return { kind: "raster" as const, id, revision: 0, coordinate_space, start_frame, duration_frames,
      artifact: artifactRefSchema.parse({ schema_version: 1, id: `art_${id.repeat(26)}`, task_id: taskId, kind: "image", digest: digest(bytes) }) };
  };
  const under = await plane("u", [0, 0, 240], { x: 7, y: 9, width: 75, height: 12 }, 128, "scene", 0, 30);
  const caption = await plane("c", [240, 240, 0], { x: 28, y: 62, width: 90, height: 16 }, 160, "scene", partial ? 7 : 0, partial ? 10 : 30);
  const flash = await plane("f", [0, 240, 0], { x: 70, y: 35, width: 20, height: 20 }, 255, "output", 2, 2);
  const job = planComposition({ document: raw.document, sources: raw.sources, output: raw.output, scenes: [{ shot_id: "shot_1", background: "#005000",
    media: { rect: { x: 33, y: 13, width: 93, height: 57 }, fit, position: "top", corner_radius_px: 9 },
    layers: mediaFirst ? [{ kind: "media" }, under, caption, flash] : [under, { kind: "media" }, caption, flash] }] });
  const source = job.sources[0]!, built = compositionGraph(job, new Map([[source.original.id + "@" + source.original.revision, { path: sourcePath, evidence: source.evidence }]]), rasterPaths);
  const originalArgv = ["-i", sourcePath, ...[...rasterPaths.values()].flatMap(path => ["-i", path])];
  expect(built.argv).toEqual(originalArgv);
  for (const output of ["rgb24", "rgba", "yuv420p"] as const) {
    const actual = await observeWholeScene(h, built.graph, built.argv, output, "actual-" + output);
    const reference = await observeWholeScene(h, originalSingleSceneGraph(job), originalArgv, output, "original-" + output);
    expect(actual.bytes.equals(reference.bytes)).toBe(true);
    expect(reference.scene.map(frame => frame.n)).toEqual(Array.from({ length: 30 }, (_, n) => n));
    expect(actual.scene.map(frame => frame.n)).toEqual(partial ? Array.from({ length: 30 }, (_, n) => n) : [0]);
    const bytesPerFrame = output === "rgba" ? 160 * 90 * 4 : output === "rgb24" ? 160 * 90 * 3 : 160 * 90 * 3 / 2;
    expect(actual.bytes.length).toBe(30 * bytesPerFrame);
    expect(actual.frames).toEqual(Array.from({ length: 30 }, (_, n) => ({ n, pts: n })));
    expect(actual.frames).toEqual(reference.frames);
    for (const observed of [actual, reference]) {
      expect(observed.stderr.split("\n").find(line => line.includes("showinfo@final_clock") && line.includes("config in time_base:")))
        .toMatch(new RegExp("time_base:\\s*" + fps.denominator + "/" + fps.numerator + "(?:,|\\s)"));
      const frameLines = observed.stderr.split("\n").filter(line => line.includes("showinfo@final_clock") && line.includes(" n:"));
      expect(frameLines).toHaveLength(30);
      for (const line of frameLines) expect(line).toMatch(/\bsar:1\/1\b/u);
    }
    if (output === "rgb24") {
      const pixel = (frame: number, x: number, y: number) => [...actual.bytes.subarray((frame * 160 * 90 + y * 160 + x) * 3, (frame * 160 * 90 + y * 160 + x) * 3 + 3)];
      for (const frame of [2, 3]) expect(pixel(frame, 80, 40)[1]).toBeGreaterThan(220);
      expect(pixel(1, 80, 40)).not.toEqual(pixel(2, 80, 40)); expect(pixel(4, 80, 40)).toEqual(pixel(1, 80, 40));
      if (partial) { expect(pixel(6, 60, 68)).not.toEqual(pixel(7, 60, 68)); expect(pixel(17, 60, 68)).toEqual(pixel(6, 60, 68)); }
    }
  }
}, 60_000);

it("preserves real non-square SAR, fractional scaling, alpha and odd transition seams", async () => {
  const h = await harness(); roots.push(h.root);
  const fps = { numerator: 30000, denominator: 1001 };
  const bytes = [43, 159].map((height, index) => {
    const png = new PNG({ width: 161, height });
    for (let y = 0; y < height; y++) for (let x = 0; x < 161; x++) {
      const hole = x >= 20 && x < 60 && y >= 8 && y < height - 8;
      const alpha = hole ? (x < 40 ? 0 : 128) : 255;
      png.data.set(index === 0 ? [240, 0, 0, alpha] : [0, 0, 240, alpha], (y * 161 + x) * 4);
    }
    return pngWithNonSquarePixels(PNG.sync.write(png));
  });
  const paths: string[] = [];
  for (const [index, source] of bytes.entries()) {
    const path = join(h.workspace.inputs, "non-square-" + index + ".png");
    await writeFile(path, source); paths.push(path);
    const probe = await h.runner.run({
      executable: "ffprobe", argv: ["-v", "error", "-select_streams", "v:0",
        "-show_entries", "stream=sample_aspect_ratio", "-of", "json", path],
      cwd: h.workspace.work, correlationId: context.correlationId, signal: context.signal,
      timeoutMs: 60_000, logBudgetBytes: 262144,
    });
    if (!probe.ok) throw Error(JSON.stringify(probe.diagnostic));
    // Prove that the actual decoder sees non-1 SAR; no synthetic evidence substitutes.
    expect(JSON.parse(probe.stdout).streams).toEqual([{ sample_aspect_ratio: "4:3" }]);
  }
  const raw = imagePlan(bytes, fps);
  raw.document.timeline.transitions = [{
    id: "sar_fade", kind: "crossfade", left_clip_id: "clip_1", right_clip_id: "clip_2", duration_frames: 5,
  }];
  const scenes = raw.document.shots.map((shot, index) => ({
    shot_id: shot.id, background: "#005000",
    media: {
      rect: { x: 33, y: 13, width: 93, height: 57 },
      fit: index === 0 ? "contain" as const : "cover" as const,
      position: index === 0 ? "top" as const : "bottom" as const, corner_radius_px: 9,
    },
    layers: [{ kind: "media" as const }],
  }));
  const job = planComposition({ document: raw.document, sources: raw.sources, output: raw.output, scenes });
  expect(job.clips.map(clip => [clip.before_frames, clip.after_frames])).toEqual([[0, 3], [2, 0]]);
  const actual = await observeFittedGraph(h, job, paths, false, "rgb24", "sar-actual");
  const reference = await observeFittedGraph(h, job, paths, true, "rgb24", "sar-reference");
  expect(actual.fits.map(frames => frames.map(frame => frame.n))).toEqual([[0], [0]]);
  expect(reference.fits.map(frames => frames.length)).toEqual([33, 32]);
  expect(actual.frames).toEqual(Array.from({ length: 60 }, (_, n) => ({ n, pts: n })));
  expect(reference.frames).toEqual(actual.frames);
  expect(actual.stderr.split("\n").find(line => line.includes("showinfo@output_probe") && line.includes("config in time_base:")))
    .toMatch(/time_base:\s*1001\/30000(?:,|\s)/u);
  expect(actual.bytes.length).toBe(60 * 160 * 90 * 3);
  // Compare the complete final background-overlay pixels, not intermediate SAR tags.
  expect(actual.bytes.equals(reference.bytes)).toBe(true);
  for (const [offset, incoming] of [0, 0, 0.2, 0.4, 0.6, 0.8, 1].entries()) {
    const pixel = ((27 + offset) * 160 * 90 + 25 * 160 + 100) * 3;
    expect(Math.abs(actual.bytes[pixel]! - 240 * (1 - incoming))).toBeLessThan(8);
    expect(Math.abs(actual.bytes[pixel + 2]! - 240 * incoming)).toBeLessThan(8);
  }
  for (const [index, source] of bytes.entries()) {
    const one = imagePlan([source], fps);
    const single = planComposition({
      document: one.document, sources: one.sources, output: one.output,
      scenes: [{ ...scenes[index]!, shot_id: "shot_1" }],
    });
    const alpha = await observeFittedGraph(h, single, paths[index]!, false, "rgba", "sar-alpha-" + index);
    const oldAlpha = await observeFittedGraph(h, single, paths[index]!, true, "rgba", "sar-alpha-reference-" + index);
    expect(alpha.fit).toHaveLength(1); expect(oldAlpha.fit).toHaveLength(30);
    expect(alpha.bytes.length).toBe(30 * 93 * 57 * 4);
    expect(alpha.bytes.equals(oldAlpha.bytes)).toBe(true);
    const alphas = Array.from({ length: 93 * 57 }, (_, pixel) => alpha.bytes[pixel * 4 + 3]!);
    expect(alphas[0]).toBe(0);
    expect(alphas).toContain(255);
    expect(alphas.some(value => value > 0 && value < 255)).toBe(true);
  }
}, 60_000);

it("places exact canonical dialogue between sample boundaries without frame padding",async()=>{
 const h=await harness();roots.push(h.root);
 const image=imageBytes([30,60,90]),raw:CompositionPlanInput=imagePlan([image]);h.values.set(raw.sources[0]!.artifact.digest,image);
 raw.document.brief.output.duration_frames=60;raw.document.shots[0]!.duration_frames=60;raw.document.timeline.clips[0]!.duration_frames=60;
 const generated=await h.run(["-f","lavfi","-i","sine=frequency=440:sample_rate=48000:duration=1.75","-c:a","pcm_s16le"],"wav");
 const artifact=artifactRefSchema.parse({schema_version:1,id:`art_${"n".repeat(26)}`,task_id:taskId,kind:"audio",digest:digest(generated.bytes)});h.values.set(artifact.digest,generated.bytes);
 const inspected=await h.executor.execute({kind:"probe",operation:"collect_stable_probe",inspection:"composition",media:artifact},context);
 if(inspected.kind!=="composition-source")throw Error("Expected canonical source");
 raw.document.artifacts.push({id:"canonical",revision:0,kind:"audio",digest:artifact.digest,content:artifact,dependencies:[]});raw.sources.push({original:{id:"canonical",revision:0,digest:artifact.digest},artifact,evidence:inspected.evidence});
 raw.document.audio_tracks=[{id:"dialogue",role:"dialogue",locked:true,clips:[{id:"line_A",artifact:{id:"canonical",revision:0},start_frame:1,duration_frames:53,source_in_frame:0,gain:1,dialogue_binding:{schema_version:1,utterance_id:"A",role_id:"role_A",binding_digest:"b".repeat(64)},sample_timing:{sample_rate:48000,start_sample:1601,duration_samples:84000,source_in_sample:0}}]}];
 const result=await h.executor.execute(planComposition({document:raw.document,sources:raw.sources,output:raw.output}),context);if(result.kind!=="composition-artifact"||!result.evidence.audio)throw Error("Expected composition");
 const pcm=h.capturedPcms.get(result.evidence.audio.pre_encode_digest)!;
 expect(pcm.subarray(0,1601*8).every(byte=>byte===0)).toBe(true);
 expect(rms(pcm,1700,2000)).toBeGreaterThan(0.01);
 expect(rms(pcm,85100,85600)).toBeGreaterThan(0.01);
 expect(pcm.subarray(85601*8).every(byte=>byte===0)).toBe(true);
},60000);

it("inspects every output frame within the supervisor log budget and retains the shorter source limit", async () => {
  const clock = Array.from({length:7200}, (_, i) => ({pts:String(i*3003),duration:"3003"}));
  const io = {context,workspace:{work:"work"},runner:{run:async (request:{argv:string[];logBudgetBytes:number})=>{
    const compact=request.argv.includes("compact=p=0:nk=1");
    const rows=clock.map(frame=>compact ? `${frame.pts}|${frame.duration}` : `best_effort_timestamp=${frame.pts}|duration=${frame.duration}`);
    return {ok:true,stdout:rows.join("\n").slice(-request.logBudgetBytes)};
  }}} as unknown as CompositionIO;
  await expect(compositionInspection.inspectFrameClock(io,"master","v:0",7200)).resolves.toEqual(clock);
  await expect(compositionInspection.inspectFrameClock(io,"source","v:0")).rejects.toMatchObject({code:"SOURCE_TIMING"});
});

it("renders precision edits on the exact requested frames and refuses an overrun before export", async () => {
  const h=await harness(); roots.push(h.root);
  const bytes=[imageBytes([0,0,240]),imageBytes([0,0,0]),imageBytes([0,240,0])];
  const raw=imagePlan(bytes);
  const generated=await h.run(["-f","lavfi","-i","nullsrc=s=160x90:r=30,format=rgb24,geq=r='N*5':g=0:b=0","-frames:v","45","-an","-c:v","libx264","-pix_fmt","yuv420p"],"mp4");
  const artifact=artifactRefSchema.parse({...raw.sources[1]!.artifact,kind:"video",digest:digest(generated.bytes)});
  h.values.set(artifact.digest,generated.bytes);
  h.values.set(raw.sources[0]!.artifact.digest,bytes[0]!);
  h.values.set(raw.sources[2]!.artifact.digest,bytes[2]!);
  const inspected=await h.executor.execute({kind:"probe",operation:"collect_stable_probe",inspection:"composition",media:artifact},context);
  if(inspected.kind!=="composition-source")throw Error("Expected source evidence");
  raw.document.artifacts[1]={...raw.document.artifacts[1]!,kind:"video",content:artifact,digest:artifact.digest};
  raw.sources[1]={original:{...raw.sources[1]!.original,digest:artifact.digest},artifact,evidence:inspected.evidence};
  raw.document.shots[1]!.visual_motion={kind:"native_video"};
  const slip=applyCreationEdit(raw.document,{type:"slip_visual_clip",expected_revision:0,clip_id:"clip_2",delta_frames:10});
  const slide=applyCreationEdit(slip,{type:"slide_visual_clip",expected_revision:1,left_clip_id:"clip_1",clip_id:"clip_2",right_clip_id:"clip_3",delta_frames:3});
  const document=applyCreationEdit(slide,{type:"roll_visual_cut",expected_revision:2,left_clip_id:"clip_1",right_clip_id:"clip_2",delta_frames:-2});
  const plan=(work:typeof document)=>planComposition({document:work,sources:raw.sources,output:raw.output});
  expect(()=>plan(applyCreationEdit(document,{type:"slip_visual_clip",expected_revision:3,clip_id:"clip_2",delta_frames:6})))
    .toThrow(expect.objectContaining({code:"SOURCE_RANGE",affected_ids:["clip_2"]}));
  expect(h.records).toHaveLength(0);
  const result=await h.executor.execute(plan(document),context);
  if(result.kind!=="composition-artifact")throw Error("Expected composition");
  const path=join(h.workspace.inputs,"precision.mp4");
  await writeFile(path,h.published.get(result.artifact.digest)!);
  const decoded=await h.run(["-i",path,"-an","-c:v","rawvideo","-pix_fmt","rgb24","-f","rawvideo"],"rgb");
  expect(decoded.bytes.length).toBe(90*160*90*3);
  for(const [frame,rgb] of [[30,[0,0,240]],[31,[40,0,0]],[62,[195,0,0]],[63,[0,240,0]]] as const){
    const offset=(frame*160*90+45*160+80)*3;
    for(let channel=0;channel<3;channel++)expect(Math.abs(decoded.bytes[offset+channel]!-rgb[channel]!)).toBeLessThan(9);
  }
},60_000);
