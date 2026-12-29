import { canonicalCreationValue, type CreationSessionStore, type CreationStateV2 } from "@onepix/application";
import { creationAudioLockConflicts, type ArtifactRef, type TaskMessageImage, type VideoCreationDocumentV2 } from "@onepix/domain";

type FrameSpan = { start_frame: number; duration_frames: number };
type Focus = { frames: number[]; shot_ids: string[]; kind: "audio" | "caption" | "visual" | "mixed"; audio_ranges?: FrameSpan[] };
type Clip = VideoCreationDocumentV2["timeline"]["clips"][number];
type AudioClip = VideoCreationDocumentV2["audio_tracks"][number]["clips"][number];
const same = (left: unknown, right: unknown) => canonicalCreationValue(left) === canonicalCreationValue(right);
const endsAt = (clip: { start_frame: number; duration_frames: number }) => clip.start_frame + clip.duration_frames;
const contains = (clip: Clip, frame: number) => frame >= clip.start_frame && frame < endsAt(clip);

function timeRanges(text: string): [number, number][] {
  const ranges: [number, number][] = [];
  for (const match of text.matchAll(/(?<![\d:.])(?:(\d{1,3}):([0-5]\d(?:\.\d{1,3})?)|(\d+(?:\.\d{1,3})?)(?:\s*[-–—至到]\s*(\d+(?:\.\d{1,3})?))?\s*(?:秒|s\b))/giu)) {
    const first = match[1] ? Number(match[1]) * 60 + Number(match[2]) : Number(match[3]);
    ranges.push([first, match[4] ? Number(match[4]) : first]);
  }
  return ranges;
}

/** A screenshot is a clock anchor only when it identifies an exact current render or selected source. */
export function deriveFeedbackFocus(
  doc: VideoCreationDocumentV2,
  request: { text: string; images?: readonly TaskMessageImage[] | undefined },
  rendered: readonly ArtifactRef[] = [],
): Focus | undefined {
  const { text } = request;
  const repair = text.split(/(?:再|并|然后)\s*(?:复核|核对|检查|审查)|(?:then|and)\s+(?:review|verify|check)/iu)[0]!;
  if (!/(修|改|调|补|纠正|去掉|换|不一[样致]|读错|没[有声]|无音|太[小大亮暗]|[偏过]弱|\b(?:fix|change|correct|remove|replace|adjust|missing)\b)/iu.test(repair) ||
      /全[片部程]|每[一个]|所有|其[他余]|整体|之后|以后|之前|\b(?:all|throughout|whole|every|the rest|entire)\b/iu.test(repair)) return;

  const fps = doc.brief.output.fps.numerator / doc.brief.output.fps.denominator;
  const toFrame = (seconds: number) => Math.floor(seconds * fps + 1e-8);
  const times = timeRanges(repair);
  const ranges = times.map(([first, last]) => [toFrame(first), toFrame(last)] as const);
  const shots = new Set<string>();
  const frames = new Set<number>();
  const add = (start: number, end: number) => {
    const clips = doc.timeline.clips.filter(clip => clip.start_frame <= end && endsAt(clip) > start);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end ||
        !clips.some(clip => contains(clip, start)) || !clips.some(clip => contains(clip, end))) return false;
    clips.forEach(clip => shots.add(clip.shot_id));
    frames.add(start);
    frames.add(end);
    return true;
  };
  if (ranges.length) {
    if (ranges.length > 64 || ranges.some(([start, end]) => !add(start, end))) return;
  } else {
    for (const image of request.images ?? []) {
      const frame = image.frame;
      if (!frame?.artifact || frame.document_revision !== doc.revision) continue;
      const sourceFrame = toFrame(frame.timestamp_ms / 1000);
      if (rendered.some(ref => same(ref, frame.artifact))) {
        const currentFrame = frame.fps === fps && frame.frame_index !== undefined &&
          Math.abs(frame.frame_index - sourceFrame) <= 1 ? frame.frame_index : sourceFrame;
        if (!add(currentFrame, currentFrame)) return;
        continue;
      }
      const selectedSources = doc.artifacts.filter(artifact => artifact.kind === "video" && same(artifact.content, frame.artifact));
      const matches = doc.timeline.clips.filter(clip =>
        selectedSources.some(artifact => artifact.id === clip.artifact.id && artifact.revision === clip.artifact.revision) &&
        sourceFrame >= clip.source_in_frame && sourceFrame - clip.source_in_frame < clip.duration_frames);
      if (matches.length !== 1) continue;
      const clip = matches[0]!;
      const projected = clip.start_frame + sourceFrame - clip.source_in_frame;
      if (!add(projected, projected)) return;
    }
  }
  if (!shots.size || shots.size > 64) return;
  const audio = /音[频量质轨节]|对白|底声|配音|响度|声[音线]|读音|读错|发音|正音|[口嘴]型|\b(?:audio|voice|pronunciation|loudness|dialogue)\b/iu.test(repair);
  const caption = /字[幕体母号]|字[样色]|\b(?:captions?|subtitles?)\b/iu.test(repair);
  const visual = /船[只型样]|洞箫|镜头|[光画色]线|画面|远景|跳切|\b(?:visual|camera|lighting|framing)\b/iu.test(repair);
  const kind = Number(audio) + Number(caption) + Number(visual) > 1
    ? "mixed" : audio ? "audio" : caption ? "caption" : visual ? "visual" : "mixed";
  const audio_ranges: FrameSpan[] = [];
  if (audio && times.length && times.every(([first, last]) => first < last)) {
    const intervals = times.map(([first, last]) => [toFrame(first), Math.ceil(last * fps - 1e-8)] as const)
      .sort(([left], [right]) => left - right);
    for (const [start, end] of intervals) {
      const previous = audio_ranges.at(-1);
      if (previous && start <= endsAt(previous)) previous.duration_frames = Math.max(endsAt(previous), end) - previous.start_frame;
      else if (end > start) audio_ranges.push({ start_frame: start, duration_frames: end - start });
    }
  }
  return { frames: [...frames].sort((a, b) => a - b), shot_ids: [...shots], kind, ...(audio_ranges.length ? { audio_ranges } : {}) };
}

