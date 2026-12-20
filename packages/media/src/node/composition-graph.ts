import { creationDeliveryOutput } from "@onepix/domain";
import { compositionSampleBoundary, compositionLimits, CompositionError, type CompositionSourceEvidence } from "../contracts/composition.js";
import type { CompositionJob } from "../planning/composition.js";

export interface CompositionInput { path: string; evidence: CompositionSourceEvidence; audio_path?: string; visual_path?: string }
const clamp = (value: string, maximum: number) => `min(${maximum},max(0,${value}))`;
const rate = (job: CompositionJob) => `${job.output_spec.fps.numerator}/${job.output_spec.fps.denominator}`;

/** An uppercase video specifier selects ordinary video streams over attached covers. */
export function compositionVisualStreamSpecifier(evidence: CompositionSourceEvidence): "V:0" | "v:0" {
  return evidence.kind === "video" ? "V:0" : "v:0";
}

/** Output sample coordinates are independent from text planes and scene transitions. */
export function mediaFilter(job: CompositionJob, clip: CompositionJob["clips"][number], evidence: CompositionSourceEvidence): string {
  const shot = job.document.shots.find(shot => shot.id === clip.shot_id)!;
  const total = clip.duration_frames + clip.before_frames + clip.after_frames;
  const fps = rate(job);
  let filter: string;
  if (evidence.kind === "image") {
    const motion = shot.visual_motion;
    if (motion?.kind === "image_pan_zoom") {
      const progress = `(${clip.shot_prefix_frames}+${clamp(`on-${clip.before_frames}`, clip.duration_frames - 1)})/${shot.duration_frames - 1}`;
      const z = `${motion.from.zoom}+(${motion.to.zoom - motion.from.zoom})*(${progress})`;
      const x = `${motion.from.center_x}+(${motion.to.center_x - motion.from.center_x})*(${progress})`;
      const y = `${motion.from.center_y}+(${motion.to.center_y - motion.from.center_y})*(${progress})`;
      filter = `zoompan=z='${z}':x='floor(iw*(${x})-iw/zoom/2)':y='floor(ih*(${y})-ih/zoom/2)':d=${total}:s=${evidence.width}x${evidence.height}:fps=${fps}`;
    } else filter = `loop=loop=${total - 1}:size=1:start=0,settb=expr=${job.output_spec.fps.denominator}/${job.output_spec.fps.numerator},setpts=N,trim=end_frame=${total}`;
  } else {
    const start = clip.source_in_frame - clip.before_frames;
    filter = `setpts=PTS-STARTPTS,fps=fps=${fps}:round=near:eof_action=pass,trim=start_frame=${start}:end_frame=${start + total},setpts=PTS-STARTPTS`;
  }
  return `${filter},settb=expr=${job.output_spec.fps.denominator}/${job.output_spec.fps.numerator},setpts=N,setsar=1`;
}

export function fitFilter(job: CompositionJob, shotId: string): string {
  const media = job.scenes.find(scene => scene.shot_id === shotId)!.media;
  const { width, height } = media.rect;
  const offset = media.position === "top" ? "0" : media.position === "bottom" ? "ih-oh" : "(ih-oh)/2";
  let filter = media.fit === "cover"
    ? `scale=${width}:${height}:force_original_aspect_ratio=increase:flags=bicubic,crop=${width}:${height}:(iw-ow)/2:${offset},format=rgba`
    : `scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=bicubic,format=rgba,pad=${width}:${height}:(ow-iw)/2:${media.position === "top" ? "0" : media.position === "bottom" ? "oh-ih" : "(oh-ih)/2"}:color=black@0`;
  const r = media.corner_radius_px;
  if (r) filter += `,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lte(pow(max(abs(X+0.5-W/2)-(W/2-${r}),0),2)+pow(max(abs(Y+0.5-H/2)-(H/2-${r}),0),2),${r * r}),alpha(X,Y),0)'`;
  return filter;
}

