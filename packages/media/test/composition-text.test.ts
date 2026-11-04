import {freshOutputRoot} from "../../../tests/support/invocation-output.js";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PNG } from "pngjs";
import { afterEach, expect, it } from "vitest";
import { artifactRefSchema, resourceRefSchema, templateBundleRefSchema, shotPerformanceSchema, type ResourceRevisionRef } from "@onepix/domain";
import { compositionSceneSchema, compositionTextMeasurementSchema, historicalCompositionTextMeasurementV1Schema, planComposition, renderTextMeasurementSchema, type CompositionScene } from "../src/index.js";
import { context, digest, harness, imageBytes, imagePlan } from "./composition-fixture.js";

interface Capture {
  file: string; digest: string; original_render_task_id: string; shot_id: string; style: ResourceRevisionRef;
  output: { width: number; height: number }; renderer: { electron: string };
  request_id: string; correlation_id: string; observed_measurement_bytes: string; observed_measurement_digest: string;
  resolved_scene: { background: string; media: CompositionScene["media"]; layers: { kind: "media" | "text"; role?: "title" | "caption" }[];
    text_planes?: { role: "title" | "caption"; font_digests: string[]; safe_area: { x: number; y: number; width: number; height: number } }[];
    plane?: { role: "title" | "caption"; font_digests: string[]; safe_area: { x: number; y: number; width: number; height: number } } };
}
const directory = new URL("./fixtures/composition-style/", import.meta.url);
const captures = (JSON.parse(await readFile(new URL("fixture.json", directory), "utf8")) as { renders: Capture[] }).renders;
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

async function actualTextInput(capture: Capture) {
  const h = await harness(capture.original_render_task_id); roots.push(h.root);
  const png = await readFile(new URL(capture.file, directory));
  expect(digest(png)).toBe(capture.digest);
  expect(digest(new TextEncoder().encode(capture.observed_measurement_bytes))).toBe(capture.observed_measurement_digest);
  const observed = renderTextMeasurementSchema.parse(JSON.parse(capture.observed_measurement_bytes));
  expect(observed).toMatchObject({ visible: true, overflow: false, font: { ready: true } });
  const sourceBytes = imageBytes([25, 45, 60], 192, 96, true); const raw = imagePlan([sourceBytes]);
  raw.document.id = `actual_style_${capture.output.width}x${capture.output.height}`;
  raw.document.brief.title = observed.field === "title" ? observed.content : "";
  if(observed.field==="title")raw.document.shots[0]!.recipe={schema_version:1,policy:"caption-recipe-v1",bundle:templateBundleRefSchema.parse({id:"onepix.1080x1920.video-default",version:"1.0.0",digest:"a".repeat(64)}),parameters:{title:observed.content},title:observed.content,layout:{id:"fixture",description:"Explicit measured title",layers:["media","title"],regions:{media:{x:0,y:0,width:1,height:1},title:{x:0.1,y:0.1,width:0.8,height:0.2}}},overrides:{}};
  raw.document.brief.output = { ...raw.document.brief.output, ...capture.output };
  raw.document.shots[0]!.id = capture.shot_id; raw.document.timeline.clips[0]!.shot_id = capture.shot_id;
  if (observed.field === "caption") { raw.document.shots[0]!.caption = observed.content; raw.document.shots[0]!.caption_timing = { start_frame: 5, duration_frames: 20 }; }
  raw.document.shots[0]!.visual_requirement = { motion: "required", description: "Actual image movement beneath independent measured text" };
  raw.document.shots[0]!.visual_motion = { kind: "image_pan_zoom", interpolation: "linear", from: { center_x: 0.5, center_y: 0.5, zoom: 1 }, to: { center_x: 0.65, center_y: 0.5, zoom: 2 } };
  raw.document.resource_bindings = [{ ref: capture.style, target_shot_id: capture.shot_id }];
  const source = artifactRefSchema.parse({ ...raw.sources[0]!.artifact, task_id: capture.original_render_task_id });
  raw.sources[0]!.artifact = source; raw.document.artifacts[0]!.content = source;
  h.values.set(source.digest, sourceBytes);
  const raster = artifactRefSchema.parse({ schema_version: 1, task_id: capture.original_render_task_id, id: `art_${"s".repeat(26)}`, kind: "image", digest: capture.digest });
  h.values.set(raster.digest, png);
  const prepared = (capture.resolved_scene.text_planes?.[0] ?? capture.resolved_scene.plane)!;
  // A test projection of actual host observations. This is not a production host attestation.
  const measured = historicalCompositionTextMeasurementV1Schema.parse({ schema_version: 1, id: capture.request_id, revision: 0,
    renderer_id: "onepix.actual-electron-development-capture", renderer_version: capture.renderer.electron,
    work: { id: raw.document.id, revision: raw.document.revision }, shot_id: capture.shot_id, role: observed.field,
    content: observed.content, style: capture.style, font_digests: prepared.font_digests,
    ...capture.output, bounds: observed.bounds, safe_area: prepared.safe_area, raster_digest: raster.digest });
  const projection = new TextEncoder().encode(`${JSON.stringify(measured)}\n`);
  const measurement_ref = resourceRefSchema.parse({ schema_version: 1, task_id: capture.original_render_task_id, id: `res_${"m".repeat(26)}`, digest: digest(projection) });
  h.values.set(measurement_ref.digest, projection);
  const { rect, fit, position, corner_radius_px } = capture.resolved_scene.media;
  const scene = compositionSceneSchema.parse({ shot_id: capture.shot_id, background: capture.resolved_scene.background,
    media: { rect, fit, position, corner_radius_px }, layers: capture.resolved_scene.layers.map(layer => layer.kind === "media" ? layer : {
      kind: "raster", id: `actual_${layer.role}`, artifact: raster, revision: 0, coordinate_space: "scene", start_frame: layer.role === "caption" ? 5 : 0, duration_frames: layer.role === "caption" ? 20 : 30,
      text: { measurement_ref, measurement: measured },
    }) });
  return { h, png, measured, input: { document: raw.document, sources: raw.sources, scenes: [scene], output: { ...raw.output, task_id: capture.original_render_task_id } }, execution: { ...context, taskId: capture.original_render_task_id, correlationId: capture.correlation_id } };
}

