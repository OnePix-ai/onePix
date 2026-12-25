import { useMemo, useState } from "react";
import { applyCreationEdit, CreationEditError, type CreationEdit, type CreationTransition, type VideoCreationDocumentV2 } from "@onepix/domain";
import { useI18n } from "../../localization/LocaleProvider.js";
import type { MessageKey } from "../../localization/catalogs.js";

type FrameEdit = Extract<CreationEdit,{delta_frames:number}>;
type Target = { edit: FrameEdit; label: string; start: number; end?: number };
const modes = ["roll_visual_cut", "slide_visual_clip", "slip_visual_clip", "roll_audio_cut"] as const;

function targets(doc: VideoCreationDocumentV2) {
  const byMode: Record<FrameEdit["type"],Target[]> = {
    roll_visual_cut: [], slide_visual_clip: [], slip_visual_clip: [], roll_audio_cut: [],
  };
  const base = { expected_revision: doc.revision, delta_frames: 0 };
  const clips = doc.timeline.clips;
  const videos = new Set(doc.artifacts.filter(a=>a.kind==="video").map(a=>a.id+"@"+a.revision));
  for (const [i,clip] of clips.entries()) {
    const left = clips[i-1], right = clips[i+1];
    const start = clip.start_frame, end = start + clip.duration_frames;
    if (videos.has(clip.artifact.id+"@"+clip.artifact.revision)) {
      byMode.slip_visual_clip.push({ label: clip.id, start: clip.source_in_frame,
        edit: { ...base, type:"slip_visual_clip", clip_id:clip.id } });
    }
    if (!left || left.start_frame + left.duration_frames !== start) continue;
    byMode.roll_visual_cut.push({ label: left.id + " → " + clip.id, start,
      edit: { ...base, type:"roll_visual_cut", left_clip_id:left.id, right_clip_id:clip.id } });
    if (right && end === right.start_frame) {
      byMode.slide_visual_clip.push({ label: left.id + " · " + clip.id + " · " + right.id, start, end,
        edit: { ...base, type:"slide_visual_clip", left_clip_id:left.id, clip_id:clip.id, right_clip_id:right.id } });
    }
  }
  const single = new Map<number, VideoCreationDocumentV2["audio_tracks"]>();
  for (const track of doc.audio_tracks) {
    if (track.role !== "source" || track.clips.length !== 1) continue;
    const frame = track.clips[0]!.start_frame;
    const at = single.get(frame) ?? [];
    at.push(track);
    single.set(frame,at);
  }
  for (const track of doc.audio_tracks) {
    if (track.role !== "source") continue;
    if (track.clips.length === 1) {
      const left = track.clips[0]!;
      const start = left.start_frame + left.duration_frames;
      for (const next of single.get(start) ?? []) {
        const right = next.clips[0]!;
        byMode.roll_audio_cut.push({ label:track.id+" → "+next.id, start,
          edit:{ ...base, type:"roll_audio_cut", track_id:track.id, right_track_id:next.id, left_clip_id:left.id, right_clip_id:right.id } });
      }
    }
    for (const [i,clip] of track.clips.entries()) {
      const left = track.clips[i-1];
      if (!left || left.start_frame + left.duration_frames !== clip.start_frame) continue;
      byMode.roll_audio_cut.push({ label: track.id + " · " + left.id + " → " + clip.id, start: clip.start_frame,
        edit: { ...base, type:"roll_audio_cut", track_id: track.id, left_clip_id:left.id, right_clip_id:clip.id } });
    }
  }
  return byMode;
}

function preview(doc: VideoCreationDocumentV2, target: Target, delta: number, keep: boolean): {
  transitions: CreationTransition[]; request: FrameEdit; valid: boolean; message?: MessageKey;
} {
  const edit = target.edit;
  const ids = new Set([
    ...("left_clip_id" in edit ? [edit.left_clip_id,edit.right_clip_id] : []),
    ...("clip_id" in edit ? [edit.clip_id] : []),
  ]);
  const transitions = edit.type === "roll_audio_cut" ? [] : (doc.timeline.transitions ?? [])
    .filter(transition => ids.has(transition.left_clip_id) || ids.has(transition.right_clip_id));
  const request: FrameEdit = { ...edit, delta_frames:delta,
    ...(transitions.length && keep ? {preserve_transitions:true as const} : {}) };
  const result = { transitions, request };
  if (!delta) return { ...result, valid:false };
  try {
    // Preview the same immutable edit used by the CLI and task service.
    applyCreationEdit(doc, request);
    return { ...result, valid:true };
  } catch (error) {
    const message = error instanceof CreationEditError && error.code === "LOCKED" ? "creation.precision.locked"
      : error instanceof CreationEditError && error.code === "DEPENDENCY_CONFLICT" ? "creation.precision.conflict"
      : "creation.precision.invalid";
    return { ...result, valid:false, message };
  }
}

export function PrecisionEditControls({document:doc, disabled, save}: {
  document:VideoCreationDocumentV2; disabled:boolean; save:(edit:CreationEdit)=>void;
}) {
  const {t} = useI18n();
  const options = useMemo(()=>targets(doc),[doc]);
  const available = modes.filter(mode=>options[mode].length);
  const [kind,setKind] = useState<FrameEdit["type"] | undefined>(available[0]);
  const [index,setIndex] = useState(0);
  const [value,setValue] = useState("");
  const [keep,setKeep] = useState(false);
  const target = kind && options[kind][index];
  const delta = Number(value);
  const result = useMemo(()=>target && preview(doc,target,delta,keep),[doc,target,delta,keep]);
  if (!target || !kind || !result) return null;
  const point = (d:number) => target.end === undefined ? String(target.start+d) : (target.start+d)+"–"+(target.end+d);
  return <details className="creation-overlay-panel">
    <summary>{t("creation.precision.title")}</summary>
    <fieldset disabled={disabled}>
      <label>{t("creation.precision.mode")}<select value={kind} onChange={event=>{
        const mode=available.find(candidate=>candidate===event.target.value);
        if(mode) {setKind(mode);setIndex(0);setKeep(false);}
      }}>{available.map(mode=><option key={mode} value={mode}>{t(`creation.precision.${mode}`)}</option>)}</select></label>
      <label>{t("creation.precision.target")}<select value={index} onChange={event=>{
        setIndex(Number(event.target.value));setKeep(false);
      }}>{options[kind].map((item,i)=><option key={i} value={i}>{item.label} · {item.start}</option>)}</select></label>
      <label>{t("creation.precision.delta")} <input type="number" step={1} value={value}
        onChange={event=>setValue(event.target.value)} /></label>
      {result.transitions.length>0 && <label><input type="checkbox" checked={keep} onChange={event=>setKeep(event.target.checked)} />
        {t("creation.precision.keep",{ids:result.transitions.map(item=>item.id).join(", ")})}</label>}
      <p>{t("creation.precision.help")}</p>
      <div className="creation-actions">
        <button type="button" disabled={!result.valid || disabled} onClick={()=>save(result.request)}>{t("creation.precision.apply")}</button>
        <output aria-live="polite">{result.valid ? point(0)+" → "+point(delta) : result.message ? t(result.message) : null}</output>
      </div>
    </fieldset>
  </details>;
}
