import { inspectDecodedLuminance } from "../planning/visual-quality.js";
import { captureVerifiedOutput, type VerifiedMediaOutputHook } from "./verified-output.js";
import { createHash } from "node:crypto";
import { stat, statfs, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { artifactRefSchema, creationDeliveryOutput, relativeArtifactPathSchema } from "@onepix/domain";
import type { ArtifactStore } from "@onepix/application";
import { CompositionError, compositionEvidenceSchema, compositionLimits, compositionSampleBoundary, compositionTextEvidenceSchema, type CompositionAudioMixWindow, type CompositionEvidence } from "../contracts/composition.js";
import { compositionPasses, planComposition, type CompositionJob } from "../planning/composition.js";
import { appendAudioGraph, finalAudioFilter, compositionGraph, compositionVisualStreamSpecifier, mediaFilter, fitFilter, type CompositionInput } from "./composition-graph.js";
import { boundedCompositionBytes, compositionProcess, inspectCompositionMedia, inspectFrameClock, type CompositionIO } from "./composition-inspection.js";
import { FfmpegProbeAdapter } from "./probe-adapter.js";
import { inspectPng } from "./png-inspection.js";
import { mediaLimits } from "../contracts/policy.js";

const canonical = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function movieTimescale(fps: CompositionJob["output_spec"]["fps"], workId: string): string {
  const gcd = (left: bigint, right: bigint): bigint => {
    while (right) [left, right] = [right, left % right];
    return left;
  };
  const numerator = BigInt(fps.numerator), denominator = BigInt(fps.denominator);
  const reduced = numerator / gcd(numerator, denominator);
  // MP4 edit-list durations use the movie clock. Millisecond ticks can shorten
  // AAC content even while its audio track retains a 48 kHz time base.
  const scale = 48000n / gcd(48000n, reduced) * reduced;
  if (scale > 2147483647n) throw new CompositionError("LIMIT", [workId], "Exact movie clock exceeds the muxer's integer capacity");
  return String(scale);
}

/** Measure the controlled mix before lossy AAC encoding and terminal padding. */
function measureAudioMix(pcm: Buffer, job: CompositionJob): CompositionAudioMixWindow[] {
  const fps = job.output_spec.fps;
  return job.clips.map(clip => {
    const start_sample = compositionSampleBoundary(clip.start_frame, fps);
    const end_sample = compositionSampleBoundary(clip.start_frame + clip.duration_frames, fps);
    let squareSum = 0;
    let peak = 0;
    let contiguousSilence = 0;
    let longest_digital_silence_samples = 0;
    for (let offset = start_sample * 8; offset < end_sample * 8; offset += 8) {
      const left = pcm.readFloatLE(offset);
      const right = pcm.readFloatLE(offset + 4);
      if (!Number.isFinite(left) || !Number.isFinite(right)) {
        throw new CompositionError("OUTPUT_INVALID", job.audio.map(row => row.id), "Controlled PCM contains a nonfinite sample");
      }
      squareSum += left * left + right * right;
      peak = Math.max(peak, Math.abs(left), Math.abs(right));
      contiguousSilence = left === 0 && right === 0 ? contiguousSilence + 1 : 0;
      longest_digital_silence_samples = Math.max(longest_digital_silence_samples, contiguousSilence);
    }
    const rms = Math.min(peak, Math.sqrt(squareSum / (2 * (end_sample - start_sample))));
    return { clip_id: clip.id, start_sample, end_sample, rms, peak, longest_digital_silence_samples };
  });
}

const pcmInput=(path:string)=>["-f","f32le","-ar","48000","-ac","2","-i",path];
async function writeGraph(io:CompositionIO,name:string,graph:string) {
  if(Buffer.byteLength(graph)>compositionLimits.maxGraphBytes)throw new CompositionError("LIMIT",[],"Generated graph exceeds byte capacity");
  const path=join(io.workspace.work,name+".ffgraph");
  await writeFile(path,graph,{flag:"wx",mode:0o600});
  return path;
}

/** Intermediate stems are unnormalised floats on the full sample clock. Apply
 * track envelopes once, then limit exactly once after all groups have met. */
async function mixEpisode(job:CompositionJob, io:CompositionIO, inputs:Map<string,CompositionInput>, batches:string[][]) {
  const samples=compositionSampleBoundary(job.output_spec.duration_frames,job.output_spec.fps);
  const encode=async(argv:string[],graph:string,id:string)=>{
    const recipe=await writeGraph(io,id,graph);
    const path=await compositionProcess(io,[...argv,"-filter_complex_script",recipe,"-map","[aout]","-vn","-c:a","pcm_f32le","-ar","48000","-ac","2","-f","f32le"],"f32");
    if((await stat(path)).size!==samples*8)throw new CompositionError("OUTPUT_INVALID",job.audio.map(c=>c.id),"Controlled pre-encode PCM count differs from the authored sample interval");
    return path;
  };
  const stems:string[]=[];
  for(const [index,batch] of batches.entries()){
    const indexes=new Map(batch.map((id,i)=>[id,i]));
    const graph:string[]=[];
    appendAudioGraph({...job,audio:job.audio.filter(clip=>indexes.has(clip.source_id))},indexes,graph,batches.length===1);
    const argv=batch.flatMap(id=>{
      const path=inputs.get(id)?.audio_path;
      if(!path)throw new CompositionError("MISSING_CONTENT",[id],"Missing decoded audio input");
      return pcmInput(path);
    });
    stems.push(await encode(argv,graph.join(";\n"),"composition-audio-"+index));
  }
  const path=stems.length===1?stems[0]!:await encode(stems.flatMap(pcmInput),
    stems.map((_,i)=>"["+i+":a:0]").join("")+"amix=inputs="+stems.length+":normalize=0:dropout_transition=0,"+finalAudioFilter+",atrim=end_sample="+samples+",asetpts=PTS-STARTPTS[aout]","composition-mix");
  const pcm=await boundedCompositionBytes(path);
  return {path,samples,digest:hash(pcm),mixWindows:measureAudioMix(pcm,job)};
}

async function renderEpisode(job:CompositionJob,io:CompositionIO,inputs:Map<string,CompositionInput>,rasters:Map<string,string>,
  ranges:ReturnType<typeof compositionPasses>["video"],audioPath:string|undefined,movieClock:string) {
  const delivery=creationDeliveryOutput(job.document);
  const clock=job.output_spec.fps;
  const timeout=Math.max(120_000,Math.ceil(delivery.duration_frames*delivery.fps.denominator/delivery.fps.numerator*2000));
  const codec=["-c:v","libx264","-preset","medium","-crf","18","-pix_fmt","yuv420p"];
  const mux=["-fps_mode","passthrough","-video_track_timescale",String(delivery.fps.numerator),"-movie_timescale",movieClock,"-movflags","+faststart"];
  const audio=audioPath?pcmInput(audioPath):[];
  const audioMap=(index:number)=>audioPath?["-map",index+":a:0","-c:a","aac","-ar","48000","-ac","2"]:["-an"];
  const files:string[]=[];
  let totalBytes=0;
  for(const [index,range] of ranges.entries()){
    io.context.signal.throwIfAborted();
    const built=compositionGraph({...job,audio:[]},inputs,rasters,ranges.length>1?range:undefined);
    const graph=await writeGraph(io,"composition-"+index,built.graph);
    const filters=["-filter_complex_script",graph,"-map","[vout]"];
    if(ranges.length===1)return compositionProcess(io,[...built.argv,...audio,...filters,...audioMap(built.inputCount),...codec,...mux],"mp4",timeout);
    // Disable B frames so the concat demuxer can copy every GOP with zero DTS offset.
    const part=await compositionProcess(io,[...built.argv,...filters,"-an",...codec,"-bf","0","-fps_mode","passthrough",
      "-video_track_timescale",String(clock.numerator),"-movie_timescale",movieTimescale(clock,job.work.id)],"mp4",timeout);
    totalBytes+=(await stat(part)).size;
    if(totalBytes>mediaLimits.downloadBytes)throw new CompositionError("LIMIT",range.clip_ids,"Intermediate video exceeds episode byte budget");
    const name=relative(io.workspace.root,part).split(sep).join("/");
    if(!/^candidate-[a-f0-9-]+\/output\.mp4$/u.test(name))throw new CompositionError("INVALID",range.clip_ids,"Unexpected render part path");
    files.push("file "+name);
  }
  const manifest=join(io.workspace.root,"video.ffconcat");
  await writeFile(manifest,files.join("\n")+"\n",{flag:"wx",mode:0o600});
  // Convert cadence once on the full clock. Identical delivery clocks only remux.
  const {fps,duration_frames}=delivery;
  const output=fps.numerator*clock.denominator===clock.numerator*fps.denominator?["-c:v","copy"]:
    ["-vf","setpts=N*"+clock.denominator+"/("+clock.numerator+"*TB),fps=fps="+fps.numerator+"/"+fps.denominator+":start_time=0:round=up:eof_action=pass,trim=end_frame="+duration_frames,...codec];
  return compositionProcess(io,["-f","concat","-safe","1","-i",manifest,...audio,"-map","0:v:0",...audioMap(1),...output,...mux],"mp4",timeout);
}

export async function executeComposition(job: CompositionJob, io: CompositionIO, store: ArtifactStore, hook?: VerifiedMediaOutputHook) {
  const presentation=io.context.compositionPresentationTitles?{explicitPresentationTitles:io.context.compositionPresentationTitles}:undefined;
  const expected = planComposition({ document: job.document, sources: job.sources, scenes: job.scenes, output: job.output },presentation);
  if (canonical(expected) !== canonical(job)) throw new CompositionError("INVALID", [job.work.id], "Composition numeric fields differ from the admitted document");
  const delivery = creationDeliveryOutput(job.document);
  const movieClock = movieTimescale(delivery.fps, job.work.id);
  const inputs = new Map<string, CompositionInput>(); const freshSources = [];
  const maxInputBytes = io.context.compositionMaxInputBytes ?? compositionLimits.maxAggregateInputBytes;
  let sourceBytes = 0;
  const chargeInput = (bytes: Uint8Array, id: string) => {
    sourceBytes += bytes.byteLength;
    if (sourceBytes > maxInputBytes) throw new CompositionError("LIMIT", [id], `Aggregate input bytes exceed ${maxInputBytes} bytes`);
  };
  for (const source of job.sources) {
    const snapshot = await io.snapshot(source.artifact);
    chargeInput(snapshot.bytes, source.original.id);
    let inspected;
    try { inspected = await inspectCompositionMedia(io, snapshot.path, snapshot.bytes); }
    catch (error) { if (error instanceof CompositionError) throw new CompositionError(error.code, [source.original.id], error.message); throw error; }
    freshSources.push({ ...source, evidence: inspected.evidence });
    inputs.set(`${source.original.id}@${source.original.revision}`, { path: snapshot.path, ...inspected });
  }
  planComposition({ document: job.document, sources: freshSources, scenes: job.scenes, output: job.output },presentation);
  if (canonical(freshSources) !== canonical(job.sources)) throw new CompositionError("SOURCE_TIMING", job.sources.map(source => source.original.id), "Source evidence differs from fresh decoded snapshots");
  const rasters = new Map<string, string>(); const rasterEvidence: CompositionEvidence["rasters"][number][] = [];
  for (const scene of job.scenes) for (const plane of scene.layers) {
    if (plane.kind !== "raster" && plane.kind!=="image") continue;
    const snapshot = await io.snapshot(plane.artifact);
    chargeInput(snapshot.bytes, plane.id);
    if(plane.kind==="image"){
      const decoded=await inspectCompositionMedia(io,snapshot.path,snapshot.bytes);
      if(decoded.evidence.kind!=="image")throw new CompositionError("MISSING_CONTENT",[plane.id],"Image layer must decode to a single still image");
      rasters.set(plane.id,decoded.visual_path??snapshot.path);rasterEvidence.push({id:plane.id,artifact:plane.artifact,revision:0});continue;
    }
    const png = inspectPng(snapshot.bytes, { ...job.output_spec, maxBytes: mediaLimits.maxPngBytes });
    if (!png.hasAlpha) throw new CompositionError("TEXT_EVIDENCE", [plane.id], "Raster plane must contain actual transparency");
    if (plane.text) {
      const measured = await io.snapshot(plane.text.measurement_ref);
      chargeInput(measured.bytes, plane.id);
      if (measured.bytes.byteLength > 262144) throw new CompositionError("TEXT_EVIDENCE", [plane.id], "Text measurement exceeds byte capacity");
      let parsed;
      try { parsed = compositionTextEvidenceSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(measured.bytes))); }
      catch { throw new CompositionError("TEXT_EVIDENCE", [plane.id], "Measured text receipt bytes are invalid"); }
      if (canonical(parsed) !== canonical(plane.text.measurement)) throw new CompositionError("TEXT_EVIDENCE", [plane.id], "Inline text evidence differs from its immutable byte receipt");
    }
    rasters.set(plane.id, snapshot.path);
    rasterEvidence.push({ id: plane.id, artifact: plane.artifact, revision: plane.revision, ...(plane.text ? { measurement_ref: plane.text.measurement_ref } : {}) });
  }
  const motion: CompositionEvidence["motion"][number][] = [];
  for (const shot of job.document.shots) {
    if (shot.visual_requirement?.motion !== "required") continue;
    const clips = job.clips.filter(clip => clip.shot_id === shot.id);
    const source = inputs.get(clips[0]!.source_id)!;
    // Image transforms are defined on the cumulative shot core. Inspect that exact
    // source transform once even when authoring splits it into one-frame clips.
    // Native disjoint trims are inspected separately: a jump between cuts is not motion.
    const ranges = source.evidence.kind === "image"
      ? [{ ...clips[0]!, duration_frames: shot.duration_frames, before_frames: 0, after_frames: 0, shot_prefix_frames: 0 }]
      : clips.reduce<CompositionJob["clips"]>((ranges, clip) => {
        const previous = ranges.at(-1);
        if (previous && previous.source_in_frame + previous.duration_frames === clip.source_in_frame) previous.duration_frames += clip.duration_frames;
        else ranges.push({ ...clip, before_frames: 0, after_frames: 0 });
        return ranges;
      }, []);
    let max = 0;
    for (const clip of ranges) {
      const scene = job.scenes.find(scene => scene.shot_id === clip.shot_id)!;
      const graph = `[0:${compositionVisualStreamSpecifier(source.evidence)}]${mediaFilter(job, clip, source.evidence)},${fitFilter(job, clip.shot_id)},trim=start_frame=${clip.before_frames}:end_frame=${clip.before_frames + clip.duration_frames},setpts=PTS-STARTPTS[m];color=c=${scene.background}:s=${scene.media.rect.width}x${scene.media.rect.height}:r=${job.output_spec.fps.numerator}/${job.output_spec.fps.denominator},trim=end_frame=${clip.duration_frames}[b];[b][m]overlay=shortest=1:format=auto,scale=64:64:flags=area,format=gray[out]`;
      const path = await compositionProcess(io, ["-i", source.visual_path ?? source.path, "-an", "-filter_complex", graph, "-map", "[out]", "-c:v", "rawvideo", "-pix_fmt", "gray", "-f", "rawvideo"], "gray");
      const bytes = await boundedCompositionBytes(path, compositionLimits.maxSourceFrames * 4096);
      if (bytes.length !== clip.duration_frames * 4096) throw new CompositionError("SOURCE_RANGE", [clip.id], "Decoded media cannot provide every authored core frame");
      for (let frame = 1; frame < clip.duration_frames; frame++) {
        let difference = 0;
        for (let pixel = 0; pixel < 4096; pixel++) difference += Math.abs(bytes[frame * 4096 + pixel]! - bytes[(frame - 1) * 4096 + pixel]!);
        max = Math.max(max, difference / 4096);
      }
    }
    const moving = max > 0.5;
    motion.push({ shot_id: shot.id, clip_ids: clips.map(clip => clip.id), compared_frames: shot.duration_frames, sample_width: 64, sample_height: 64, max_mean_difference: max, threshold: 0.5, moving });
    if (!moving) throw new CompositionError("MOTION_UNFULFILLED", clips.map(clip => clip.id), "Required movement is absent in fitted decoded shot media before overlays and transitions");
  }
  const plan=compositionPasses(job);
  if(plan.video.length>1||plan.premix.length>1){
    const space=await statfs(io.workspace.root,{bigint:true});
    const pcm=compositionSampleBoundary(plan.frames,job.output_spec.fps)*8;
    const needed=pcm*(plan.premix.length+2)+mediaLimits.downloadBytes*(plan.video.length>1?2:1);
    if(space.bavail*space.bsize<BigInt(needed))throw new CompositionError("LIMIT",[job.work.id],"Insufficient disk space for episode assembly");
  }
  const controlledAudio=job.audio.length?await mixEpisode(job,io,inputs,plan.premix):undefined;
  const path=await renderEpisode(job,io,inputs,rasters,plan.video,controlledAudio?.path,movieClock);
  const inspection = await new FfmpegProbeAdapter(io.runner).inspect(path, { correlationId: io.context.correlationId, cwd: io.workspace.work, signal: io.context.signal, countFrames: true });
  const video = inspection.probe.streams.find(stream => stream.codec_type === "video"); const audioStreams = inspection.probe.streams.filter(stream => stream.codec_type === "audio");
  const { fps, duration_frames, width, height } = delivery;
  const rate = video?.r_frame_rate?.match(/^(\d+)\/(\d+)$/u);
  const frameClock = await inspectFrameClock(io, path, "v:0", compositionLimits.maxFrames); const tb = inspection.timing.videoExact?.time_base;
  const exactClock = tb && frameClock.every((frame, i) => BigInt(frame.pts) * BigInt(tb.numerator) * BigInt(fps.numerator) === BigInt(i) * BigInt(fps.denominator) * BigInt(tb.denominator) && BigInt(frame.duration) * BigInt(tb.numerator) * BigInt(fps.numerator) === BigInt(fps.denominator) * BigInt(tb.denominator));
  if (!video || video.width !== width || video.height !== height || video.codec_name !== "h264" || video.pixel_format !== "yuv420p" || !rate || BigInt(rate[1]!) * BigInt(fps.denominator) !== BigInt(rate[2]!) * BigInt(fps.numerator) || frameClock.length !== duration_frames || Number(inspection.timing.videoExact?.decoded_frames) !== duration_frames || !exactClock || audioStreams.length !== (job.audio.length ? 1 : 0) || inspection.probe.streams.length !== 1 + audioStreams.length) throw new CompositionError("OUTPUT_INVALID", [job.work.id], `Encoded composition profile mismatch (frames ${frameClock.length}/${duration_frames}, rate ${video?.r_frame_rate}, exact clock ${Boolean(exactClock)}, audio streams ${audioStreams.length})`);
  let audio: CompositionEvidence["audio"] = null;
  if (job.audio.length) {
    const stream = audioStreams[0]!;
    if (stream.codec_name !== "aac" || stream.sample_rate !== 48000 || stream.channels !== 2) throw new CompositionError("OUTPUT_INVALID", [job.work.id], "Encoded composition audio profile is invalid");
    const pcmPath = await compositionProcess(io, ["-i", path, "-map", "0:a:0", "-vn", "-c:a", "pcm_f32le", "-f", "f32le"], "f32");
    const pcm = await boundedCompositionBytes(pcmPath); const content_samples = compositionSampleBoundary(job.output_spec.duration_frames, job.output_spec.fps); const decoded_samples = pcm.length / 8;
    const padding = decoded_samples - content_samples; let padding_peak = 0; let paddingSquare = 0;
    for (let offset = content_samples * 8; offset < pcm.length; offset += 4) { const sample = pcm.readFloatLE(offset); padding_peak = Math.max(padding_peak, Math.abs(sample)); paddingSquare += sample * sample; }
    const padding_rms = padding > 0 ? Math.sqrt(paddingSquare / (padding * 2)) : 0;
    const exact = inspection.timing.audioExact;
    const declaredSamples = exact?.time_base && exact.duration_ticks ? BigInt(exact.duration_ticks) * BigInt(exact.time_base.numerator) * 48000n / BigInt(exact.time_base.denominator) : -1n;
    if (padding < 0 || padding > 1023 || declaredSamples !== BigInt(content_samples) || controlledAudio?.samples !== content_samples || !Number.isFinite(padding_rms)) throw new CompositionError("OUTPUT_INVALID", [job.work.id], `AAC content extent or terminal codec padding is unverified (content ${content_samples}, declared ${declaredSamples}, decoded ${decoded_samples})`);
    audio = { sample_rate: 48000, channels: 2, content_samples, pre_encode_samples: controlledAudio.samples, pre_encode_digest: controlledAudio.digest,
      decoded_samples, terminal_padding_samples: padding, padding_peak, padding_rms, mix_windows: controlledAudio.mixWindows };
  }
  const bytes = await boundedCompositionBytes(path, 512 * 1024 * 1024);
  const grayPath = await compositionProcess(io, ["-i", path, "-map", "0:v:0", "-an", "-vf", "scale=64:64:flags=area,format=gray", "-fps_mode", "passthrough", "-c:v", "rawvideo", "-pix_fmt", "gray", "-f", "rawvideo"], "gray");
  const grayBytes = await boundedCompositionBytes(grayPath, duration_frames * 64 * 64);
  const decoded_visual = inspectDecodedLuminance({ bytes: grayBytes, clock: frameClock, time_base: tb!, output_digest: hash(bytes), expected_frames: duration_frames, width: 64, height: 64 });
  const evidence = Object.freeze(compositionEvidenceSchema.parse({ decoded_visual, schema_version: 1, work: job.work, video: { width: video.width, height: video.height, frames: frameClock.length, fps }, audio, motion, sources: freshSources, rasters: rasterEvidence }));
  if (io.context.signal.aborted) { const { MediaExecutionError, mediaDiagnostic } = await import("./media-executor.js"); throw new MediaExecutionError(mediaDiagnostic(io.context.correlationId, "MEDIA_CANCELLED", "Media process cancelled")); }
  const artifactPath = relativeArtifactPathSchema.parse(`media/${job.output.id}.mp4`);
  await captureVerifiedOutput(hook, { schema_version: 1, kind: "composition", task_id: io.context.taskId, correlation_id: io.context.correlationId, job, output: { ...job.output, digest: hash(bytes) }, path: artifactPath, size: bytes.length, probe: inspection.probe, evidence }, io.context.signal);
  const record = await store.put({ bytes, kind: "video", path: artifactPath, task_id: job.output.task_id });
  if (record.kind !== "video" || record.path !== artifactPath || record.task_id !== job.output.task_id || record.size !== bytes.length || record.sha256 !== hash(bytes)) throw new CompositionError("OUTPUT_INVALID", [job.work.id], "Artifact store returned an inconsistent composition commit");
  return Object.freeze({ kind: "composition-artifact" as const, artifact: artifactRefSchema.parse({ ...job.output, digest: record.sha256 }), probe: inspection.probe, evidence });
}