export function compositionGraph(job: CompositionJob, inputs: Map<string, CompositionInput>, rasters: Map<string, string>,
  range?: {start_frame:number;end_frame:number;clip_ids:string[]}) {
  const first=range?.start_frame??0, last=range?.end_frame??job.output_spec.duration_frames;
  if(range){
    const clips=job.clips.filter(c=>range.clip_ids.includes(c.id));
    const scenes=job.scenes.map(scene=>{
      const visible=clips.some(c=>c.shot_id===scene.shot_id);
      return {...scene,layers:scene.layers.filter(p=>p.kind==="raster"&&p.coordinate_space==="output"
        ? p.start_frame<last&&p.start_frame+p.duration_frames>first : visible)};
    });
    const ids=new Set(scenes.flatMap(s=>s.layers.flatMap(p=>p.kind==="raster"||p.kind==="image"?[p.id]:[])));
    rasters=new Map([...rasters].filter(([id])=>ids.has(id)));
    job={...job,clips,scenes};
  }
  const argv: string[] = [];
  const audioArgv: string[] = [];
  const sourceIndexes = new Map<string, number>(); const audioIndexes = new Map<string, number>(); const rasterIndexes = new Map<string, number>(); let index = 0;
  for (const [key, source] of inputs) {
    if (job.clips.some(clip => clip.source_id === key)) { sourceIndexes.set(key, index++); argv.push("-i", source.visual_path ?? source.path); }
    if (source.audio_path && job.audio.some(clip => clip.source_id === key)) { audioIndexes.set(key, audioIndexes.size); audioArgv.push("-f", "f32le", "-ar", "48000", "-ac", "2", "-i", source.audio_path); }
  }
  for (const [id, path] of rasters) { rasterIndexes.set(id, index++); argv.push("-i", path); }
  if (Math.max(argv.length, audioArgv.length) > compositionLimits.maxInputArguments) throw new CompositionError("LIMIT", job.clips.map(clip => clip.id), "Composition input count exceeds supervised argument capacity");
  const graph: string[] = []; const { width, height, duration_frames } = job.output_spec;
  const fps = rate(job); let serial = 0; const label = () => `c${serial++}`;
  const sceneLabels = new Map<string, string>();
  for (const clip of job.clips) {
    const source = inputs.get(clip.source_id)!; const scene = job.scenes.find(scene => scene.shot_id === clip.shot_id)!;
    const total = clip.duration_frames + clip.before_frames + clip.after_frames;
    const media = label();
    const staticImage = source.evidence.kind === "image" && job.document.shots.find(shot => shot.id === clip.shot_id)!.visual_motion?.kind !== "image_pan_zoom";
    // A single static scene with full-clip text planes has invariant pixels.
    // Timed output planes still run after concat on the original output clock.
    const staticScene = staticImage && job.clips.length === 1 && job.scenes.length === 1 && job.transitions.length === 0 &&
      clip.start_frame === 0 && clip.duration_frames === duration_frames && clip.before_frames === 0 && clip.after_frames === 0 &&
      scene.layers.some(plane => plane.kind === "raster" && plane.coordinate_space === "scene") &&
      scene.layers.every(plane => plane.kind === "media" || plane.kind === "shape" || plane.kind==="image" || plane.coordinate_space === "output" ||
        plane.start_frame <= clip.shot_prefix_frames && plane.start_frame + plane.duration_frames >= clip.shot_prefix_frames + clip.duration_frames);
    // Preserve the original scale input SAR while fitting invariant pixels only once.
    const filters = staticScene ? `setsar=1,${fitFilter(job, clip.shot_id)}` : staticImage
      ? `setsar=1,${fitFilter(job, clip.shot_id)},${mediaFilter(job, clip, source.evidence)}`
      : `${mediaFilter(job, clip, source.evidence)},${fitFilter(job, clip.shot_id)}`;
    graph.push(`[${sourceIndexes.get(clip.source_id)}:${compositionVisualStreamSpecifier(source.evidence)}]${filters}[${media}]`);
    let current = label();
    graph.push(`color=c=${scene.background}:s=${width}x${height}:r=${fps},trim=end_frame=${staticScene ? 1 : total},format=rgba,settb=expr=${job.output_spec.fps.denominator}/${job.output_spec.fps.numerator},setpts=N[${current}]`);
    for (const plane of scene.layers) {
      if (plane.kind === "raster" && plane.coordinate_space === "output") continue;
      const next = label();
      if (plane.kind === "media") graph.push(`[${current}][${media}]overlay=x=${scene.media.rect.x}:y=${scene.media.rect.y}:format=auto:shortest=1[${next}]`);
      else if(plane.kind==="image"){
        const image=label(),{rect,corner_radius_px:r}=plane;
        const fit=plane.fit==="cover"?`scale=w=${rect.width}:h=${rect.height}:force_original_aspect_ratio=increase,crop=${rect.width}:${rect.height}`:`scale=w=${rect.width}:h=${rect.height}:force_original_aspect_ratio=decrease,pad=${rect.width}:${rect.height}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`;
        const mask=r?`*lte(pow(max(abs(X-${rect.width}/2)-(${rect.width}/2-${r}),0),2)+pow(max(abs(Y-${rect.height}/2)-(${rect.height}/2-${r}),0),2),${r*r})`:"";
        graph.push(`[${rasterIndexes.get(plane.id)}:v:0]format=rgba,${fit},geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*${plane.opacity}${mask}',setsar=1[${image}]`);
        graph.push(`[${current}][${image}]overlay=x=${rect.x}:y=${rect.y}:format=auto[${next}]`);
      }
      else if (plane.kind === "shape") {
        const shape = label(), { rect, color, border_color, border_width_px: b, corner_radius_px: r } = plane;
        const channel = (value: string, i: number) => Number.parseInt(value.slice(1 + i * 2, 3 + i * 2), 16);
        const rounded = (inset: number, radius: number) => `lte(pow(max(abs(X+0.5-W/2)-(W/2-${inset}-${radius}),0),2)+pow(max(abs(Y+0.5-H/2)-(H/2-${inset}-${radius}),0),2),${radius * radius})*gte(X,${inset})*gte(Y,${inset})*lt(X,W-${inset})*lt(Y,H-${inset})`;
        const inner = rounded(b, Math.max(0, r - b));
        const rgb = ["r", "g", "b"].map((name, i) => `${name}='${b ? `if(${inner},${channel(color, i)},${channel(border_color, i)})` : channel(color, i)}'`).join(":");
        graph.push(`color=c=black:s=${rect.width}x${rect.height}:r=${fps},format=rgba,geq=${rgb}:a='255*${plane.opacity}*(${rounded(0, r)})',trim=end_frame=${staticScene ? 1 : total},settb=expr=${job.output_spec.fps.denominator}/${job.output_spec.fps.numerator},setpts=N[${shape}]`);
        graph.push(`[${current}][${shape}]overlay=x=${rect.x}:y=${rect.y}:format=auto:shortest=1[${next}]`);
      }
      else {
        const clock = `${clip.shot_prefix_frames}+${clamp(`n-${clip.before_frames}`, clip.duration_frames - 1)}`;
        graph.push(`[${current}][${rasterIndexes.get(plane.id)}:v:0]overlay=x=0:y=0:format=auto:enable='gte(${clock},${plane.start_frame})*lt(${clock},${plane.start_frame + plane.duration_frames})'[${next}]`);
      }
      current = next;
    }
    if (staticScene) {
      const timed = label();
      graph.push(`[${current}]${mediaFilter(job, clip, source.evidence)}[${timed}]`);
      current = timed;
    }
    sceneLabels.set(clip.id, current);
  }
  const fades = job.transitions.filter(t => t.duration_frames > 0);
  const boundaries = [...new Set([first, last, ...job.clips.flatMap(clip => [clip.start_frame, clip.start_frame + clip.duration_frames]), ...fades.flatMap(t => [t.start_frame, t.end_frame])])].filter(frame=>frame>=first&&frame<=last).sort((a, b) => a - b);
  const spans = boundaries.slice(0, -1).map((start, i) => {
    const end = boundaries[i + 1]!;
    const fade = fades.find(t => start >= t.start_frame && start < t.end_frame);
    const ids = fade ? [fade.left_clip_id, fade.right_clip_id] : [job.clips.find(clip => start >= clip.start_frame && start < clip.start_frame + clip.duration_frames)!.id];
    return { start, end, ids, fade };
  });
  const copies = new Map<string, string[]>();
  for (const clip of job.clips) {
    const count = spans.filter(span => span.ids.includes(clip.id)).length;
    const labels = Array.from({ length: count }, label);
    graph.push(`[${sceneLabels.get(clip.id)}]split=${count}${labels.map(name => `[${name}]`).join("")}`);
    copies.set(clip.id, labels);
  }
  const segments: string[] = [];
  for (const span of spans) {
    const sides = span.ids.map(id => {
      const clip = job.clips.find(clip => clip.id === id)!;
      const start = span.start - (clip.start_frame - clip.before_frames); const output = label();
      graph.push(`[${copies.get(id)!.shift()}]trim=start_frame=${start}:end_frame=${start + span.end - span.start},setpts=PTS-STARTPTS[${output}]`);
      return output;
    });
    if (span.fade) {
      const output = label(); const weight = `(${span.start - span.fade.start_frame}+T*${job.output_spec.fps.numerator}/${job.output_spec.fps.denominator})/${span.fade.duration_frames}`;
      graph.push(`[${sides[0]}][${sides[1]}]blend=all_expr='A*(1-(${weight}))+B*(${weight})':shortest=1[${output}]`);
      segments.push(output);
    } else segments.push(sides[0]!);
  }
  let current = label(); graph.push(`${segments.map(name => `[${name}]`).join("")}concat=n=${segments.length}:v=1:a=0,settb=expr=${job.output_spec.fps.denominator}/${job.output_spec.fps.numerator},setpts=N[${current}]`);
  for (const scene of job.scenes) for (const plane of scene.layers) {
    if (plane.kind !== "raster" || plane.coordinate_space !== "output") continue;
    const next = label(); graph.push(`[${current}][${rasterIndexes.get(plane.id)}:v:0]overlay=x=0:y=0:format=auto:enable='gte(n,${plane.start_frame-first})*lt(n,${plane.start_frame + plane.duration_frames-first})'[${next}]`); current = next;
  }
  const delivery = !range && job.document.delivery_fps && creationDeliveryOutput(job.document);
  // Sample the completed visual timeline at the delivery clock after every overlay.
  const cadence = delivery ? `fps=fps=${delivery.fps.numerator}/${delivery.fps.denominator}:start_time=0:round=up:eof_action=pass,trim=end_frame=${delivery.duration_frames},` : "";
  graph.push(`[${current}]${cadence}format=yuv420p[vout]`);
  const audioGraph: string[] = [];
  if (job.audio.length) appendAudioGraph(job, audioIndexes, audioGraph);
  return { argv, audioArgv, inputCount: index, graph: graph.join(";\n"), audioGraph: audioGraph.join(";\n") };
}