export async function feedbackFocusForState(
  state: CreationStateV2,
  request: Parameters<typeof deriveFeedbackFocus>[1],
  store?: Pick<CreationSessionStore, "getDocument">,
) {
  const doc = state.document;
  if (doc.work_kind !== "video") return;
  const rendered: ArtifactRef[] = [];
  const phase = state.production_phase;
  if (phase?.preview && phase.review.document_revision === doc.revision) rendered.push(phase.preview);
  if (state.current_quality?.document_revision === doc.revision) rendered.push(state.current_quality.output);
  if (!store || !request.images?.length) return deriveFeedbackFocus(doc, request, rendered);
  // Several frames may refer to one archived render. Share only that immutable
  // revision comparison for this request; verify each frame's own output below.
  const matches = new Map<number, Promise<boolean>>();
  const images = await Promise.all(request.images.map(async image => {
    const frame = image.frame;
    if (!frame?.artifact || frame.document_revision === undefined || frame.document_revision === doc.revision) return image;
    let match = matches.get(frame.document_revision);
    if (!match) {
      match = store.getDocument(state.session.task_session_id, frame.document_revision)
        .then(archived => archived?.work_kind === "video" && same({ ...archived, revision: doc.revision }, doc), () => false);
      matches.set(frame.document_revision, match);
    }
    if (!await match) return image;
    if (state.quality_reports?.some(report => report.document_revision === frame.document_revision && same(report.output, frame.artifact))) rendered.push(frame.artifact);
    return { ...image, frame: { ...frame, document_revision: doc.revision } };
  }));
  return deriveFeedbackFocus(doc, { ...request, images }, rendered);
}

function gainSegment(points: NonNullable<AudioClip["gain_envelope"]>, frame: number) {
  const index = points.findIndex(point => point.frame > frame);
  if (index < 0) return points.at(-1)?.gain ?? 1;
  const right = points[index]!;
  const left = points[index - 1];
  return !left || left.gain === right.gain ? right.gain : [left, right];
}

/** Outside the focused shots, a crossing clip must still render the same sample-domain curve.
 * Constants may have redundant knots; a varying segment must retain both exact original knots. */