it.each(captures.filter(capture => capture.file.startsWith("title")))("composes actual measured Chinese title pixels over moving media at $output.width×$output.height", async capture => {
  const { h, png, measured, input, execution } = await actualTextInput(capture);
  const result = await h.executor.execute(planComposition(input), execution);
  if (result.kind !== "composition-artifact") throw new Error("Expected measured composition");
  expect(result.evidence.motion[0]!.moving).toBe(true);
  expect(result.evidence.rasters[0]!.artifact.digest).toBe(capture.digest);
  expect(measured.bounds).toEqual(renderTextMeasurementSchema.parse(JSON.parse(capture.observed_measurement_bytes)).bounds);
  const path = join(h.workspace.inputs, "styled.mp4"); await writeFile(path, h.published.get(result.artifact.digest)!);
  const samples = await h.run(["-i", path, "-an", "-vf", "select='eq(n,0)+eq(n,29)'", "-fps_mode", "passthrough", "-c:v", "rawvideo", "-pix_fmt", "rgb24", "-f", "rawvideo"], "rgb");
  const original = PNG.sync.read(png); const count = original.width * original.height;
  expect(samples.bytes.length).toBe(count * 3 * 2);
  let opaqueDifference = 0, opaqueCount = 0, mediaDifference = 0, mediaCount = 0;
  for (let pixel = 0; pixel < count; pixel++) {
    const alpha = original.data[pixel * 4 + 3]!;
    const difference = [0, 1, 2].reduce((sum, channel) => sum + Math.abs(samples.bytes[pixel * 3 + channel]! - samples.bytes[count * 3 + pixel * 3 + channel]!), 0) / 3;
    if (alpha === 255) { opaqueDifference += difference; opaqueCount++; }
    if (alpha === 0) { mediaDifference += difference; mediaCount++; }
  }
  expect(opaqueCount).toBeGreaterThan(1000); expect(opaqueDifference / opaqueCount).toBeLessThan(2);
  expect(mediaDifference / mediaCount).toBeGreaterThan(0.5);
  const out = freshOutputRoot("composition-text"); await mkdir(out, { recursive: true });
  const name = `actual-style-${capture.output.width}x${capture.output.height}`;
  await writeFile(join(out, `${name}.mp4`), h.published.get(result.artifact.digest)!);
  await writeFile(join(out, `${name}.json`), JSON.stringify({ result, measurement: measured, development_origin: { task_id: capture.original_render_task_id, request_id: capture.request_id, raw_measurement_digest: capture.observed_measurement_digest }, pixels: { fixed_plane_mean_difference: opaqueDifference / opaqueCount, media_mean_difference: mediaDifference / mediaCount } }, null, 2));
}, 60_000);