function envelope(points: { frame: number; gain: number }[], clock: string): string {
  let result = String(points.at(-1)!.gain);
  for (let i = points.length - 2; i >= 0; i--) {
    const a = points[i]!; const b = points[i + 1]!;
    result = `if(lt(${clock},${b.frame}),${a.gain}+(${b.gain - a.gain})*(${clamp(`${clock}-${a.frame}`, b.frame - a.frame)})/${b.frame - a.frame},${result})`;
  }
  return result;
}
export const finalAudioFilter="alimiter=limit=0.95:attack=5:release=50:level=0:latency=1";
export function appendAudioGraph(job: CompositionJob, indexes: Map<string, number>, graph: string[], final=true) {
  const samples = compositionSampleBoundary(job.output_spec.duration_frames, job.output_spec.fps);
  const labels: string[] = [];
  for (const [i, compiled] of job.audio.entries()) {
    const track = job.document.audio_tracks.find(track => track.id === compiled.track_id)!;
    const clip = track.clips.find(clip => clip.id === compiled.id)!;
    const boundary = (frame: number) => compositionSampleBoundary(clip.start_frame + frame, job.output_spec.fps) - compiled.start_sample;
    let gain = String(clip.gain);
    if (clip.gain_envelope) gain += `*(${envelope(clip.gain_envelope.map(point => ({ frame: boundary(point.frame), gain: point.gain })), "n")})`;
    if (clip.fade_in_frames) gain += `*(${clamp("n", boundary(clip.fade_in_frames))}/${boundary(clip.fade_in_frames)})`;
    if (clip.fade_out_frames) {
      const length = compiled.duration_samples - boundary(clip.duration_frames - clip.fade_out_frames);
      gain += `*(${clamp(`${compiled.duration_samples}-n`, length)}/${length})`;
    }
    if (track.ducking) for (const range of track.ducking.ranges) {
      const duck = track.ducking; const start = compositionSampleBoundary(range.start_frame, job.output_spec.fps); const end = compositionSampleBoundary(range.start_frame + range.duration_frames, job.output_spec.fps);
      const attack = compositionSampleBoundary(range.start_frame + duck.attack_frames, job.output_spec.fps) - start;
      const release = end - compositionSampleBoundary(range.start_frame + range.duration_frames - duck.release_frames, job.output_spec.fps);
      const clock = `(n+${compiled.start_sample})`;
      const rampIn = attack ? `(${1 - duck.gain})*(1-${clamp(`${clock}-${start}`, attack)}/${attack})` : "0";
      const rampOut = release ? `(${1 - duck.gain})*(1-${clamp(`${end}-${clock}`, release)}/${release})` : "0";
      gain += `*if(gte(${clock},${start})*lt(${clock},${end}),${duck.gain}+${rampIn}+${rampOut},1)`;
    }
    const adjust = compiled.terminal_adjustment_samples > 0 ? `,apad=pad_len=${compiled.terminal_adjustment_samples}` : "";
    const output = `audio${i}`; labels.push(output);
    graph.push(`[${indexes.get(compiled.source_id)}:a:0]atrim=start_sample=${compiled.source_start_sample}:end_sample=${compiled.source_start_sample + compiled.source_samples},asetpts=PTS-STARTPTS${adjust},atrim=end_sample=${compiled.duration_samples},aeval=exprs='val(0)*(${gain})|val(1)*(${gain})':c=stereo,adelay=delays=${compiled.start_sample}S:all=1,apad=whole_len=${samples},atrim=end_sample=${samples}[${output}]`);
  }
  graph.push(`${labels.map(label => `[${label}]`).join("")}amix=inputs=${labels.length}:normalize=0:dropout_transition=0,${final?finalAudioFilter+",":""}atrim=end_sample=${samples},asetpts=PTS-STARTPTS[aout]`);
}