function preservesOutsideAudio(before: AudioClip, after: AudioClip, ranges: readonly FrameSpan[]): boolean {
  if (same(before, after)) return true;
  if (before.sample_timing || after.sample_timing) return false;
  const { gain_envelope: original = [], ...originalClip } = before;
  const { gain_envelope: revised = [], ...revisedClip } = after;
  if (!same(originalClip, revisedClip)) return false;
  const focus = ranges.map(range => ({
    from: Math.max(0, range.start_frame - before.start_frame),
    to: Math.min(before.duration_frames, endsAt(range) - before.start_frame),
  })).filter(range => range.from < range.to);
  const anchors = [...new Set([0, before.duration_frames, ...focus.flatMap(range => [range.from, range.to]),
    ...original.map(point => point.frame), ...revised.map(point => point.frame)])].sort((a, b) => a - b);
  return anchors.slice(0, -1).every((from, index) => {
    const to = anchors[index + 1]!;
    return focus.some(range => from >= range.from && to <= range.to) ||
      same(gainSegment(original, from), gainSegment(revised, from));
  });
}

export function assertFocusedFeedbackRevision(before: VideoCreationDocumentV2, after: VideoCreationDocumentV2, focus: Focus | undefined) {
  if (!focus) return;
  const fail = () => { throw Error("feedback_scope_exceeded"); };
  const targets = new Set(focus.shot_ids);
  const ranges = focus.audio_ranges ?? before.timeline.clips.filter(clip => targets.has(clip.shot_id));
  if (!same(before.brief, after.brief) || !same(before.delivery_fps, after.delivery_fps) || !same(before.continuity, after.continuity) ||
      !same(before.production, after.production) || !same(before.resource_bindings, after.resource_bindings) ||
      !same(before.style_selection, after.style_selection) ||
      !same(before.shots.map(shot => shot.id), after.shots.map(shot => shot.id)) ||
      !same(before.timeline.transitions, after.timeline.transitions) ||
      before.artifacts.some(artifact => !same(artifact, after.artifacts.find(candidate =>
        candidate.id === artifact.id && candidate.revision === artifact.revision)))) fail();

  for (const [index, old] of before.shots.entries()) {
    const next = after.shots[index]!;
    if (!targets.has(old.id) || focus.kind === "audio") {
      if (!same(old, next)) fail();
    } else if (focus.kind === "caption") {
      const { caption: _caption, caption_timing: _timing, dialogue_captions: _cues, ...rest } = old;
      const { caption: _nextCaption, caption_timing: _nextTiming, dialogue_captions: _nextCues, ...nextRest } = next;
      if (!same(rest, nextRest)) fail();
    }
  }
  const clock = (clip: Clip) => ({ id: clip.id, shot_id: clip.shot_id, start_frame: clip.start_frame, duration_frames: clip.duration_frames });
  if (!same(before.timeline.clips.map(clock), after.timeline.clips.map(clock))) fail();
  for (const [index, clip] of before.timeline.clips.entries()) {
    if ((!targets.has(clip.shot_id) || focus.kind === "audio" || focus.kind === "caption") &&
        !same(clip, after.timeline.clips[index])) fail();
  }

  if (focus.kind === "caption" || focus.kind === "visual") {
    if (!same(before.audio_tracks, after.audio_tracks)) fail();
    return;
  }
  if (creationAudioLockConflicts(before, after).length) fail();
  const inScope = (clip: AudioClip) => {
    const start = clip.sample_timing ? clip.sample_timing.start_sample / 48000 * before.brief.output.fps.numerator / before.brief.output.fps.denominator : clip.start_frame;
    const end = clip.sample_timing ? (clip.sample_timing.start_sample + clip.sample_timing.duration_samples) / 48000 * before.brief.output.fps.numerator / before.brief.output.fps.denominator : endsAt(clip);
    const covered = ranges.reduce((sum, range) => sum + Math.max(0, Math.min(end, endsAt(range)) - Math.max(start, range.start_frame)), 0);
    return end > start && covered === end - start;
  };
  for (const track of before.audio_tracks) {
    const next = after.audio_tracks.find(candidate => candidate.id === track.id);
    if (!next || !same({ ...next, clips: [] }, { ...track, clips: [] })) fail();
    const originalOutside = track.clips.filter(clip => !inScope(clip));
    const revisedOutside = next!.clips.filter(clip => !inScope(clip));
    if (originalOutside.length !== revisedOutside.length ||
        originalOutside.some((clip, index) => !preservesOutsideAudio(clip, revisedOutside[index]!, ranges))) fail();
  }
  if (after.audio_tracks.some(track => !before.audio_tracks.some(original => original.id === track.id) &&
      (track.ducking || track.clips.some(clip => !inScope(clip))))) fail();
}