it("renders actual Chinese literal markup, quotes, backslash and newline only in the authored caption interval", async () => {
  const capture = captures.find(capture => capture.file.startsWith("caption"))!;
  const { h, png, measured, input, execution } = await actualTextInput(capture);
  expect(measured.content).toContain("<&>"); expect(measured.content).toContain('"'); expect(measured.content).toContain("\\"); expect(measured.content).toContain("\n");
  expect(measured.bounds.some(bound => bound.width === 0)).toBe(true);
  const invalidTiming = structuredClone(input); invalidTiming.document.shots[0]!.caption_timing!.start_frame = 6;
  expect(() => planComposition(invalidTiming)).toThrow(expect.objectContaining({ code: "TEXT_EVIDENCE" }));
  const result = await h.executor.execute(planComposition(input), execution);
  if (result.kind !== "composition-artifact") throw new Error("Expected actual caption composition");
  const path = join(h.workspace.inputs, "caption.mp4"); await writeFile(path, h.published.get(result.artifact.digest)!);
  const samples = await h.run(["-i", path, "-an", "-vf", "select='eq(n,4)+eq(n,5)+eq(n,24)+eq(n,25)'", "-fps_mode", "passthrough", "-c:v", "rawvideo", "-pix_fmt", "rgb24", "-f", "rawvideo"], "rgb");
  const original = PNG.sync.read(png); const count = original.width * original.height;
  expect(samples.bytes.length).toBe(count * 3 * 4);
  const differences = [0, 0, 0, 0]; let opaqueCount = 0;
  for (let pixel = 0; pixel < count; pixel++) {
    if (original.data[pixel * 4 + 3] !== 255) continue;
    opaqueCount++;
    for (let frame = 0; frame < 4; frame++) for (let channel = 0; channel < 3; channel++) differences[frame]! += Math.abs(samples.bytes[frame * count * 3 + pixel * 3 + channel]! - original.data[pixel * 4 + channel]!) / 3;
  }
  const means = differences.map(value => value / opaqueCount);
  expect(means[0]).toBeGreaterThan(20); expect(means[1]).toBeLessThan(4); expect(means[2]).toBeLessThan(4); expect(means[3]).toBeGreaterThan(20);
  const out = freshOutputRoot("composition-text"); await mkdir(out, { recursive: true });
  await writeFile(join(out, "actual-caption-640x360.mp4"), h.published.get(result.artifact.digest)!);
  await writeFile(join(out, "actual-caption-640x360.json"), JSON.stringify({ result, measurement: measured, sampled_frames: [4, 5, 24, 25], opaque_plane_difference_from_original: means, raw_measurement_digest: capture.observed_measurement_digest }, null, 2));
}, 60_000);

it("rejects changed actual text content, unsafe bounds and mismatched immutable measurement bytes", async () => {
  const { h, input, execution } = await actualTextInput(captures[0]!);
  const renamed = structuredClone(input);renamed.document.brief.title="Different metadata label";expect(()=>planComposition(renamed)).not.toThrow();
  const changed = structuredClone(input); changed.document.shots[0]!.recipe!.title = "Different title";
  expect(() => planComposition(changed)).toThrow(expect.objectContaining({ code: "TEXT_EVIDENCE" }));
  const changedStyle = structuredClone(input); changedStyle.document.resource_bindings[0]!.ref.id = "different_style";
  expect(() => planComposition(changedStyle)).toThrow(expect.objectContaining({ code: "TEXT_EVIDENCE" }));
  for (const mismatch of [{ scope: { kind: "project" as const, project_id: `project_${"p".repeat(26)}` } }, { digest: "f".repeat(64) }]) {
    const changedRef = structuredClone(input);
    Object.assign(changedRef.document.resource_bindings[0]!.ref, mismatch);
    expect(() => planComposition(changedRef)).toThrow(expect.objectContaining({ code: "TEXT_EVIDENCE" }));
  }
  const outside = structuredClone(input); const layer = outside.scenes[0]!.layers.find(layer => layer.kind === "raster")!;
  if (layer.kind !== "raster" || !layer.text) throw new Error("Expected actual text");
  layer.text.measurement.bounds[0]!.x = -0.5;
  expect(() => planComposition(outside)).toThrow(expect.objectContaining({ code: "TEXT_EVIDENCE" }));
  const original = input.scenes[0]!.layers.find(layer => layer.kind === "raster")!;
  if (original.kind !== "raster" || !original.text) throw new Error("Expected actual text");
  const forged = new TextEncoder().encode(JSON.stringify({ ...original.text.measurement, content: "not the observed text" }));
  original.text.measurement_ref = { ...original.text.measurement_ref, digest: digest(forged) }; h.values.set(digest(forged), forged);
  await expect(h.executor.execute(planComposition(input), execution)).rejects.toMatchObject({ diagnostic: { composition_code: "TEXT_EVIDENCE", affected_ids: [original.id] } });
  expect(h.records).toHaveLength(0);
}, 60_000);