export function projectProductionContinuation(state: Pick<CreationStateV2, "document"> & { production_phase?: Pick<NonNullable<CreationStateV2["production_phase"]>, "production"> | undefined }) {
  const { document, production_phase } = state;
  if (document.work_kind !== "video") return;
  const sealed = production_phase?.production;
  const plan = sealed?.work.id === document.id && sealed.work.revision === document.revision ? sealed : undefined;
  const expectedShots = plan?.effective.shots ?? document.shots;
  if (!expectedShots.length || expectedShots.length > 64) return;

  const reuse = [];
  const pending = [];
  const shots = [];
  const prefix: string[] = [];
  let start = 0;
  let prefixEnd = 0;
  for (const expected of expectedShots) {
    const shot = document.shots.find(candidate => candidate.id === expected.id);
    const clips = document.timeline.clips.filter(candidate => candidate.shot_id === expected.id);
    const clip = clips[0];
    const selected = shot?.selected_visual;
    const artifact = selected ? document.artifacts.find(candidate => candidate.id === selected.id && candidate.revision === selected.revision) : undefined;
    const motion = expected.visual_motion ?? shot?.visual_motion;
    const native = motion?.kind === "native_video" ||
      (expected.visual_requirement?.motion === "required" || shot?.visual_requirement?.motion === "required") && motion?.kind !== "image_pan_zoom";
    const clock = { shot_id: expected.id, start_frame: clip?.start_frame ?? start, duration_frames: expected.duration_frames, source_in_frame: clip?.source_in_frame ?? 0 };
    start += expected.duration_frames;
    // A valid multi-clip shot can be composed as authored. It has no single reuse range for continuation.
    const selectionMatches = selected && clips.every(candidate => same(selected, candidate.artifact));
    const status = !clip || !artifact ? "missing" :
      !selectionMatches || artifact.kind !== "video" && artifact.kind !== "image" ? "hold" :
      artifact.placeholder ? "placeholder" : artifact.kind === "image" && native ? "motion_required" :
      artifact.kind === "video" ? "ready_video" : "ready_image";
    const ready = status === "ready_video" || status === "ready_image";
    let nextStart = clock.start_frame;
    const consecutive = clips.every(candidate => {
      const matches = candidate.start_frame === nextStart;
      nextStart = endsAt(candidate);
      return matches;
    });
    const coversShot = ready && clip && consecutive && nextStart - clock.start_frame === clock.duration_frames;
    const singleSourceRange = clips.every(candidate => candidate.source_in_frame === clock.source_in_frame + candidate.start_frame - clock.start_frame);
    const end = clock.start_frame + clock.duration_frames;
    if (coversShot && prefix.length === shots.length && clock.start_frame === prefixEnd) {
      prefix.push(expected.id);
      prefixEnd = end;
    }
    if (coversShot && singleSourceRange && selected) {
      const sources = status === "ready_video" ? document.audio_tracks.filter(track => track.role === "source" &&
        (track.id === `source_${expected.id}` || track.clips.some(audio => same(audio.artifact, selected) && audio.start_frame < end && endsAt(audio) > clock.start_frame))) : [];
      const track = sources.length === 1 ? sources[0] : undefined;
      const audio = track?.clips.length === 1 ? track.clips[0] : undefined;
      const unprocessed = track && !track.ducking && audio && same(audio.artifact, selected) &&
        audio.start_frame === clock.start_frame && audio.duration_frames === clock.duration_frames && audio.source_in_frame === clock.source_in_frame &&
        !audio.fade_in_frames && !audio.fade_out_frames && !audio.gain_envelope?.length;
      const source_audio = unprocessed ? {gain:audio.gain,locked:track.locked} : undefined;
      reuse.push({ ...clock, source_work: selected, ...(source_audio ? { source_audio } : {}) });
    } else if (!coversShot) {
      pending.push(clock);
    }
    shots.push({ ...clock, status: ready && !coversShot ? "hold" as const : status, ...(selectionMatches && selected ? {source_work:selected} : {}) });
  }
  const export_ready = prefix.length === expectedShots.length && expectedShots.length === document.shots.length && prefixEnd === document.brief.output.duration_frames;
  return { document_revision: document.revision, reuse, pending, shots, export_ready,
    ...(prefix.length ? {preview_prefix:{shot_ids:prefix,duration_frames:prefixEnd}} : {}),
    ...(pending[0] ? { next: pending[0] } : {}) };
}