it("binds a shot recipe title without rewriting the work title", async () => {
  const { input } = await actualTextInput(captures.find(capture => capture.file.startsWith("title"))!);
  const title = input.document.brief.title;
  input.document.brief.title = "作品原标题";
  input.document.shots[0]!.recipe = {
    schema_version: 1, policy: "caption-recipe-v1", bundle: templateBundleRefSchema.parse({ id: "onepix.1080x1920.video-default", version: "1.0.0", digest: "a".repeat(64) }), parameters: { title }, title,
    layout: { id: "test", description: "tested scene layout", layers: ["media"], regions: { media: { x: 0, y: 0, width: 1, height: 1 } } }, overrides: {},
  };
  expect(planComposition(input).document.brief.title).toBe("作品原标题");
  input.document.shots[0]!.recipe!.title = "替换标题";
  expect(() => planComposition(input)).toThrow(expect.objectContaining({ code: "TEXT_EVIDENCE" }));
});


it("composes each original dialogue raster only in its own visibility interval with no persistent caption plate",async()=>{
 const capture=captures.find(capture=>capture.file.startsWith("caption"))!,{h,png,measured,input,execution}=await actualTextInput(capture),shot=input.document.shots[0]!;
 shot.id=shot.id.replaceAll(".","_");input.document.timeline.clips[0]!.shot_id=shot.id;input.document.resource_bindings[0]!.target_shot_id=shot.id;input.scenes[0]!.shot_id=shot.id;
 delete shot.caption;delete shot.caption_timing;
 shot.performance=shotPerformanceSchema.parse({schema_version:2,shot_id:shot.id,layout:{id:"room",revision:0,digest:"a".repeat(64)},visible_instance_ids:[],dialogue_cues:["A1","B2","A3"].map(utterance_id=>({utterance_id,delivery:"off_screen"})),speaker_targets:[],views:[],start_states:[],end_states:[],action:"",gaze:"",axis_id:"axis"});
 shot.dialogue_captions={schema_version:1,cues:["A1","B2","A3"].map((utterance_id,i)=>({utterance_id,text:measured.content,start_frame:i*10,duration_frames:5,text_source:"screenplay",timing_source:"clock"}))};
 const original=input.scenes[0]!.layers.find(layer=>layer.kind==="raster");if(original?.kind!=="raster")throw Error("Expected actual caption PNG");
 input.scenes[0]!.layers=[{kind:"media"},...shot.dialogue_captions.cues.map((cue,i)=>{
  const measurement=compositionTextMeasurementSchema.parse({...measured,schema_version:2,shot_id:shot.id,id:`measured_${i}`,utterance_id:cue.utterance_id}),bytes=new TextEncoder().encode(JSON.stringify(measurement)),measurement_ref=resourceRefSchema.parse({...original.text!.measurement_ref,id:`res_${String(i).padStart(26,"0")}`,digest:digest(bytes)});h.values.set(measurement_ref.digest,bytes);
  return {...structuredClone(original),id:`dialogue_${i}`,start_frame:cue.start_frame,duration_frames:cue.duration_frames,text:{measurement_ref,measurement}};
 })];
 const result=await h.executor.execute(planComposition(input),execution);if(result.kind!=="composition-artifact")throw Error("Expected exact dialogue composition");expect(result.evidence.rasters).toHaveLength(3);
 const path=join(h.workspace.inputs,"dialogue.mp4");await writeFile(path,h.published.get(result.artifact.digest)!);
 const samples=await h.run(["-i",path,"-an","-vf","select='eq(n,0)+eq(n,5)+eq(n,10)+eq(n,15)+eq(n,20)+eq(n,25)'","-fps_mode","passthrough","-c:v","rawvideo","-pix_fmt","rgb24","-f","rawvideo"],"rgb");
 const plane=PNG.sync.read(png),count=plane.width*plane.height,differences=[0,0,0,0,0,0];let opaque=0;
 expect(samples.bytes.length).toBe(count*3*6);
 for(let pixel=0;pixel<count;pixel++){if(plane.data[pixel*4+3]!==255)continue;opaque++;for(let frame=0;frame<6;frame++)for(let channel=0;channel<3;channel++)differences[frame]!+=Math.abs(samples.bytes[frame*count*3+pixel*3+channel]!-plane.data[pixel*4+channel]!)/3;}
 const means=differences.map(value=>value/opaque);expect(opaque).toBeGreaterThan(1000);for(const i of [0,2,4])expect(means[i]).toBeLessThan(4);for(const i of [1,3,5])expect(means[i]).toBeGreaterThan(20);
},60000);
