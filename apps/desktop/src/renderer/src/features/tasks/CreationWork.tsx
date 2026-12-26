import { VideoPlayer, type CapturedVideoFrame } from "../media/VideoPlayer.js";
import { PreviewImage } from "../media/PreviewImage.js";
import {PrecisionEditControls} from "./PrecisionEditControls.js";
import { CreationTextComparison } from "./CreationTextComparison.js";
import {ConversationDetails} from "./ConversationDetails.js";
import {ProductionAssessmentDetails} from "./ProductionAssessmentDetails.js";
import {ProductionWorkDetails} from "./ProductionWorkDetails.js";
import {ShortDramaTitles,ShotCharacterIntroductions} from "./ShortDramaOverlayControls.js";
import type {Translate} from "../../localization/core.js";
import {useI18n} from "../../localization/LocaleProvider.js";
import { useEffect, useState } from "react";
import type { TaskSessionDetailViewV1 } from "@onepix/contracts";
import { creationDeliveryOutput, previewMediaExtensions, type ArtifactRef, type PreviewRef, type CreationEdit, type CreationQualityTargetV2, type CreationQualityFindingV2, type ShotOverlay, type StyleSelection, type TaskTextStyle } from "@onepix/domain";
import type {OnePixApi} from "../../../../preload/api.js";
import type { TaskSessionApi } from "../../../../preload/task-session-api.js";
import { newTaskSessionOperationId } from "./task-session-identities.js";
const previewCache = new WeakMap<TaskSessionApi, Map<string, PreviewRef>>();
type CaptureFeedback = (frame:CapturedVideoFrame, source:{artifact:ArtifactRef;documentRevision:number})=>void|Promise<void>;
interface CreationPreviewProps {
  label?: string;
  api: TaskSessionApi;
  detail: TaskSessionDetailViewV1;
  artifact: ArtifactRef;
  documentRevision?: number | undefined;
  onCaptureFeedback?: CaptureFeedback | undefined;
  saveVideo?: ((artifact:ArtifactRef)=>void|Promise<void>) | undefined;
}
export function CreationPreview({
  api,
  detail,
  artifact,
  documentRevision, onCaptureFeedback, saveVideo, label
}: CreationPreviewProps) {
  const {t}=useI18n();
  const [initialRevision] = useState(detail.creation?.document_revision);
  const producingRevision = documentRevision ?? initialRevision;
  const [open, setOpen] = useState(false);
  const [ref, setRef] = useState<PreviewRef>();
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const key = [detail.task_session_id, producingRevision, artifact.task_id, artifact.id, artifact.kind, artifact.digest].join(":");
  useEffect(() => {
    if (!open || producingRevision === undefined) return;
    let active = true;
    let cache = previewCache.get(api);
    if (!cache) {
      cache = new Map();
      previewCache.set(api, cache);
    }
    const cached = cache.get(key);
    setError(false);
    if (cached && Date.parse(cached.expires_at) > Date.now() + 5000) {
      setRef(cached);
      return;
    }
    setRef(undefined);
    void api.get({
      schema_version: 1,
      task_session_id: detail.task_session_id,
      creation_preview: {
        document_revision: producingRevision,
        artifact
      }
    }).then(result => {
      const grant = result.creation_preview;
      if (!grant || grant.task_id !== artifact.task_id || grant.digest !== artifact.digest ||
          Date.parse(grant.expires_at) <= Date.now() || !((grant.media_type ?? "image/png").startsWith(artifact.kind + "/"))) {
        throw Error("preview_unavailable");
      }
      if (cache.size >= 128) cache.delete(cache.keys().next().value!);
      cache.set(key, grant);
      if (active) setRef(grant);
    }).catch(() => {
      if (active) setError(true);
    });
    return () => {
      active = false;
    };
  }, [api, detail.task_session_id, producingRevision, artifact.task_id, artifact.id, artifact.kind, artifact.digest, key, open, retry]);
  const failed = () => {
    previewCache.get(api)?.delete(key);
    setError(true);
  };
  const type = ref?.media_type ?? "image/png";
  const doc=detail.creation_document;
  const matches = (source: ArtifactRef | undefined) => source?.id === artifact.id && source.task_id === artifact.task_id && source.digest === artifact.digest;
  const rendered=matches(detail.creation?.phase_preview?.preview)||detail.creation?.quality_report?.report.artifacts.some(matches)||
    detail.creation?.phase==="completed"&&matches(detail.creation_production?.final_video);
  const fps=rendered&&doc?.work_kind==="video"&&doc.revision===producingRevision?creationDeliveryOutput(doc).fps:undefined;
  const sourceMuted=Boolean(detail.creation_production&&artifact.kind==="video"&&artifact.digest!==detail.creation_production.final_video?.digest&&!detail.creation_production.series?.episodes.some(row=>row.content?.final_video?.digest===artifact.digest));
  const url = ref && `onepix-media://${ref.id}/${ref.digest}.${previewMediaExtensions[type]}`;
  return <details className="creation-preview-disclosure" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{label ?? t("creation.work.preview",{kind:t(`creation.work.media.${artifact.kind}`)})}</summary>
    {open ? error ? <p role="status">{t("creation.work.previewUnavailable")}<button className="secondary-button" onClick={() => setRetry(value => value + 1)}>{t("creation.work.previewRetry")}</button></p> : !url ? <p role="status">{t("creation.work.previewLoading")}</p> : <figure className="creation-preview">
        {type.startsWith("image/") ? <PreviewImage src={url} alt={label ?? t("creation.work.previewAlt")} expiresAt={ref!.expires_at} onError={failed} /> : type.startsWith("audio/") ? <audio src={url} controls preload="metadata" onError={failed} /> : <VideoPlayer src={url} label={t("creation.work.previewAlt")} muted={sourceMuted} fps={fps} seams={fps?detail.creation_seams:undefined} onError={failed} onCapture={onCaptureFeedback&&producingRevision!==undefined ? frame=>onCaptureFeedback(frame,{artifact,documentRevision:producingRevision}) : undefined} onDownload={saveVideo ? ()=>saveVideo(artifact):undefined} />}
        <figcaption>{t("creation.work.previewRevision",{revision:producingRevision??""})}{sourceMuted?` · ${t("creation.production.sourceMuted")}`:""}</figcaption>
      </figure> : null}
  </details>;
}
type CreationDocument = Extract<NonNullable<TaskSessionDetailViewV1["creation_document"]>,{work_kind:"video"}>;
function qualityCategoryLabels(t:Translate): Record<CreationQualityFindingV2["category"], string> {return {
  "output-profile": t("creation.work.category.output-profile"), timeline: t("creation.work.category.timeline"), "text-bounds": t("creation.work.category.text-bounds"),
  "placeholder-copy": t("creation.work.category.placeholder-copy"), "blank-frames": t("creation.work.category.blank-frames"), "visual-content": t("creation.work.category.visual-content"),
  continuity: t("creation.work.category.continuity"), "voice-configuration": t("creation.work.category.voice-configuration"), "audio-content": t("creation.work.category.audio-content"),
  "source-claims": t("creation.work.category.source-claims"), script: t("creation.work.category.script"), capability: t("creation.work.category.capability")
};}
function qualityTargetLabel(doc: CreationDocument, target: CreationQualityTargetV2,t:Translate): string {
  if (target.kind === "work" && target.id === doc.id) return t("creation.work.whole");
  if (target.kind === "shot") {
    const index = doc.shots.findIndex(shot => shot.id === target.id);
    if (index >= 0) return t("creation.work.shot",{index:index+1});
  }
  if (target.kind === "cue") {
    for (const [index, shot] of doc.shots.entries()) {
      const cueIndex=shot.dialogue_captions?.cues.findIndex(cue=>target.id===`dialogue:${cue.utterance_id}`)??-1;
      if(cueIndex>=0)return `${t("creation.work.shotCaption",{index:index+1})} · ${cueIndex+1}`;
      if (target.id === `caption:${shot.id}`) return t("creation.work.shotCaption",{index:index+1});
      if (target.id === `title:${shot.id}`) return t("creation.work.shotTitle",{index:index+1});
    }
  }
  if (target.kind === "clip") {
    const clip = doc.timeline.clips.find(clip => clip.id === target.id);
    const index = doc.shots.findIndex(shot => shot.id === clip?.shot_id);
    if (index >= 0) return t("creation.work.shotClip",{index:index+1});
  }
  if (target.kind === "track") {
    const index = doc.audio_tracks.findIndex(track => track.id === target.id), track = doc.audio_tracks[index];
    if (track) return `${({dialogue:t("creation.work.audio.dialogue"),narration:t("creation.work.audio.narration"),music:t("creation.work.audio.music"),effect:t("creation.work.audio.effect"),source:t("creation.work.audio.source")} as const)[track.role]} ${index + 1}`;
  }
  return t("creation.work.targetUnknown");
}
function artifactLabel(doc: CreationDocument, artifact: CreationDocument["artifacts"][number], index: number,t:Translate): string {
  if (artifact.kind === "text") return t("creation.work.scriptArtifact");
  const matches = (ref: { id: string; revision: number } | undefined) =>
    ref?.id === artifact.id && ref.revision === artifact.revision;
  const labels: string[] = [];
  doc.shots.forEach((shot, shotIndex) => {
    if (shot.candidates.some(matches) || matches(shot.selected_visual)) {
      labels.push(t("creation.work.candidateArtifact",{index:shotIndex+1,kind:t(`creation.work.media.${artifact.kind as "video"|"image"}`),selected:matches(shot.selected_visual)?t("creation.work.selected"):""}));
    }
  });
  doc.audio_tracks.forEach(track => {
    if (track.clips.some(clip => matches(clip.artifact))) labels.push(track.role === "dialogue" ? t("creation.work.audio.dialogue") : track.role === "narration" ? t("creation.work.audio.narration") : track.role === "music" ? t("creation.work.audio.music") : track.role === "effect" ? t("creation.work.audio.effect") : t("creation.work.audio.original"));
  });
  return [...new Set(labels)].join(t("creation.source.separator")) || `${artifact.kind === "image" ? t("creation.work.artifact.image") : artifact.kind === "audio" ? t("creation.work.artifact.audio") : t("creation.work.artifact.video")} ${index + 1}`;
}

function textStyleDetails(t: Translate, style: TaskTextStyle | undefined): string[] {
  return [
    style?.color === undefined ? undefined : t("creation.work.textColor", { color: style.color }),
    style?.size_px === undefined ? undefined : t("creation.work.textSize", { size: style.size_px }),
    style?.weight === undefined ? undefined : t("creation.work.textWeight", { weight: style.weight }),
    style?.italic === undefined ? undefined : t(style.italic ? "creation.work.textItalic" : "creation.work.textUpright"),
  ].filter(item => item !== undefined);
}

function WorkTextStyle({ selection }: { selection: StyleSelection | undefined }) {
  const { t } = useI18n();
  if (!selection) return null;
  const legacyTitle = selection.title_font && t(`styleAssets.titleFont.${selection.title_font}`);
  const titleDetails = textStyleDetails(t, selection.title_typography);
  const title = [selection.title_font_pin?.name ?? legacyTitle, ...titleDetails].filter(Boolean).join(" · ");
  const captions = [selection.subtitle_font_pin?.name, ...textStyleDetails(t, selection.subtitle_typography)].filter(Boolean).join(" · ");
  return <>
    {selection.title_font_pin || titleDetails.length ? <p className="creation-work-status">{t("creation.work.titleTypography", { settings: title })}</p>
      : legacyTitle ? <p className="creation-work-status">{t("creation.work.plannedTitleFont", { font: legacyTitle })}</p> : null}
    {captions ? <p className="creation-work-status">{t("creation.work.subtitleTypography", { settings: captions })}</p> : null}
  </>;
}

function CreationHistoryButtons({work, busy, onAction}: {
  work: NonNullable<TaskSessionDetailViewV1["creation"]>;
  busy: boolean;
  onAction: (kind: "creationUndo" | "creationRedo") => void;
}) {
  const {t}=useI18n();
  return <>
    <button className="secondary-button" disabled={busy || work.work_actions?.undo !== true} onClick={() => onAction("creationUndo")}>{t("creation.work.undo")}</button>
    <button className="secondary-button" disabled={busy || work.work_actions?.redo !== true} onClick={() => onAction("creationRedo")}>{t("creation.work.redo")}</button>
  </>;
}

export function CreationWork({
  api,
  detail,
  busy,
  reviewBusy = busy,
  apply,
  onFeedback,workspace,onOpenTaskSession,onContinue,continueLabel,continueDisabled,continueBusy,onCaptureFeedback
}: {
  api: TaskSessionApi;
  detail: TaskSessionDetailViewV1;
  busy: boolean;
  reviewBusy?: boolean;
  apply: (action: () => Promise<TaskSessionDetailViewV1>, originalOperationId?: string) => void;
  onFeedback: (text: string) => void;
  onCaptureFeedback?: CaptureFeedback | undefined;
  onContinue?: (() => void) | undefined;
  continueLabel?: string | undefined;
  continueDisabled?: boolean | undefined;
  continueBusy?: boolean | undefined;
  onOpenTaskSession?:((id:string)=>void)|undefined;
  workspace?:Pick<OnePixApi["project"],"onFilesChanged">;
}) {
  const {t,locale}=useI18n();
  const work = detail.creation,
    doc = detail.creation_document?.work_kind==="video"?detail.creation_document:undefined;
  const [selected, setSelected] = useState<string[]>([]),
    [dragged, setDragged] = useState<string>(),
    [from, setFrom] = useState(0),
    [to, setTo] = useState(0),
    [feedback, setFeedback] = useState("");
  const [staleSources,setStaleSources]=useState<Set<string>>(new Set());
  const sourceVersions=JSON.stringify(detail.creation_source_links?.map(source=>[source.adoption_id,source.refresh_revision]));
  useEffect(()=>{setStaleSources(new Set());},[detail.task_session_id,detail.project_id,sourceVersions]);
  useEffect(()=>{
    let active=true;
    const unsubscribe=workspace?.onFilesChanged?.(detail.project_id?{kind:"project",project_id:detail.project_id}:{kind:"global"},paths=>{
      if(!active)return;
      const affected=detail.creation_source_links?.filter(source=>!paths||paths.some(path=>[source.path,source.original_path].some(locator=>locator!==undefined&&(path===locator||locator.startsWith(path+"/")||path.startsWith(locator+"/"))))).map(source=>source.adoption_id)??[];
      if(affected.length)setStaleSources(current=>new Set([...current,...affected]));
    });
    return ()=>{active=false;unsubscribe?.();};
  },[workspace,detail.task_session_id,detail.project_id,sourceVersions]);
  if(detail.creation_history)return <ConversationDetails ownerKey={detail.task_session_id} title={detail.creation_history.title??detail.display_title} summary={t("creation.work.historyReadOnly")}><p>{t("creation.work.historyReadOnly")}</p></ConversationDetails>;
  if(work&&detail.creation_document&&detail.creation_document.work_kind!=="video")return <ProductionWorkSummary api={api} detail={detail} document={detail.creation_document} busy={busy} apply={apply} onOpenTaskSession={onOpenTaskSession} onContinue={onContinue} continueDisabled={continueDisabled} continueBusy={continueBusy} continueLabel={continueLabel}/>;
  // Source adoption can need recovery before it adds anything to the document.
  // Keep the existing work controls available throughout that preparation.
  if (!work || !doc) return null;
  const base = () => ({
    schema_version: 1 as const,
    task_session_id: detail.task_session_id,
    expected_revision: work.aggregate_revision,
    document_revision: doc.revision,
    operation_id: newTaskSessionOperationId()
  });
  const edit = (value: CreationEdit) => {
    const request = {
      ...base(),
      edit: value
    };
    apply(() => api.creationEdit(request), request.operation_id);
  };
  const showDramaOverlayControls = doc.production?.recipe.id === "short-drama";
  const overlaysDisabled = busy || detail.phase === "running";
  const saveDramaOverlays = (shot_id: string, overlays: ShotOverlay[]) => {
    edit({ type: "set_short_drama_overlays", expected_revision: doc.revision, shot_id, overlays });
  };
  const history = (kind: "creationUndo" | "creationRedo" | "creationContinue") => {
    if(kind==="creationContinue"&&onContinue){onContinue();return;}
    const request = base();
    apply(() => api[kind](request), request.operation_id);
  };
  const confirm = () => {
    if (!work.pending_review) return;
    const request = {
      ...base(),
      review_id: work.pending_review.id,
      stage: work.pending_review.stage
    };
    apply(() => api.creationConfirmReview(request), request.operation_id);
  };
  const move = (id: string, target: string) => {
    const order = doc.shots.map(s => s.id);
    order.splice(order.indexOf(id), 1);
    order.splice(order.indexOf(target), 0, id);
    edit({
      type: "reorder_shots",
      expected_revision: doc.revision,
      shot_ids: order
    });
  };
  const resumeDisabled = continueDisabled ?? (work.work_actions?.continue === false || work.phase === "completed");
  const historyActions = <>
    <CreationHistoryButtons work={work} busy={busy} onAction={history} />
    <button className="secondary-button" disabled={(continueBusy ?? busy) || resumeDisabled} onClick={() => history("creationContinue")}>{continueLabel ?? t("creation.work.continue")}</button>
  </>;
  const reviewAction = work.pending_review ? <button className="secondary-button" disabled={reviewBusy} onClick={confirm}>{t("creation.work.confirm")}</button> : null;
  return <ConversationDetails actions={<>{historyActions}{reviewAction}</>} ownerKey={detail.task_session_id} title={t("creation.work.summary",{revision:doc.revision,stage:work.current_stage})} summary={work.pending_review ? t("creation.work.stageReview") : undefined}>{close=>{
   const candidateImages = new Map<string,ArtifactRef>();
   for (const item of doc.artifacts) {
     if (item.kind === "image") candidateImages.set(`${item.id}:${item.revision}`,item.content);
   }
   const captureFromWork:CaptureFeedback|undefined=onCaptureFeedback?async(frame,source)=>{
     await onCaptureFeedback(frame,source);
     close();
   }:undefined;
   return <section className="creation-work">
 {work.orchestration_budget&&(work.orchestration_budget.remaining_model_calls!==null||work.orchestration_budget.remaining_tool_calls!==null||work.orchestration_budget.remaining_active_ms!=null)?<p className="creation-work-status">{t("creation.remainingCalls",{models:work.orchestration_budget.remaining_model_calls??t("settings.task.unlimited"),tools:work.orchestration_budget.remaining_tool_calls??t("settings.task.unlimited")})}{work.orchestration_budget.remaining_active_ms==null?null:<> · {t("creation.remainingTime",{seconds:Math.ceil(work.orchestration_budget.remaining_active_ms/1000)})}</>}</p>:null}
    {detail.creation_style_provenance?<p className="creation-work-status">{detail.creation_style_provenance.source==="product_fallback"?t("creation.work.styleFallback"):detail.creation_style_provenance.source==="explicit"?t("creation.work.styleExplicit"):t("creation.work.styleDefault")} · {detail.creation_style_provenance.ref.id}{detail.creation_style_provenance.automatic_context_suppressed?t("creation.work.styleSuppressed"):""}</p>:null}
 <WorkTextStyle selection={doc.style_selection} />
 {doc.revision > 0 && <CreationTextComparison key={"compare:" + detail.task_session_id + ":" + doc.revision} api={api} taskId={detail.task_session_id} work={doc}/>}
 {doc.delivery_fps ? <p className="creation-work-status">{t("creation.work.deliveryFps", {fps:(doc.delivery_fps.numerator/doc.delivery_fps.denominator).toLocaleString(locale,{maximumFractionDigits:3})})}</p> : null}
 <ProductionWorkDetails api={api} detail={detail} onOpenTaskSession={onOpenTaskSession}/>
 {showDramaOverlayControls && <ShortDramaTitles document={doc} displayTitle={detail.display_title} episodePresentation={detail.creation_production?.episode_presentation} disabled={overlaysDisabled} save={saveDramaOverlays} />}
 {detail.creation_source_links?.length?<section aria-label={t("creation.source.title")}><h4>{t("creation.source.title")}</h4><p>{t("creation.source.notice")}</p>{detail.creation_source_links.map(source=><details key={source.adoption_id}><summary>{source.path} · {staleSources.has(source.adoption_id)?t("creation.source.stale"):t(`creation.source.${source.status}`)}</summary>{source.checked_at?<p>{t("creation.source.checked",{time:source.checked_at})}</p>:null}<p>{t("creation.source.affected",{shots:source.affected_shots.length?source.affected_shots.map(id=>doc.shots.findIndex(shot=>shot.id===id)+1).join(t("creation.source.separator")):t("creation.source.none")})}</p>{source.snapshot_status==="retained"&&source.artifact?<CreationPreview onCaptureFeedback={captureFromWork} api={api} detail={detail} artifact={source.artifact}/>:<p role="alert">{t("creation.source.repair")}</p>}<button disabled={reviewBusy||source.snapshot_status!=="retained"} onClick={()=>{close();onFeedback(t("creation.source.request",{path:source.path,id:source.adoption_id,revision:source.refresh_revision}));}}>{t("creation.source.refresh")}</button></details>)}{detail.creation_source_links_truncated?<p>{t("creation.source.truncated")}</p>:null}</section>:null}
 <label>{t("creation.work.policy")}<select disabled={busy} value={work.current_mode} onChange={event => {
        const mode = event.target.value as "direct" | "plan_review" | "interactive";
        const request = {
          schema_version: 1 as const,
          task_session_id: detail.task_session_id,
          expected_revision: work.aggregate_revision,
          operation_id: newTaskSessionOperationId(),
          requested_policy: {
            mode
          }
        };
        apply(async () => {
          try { return await api.creationPolicy(request); }
          catch (error) {
            // Completion may publish the final document just before its operation settles.
            // Rebase this policy-only choice once, never a changed work or active review.
            if (!error || typeof error !== "object" || !("code" in error) || error.code !== "conflict" ||
              !("retryable" in error) || error.retryable !== true || work.phase !== "completed" || work.current_stage !== "final" || work.pending_review ||
              !detail.runs.some(run => run.selected && run.status === "completed")) throw error;
            const latest = await api.get({ schema_version: 1, task_session_id: detail.task_session_id });
            const current = latest.creation;
            if (!current || current.aggregate_revision <= request.expected_revision || current.phase !== "completed" ||
              current.current_mode !== work.current_mode || current.automatic_interval !== work.automatic_interval || current.requested_mode !== work.requested_mode ||
              current.current_stage !== work.current_stage || current.pending_review || latest.task_session_id !== detail.task_session_id ||
              latest.revision !== detail.revision || latest.phase !== detail.phase || latest.project_id !== detail.project_id ||
              latest.output_policy !== detail.output_policy || JSON.stringify(latest.creation_document) !== JSON.stringify(doc) ||
              JSON.stringify(latest.runs) !== JSON.stringify(detail.runs)) throw error;
            return api.creationPolicy({ ...request, expected_revision: current.aggregate_revision });
          }
        }, request.operation_id);
      }}><option value="direct">{t("creation.work.direct")}</option><option value="plan_review">{t("creation.work.plan")}</option><option value="interactive">{t("creation.work.interactive")}</option></select></label>
 <div className="creation-actions">{historyActions}</div>
 {work.pending_review ? <section aria-label={t("creation.work.stageReview")}><p>{t("creation.work.reviewNotice",{stage:work.pending_review.stage,revision:work.pending_review.document_revision})}</p>{reviewAction}</section> : null}
 {!work.phase_preview&&!work.quality_report&&detail.runs?.some(run=>run.selected&&(run.status==="failed"||run.status==="cancelled"))?<p role="status">{t("creation.phaseUnavailable")}</p>:null}
 {work.phase_preview?<section aria-label={t("creation.work.roughPreview")}><h4>{t("creation.work.roughPreview")}</h4><CreationPreview onCaptureFeedback={captureFromWork} key={`${work.phase_preview.phase_id}:${work.phase_preview.document_revision}`} api={api} detail={detail} artifact={work.phase_preview.preview} documentRevision={work.phase_preview.document_revision}/></section>:null}
 <ProductionAssessmentDetails api={api} detail={detail} busy={busy} apply={apply}/>
 {work.quality_report?<section aria-label={t("creation.work.qualityReport")}><h4>{t("creation.work.qualityRevision",{revision:work.quality_report.report.work.revision})}</h4><p>{work.quality_report.status==="stale"?t("creation.work.qualityStale"):t("creation.work.qualityCurrent")}</p>
 <button disabled={reviewBusy} onClick={()=>{close();onFeedback(t("creation.work.recheckRequest",{revision:doc.revision}));}}>{t("creation.work.qualityRecheck")}</button>
 {work.quality_report.report.artifacts.map(artifact=><CreationPreview onCaptureFeedback={captureFromWork} key={`quality:${work.quality_report!.report.id}:${artifact.id}`} api={api} detail={detail} artifact={artifact} documentRevision={work.quality_report!.report.work.revision}/>)}
 <ul>{work.quality_report.report.findings.map(finding=><li key={finding.id}><details open={finding.status!=="pass"}><summary>{({pass:t("creation.work.status.pass"),fail:t("creation.work.status.fail"),concern:t("creation.work.status.concern"),unavailable:t("creation.work.status.unavailable"),"not-covered":t("creation.work.status.not-covered")} as const)[finding.status]} · {qualityCategoryLabels(t)[finding.category]} · {finding.targets.map(target=>qualityTargetLabel(doc,target,t)).join(t("creation.source.separator"))}</summary><p>{finding.source==="hard-check"?t("creation.work.hardCheck"):t("creation.work.modelCheck")} · {finding.explanation}</p>{finding.interval?<p>{t("creation.work.interval",{start:(Number(finding.interval.start_pts)*finding.interval.time_base.numerator/finding.interval.time_base.denominator).toFixed(2),end:(Number(finding.interval.end_pts)*finding.interval.time_base.numerator/finding.interval.time_base.denominator).toFixed(2)})}</p>:null}<p>{finding.coverage.kind==="complete"?t("creation.work.coverageComplete",{examined:finding.coverage.examined_frames,total:finding.coverage.total_frames}):finding.coverage.kind==="sampled"?t("creation.work.coverageSampled",{examined:finding.coverage.examined_frames,total:finding.coverage.total_frames,truncated:finding.coverage.truncated?t("creation.work.truncated"):""}):finding.coverage.kind==="unavailable"?finding.coverage.reason:finding.coverage.kind==="authored-text"?t("creation.work.coverageText",{examined:finding.coverage.examined_ids.length,total:finding.coverage.expected_ids.length}):t("creation.work.audioUntimed")}</p>{finding.remedies.length?<><ul>{finding.remedies.map((remedy,index)=><li key={index}>{remedy.explanation} · {remedy.estimated_cost.kind==="local"?t("creation.work.localCost"):remedy.estimated_cost.kind==="unknown"?t("creation.work.unknownCost"):t("creation.work.estimatedCost")}</li>)}</ul><p>{t("creation.work.repairScope")}</p><button disabled={reviewBusy||work.quality_report!.status!=="current"} onClick={()=>{close();onFeedback(t("creation.work.repairRequest",{revision:doc.revision,targets:finding.targets.map(target=>qualityTargetLabel(doc,target,t)).join(t("creation.source.separator")),category:qualityCategoryLabels(t)[finding.category],explanation:finding.explanation}));}}>{t("creation.work.qualityRepair")}</button></>:null}</details></li>)}</ul></section>:null}
 <PrecisionEditControls key={detail.task_session_id + ":" + doc.revision} document={doc} disabled={busy || detail.phase === "running"} save={edit} />
 <ol className="creation-shots">{doc.shots.map((shot, index) => <li data-work-shot={index} tabIndex={-1} key={`${shot.id}:${doc.revision}`} onDragEnd={() => setDragged(undefined)} onDragOver={event => event.preventDefault()} onDrop={event => {
        event.preventDefault();
        if (!busy && dragged && dragged !== shot.id) move(dragged, shot.id);
        setDragged(undefined);
      }}>
 <label><input type="checkbox" checked={selected.includes(shot.id)} onChange={event => setSelected(event.target.checked ? [...selected, shot.id] : selected.filter(id => id !== shot.id))} />{t("creation.work.shot",{index:index+1})}：{shot.intent}</label>
 <div className="creation-actions"><button className="creation-drag-handle" onDragStart={() => { if (!busy) setDragged(shot.id); }} type="button" draggable={!busy} disabled={busy} aria-label={t("creation.work.dragShot",{index:index+1})} title={t("creation.work.dragHint")}>⠿ {t("creation.work.drag")}</button><button disabled={busy || index === 0} aria-label={t("creation.work.moveUpShot",{index:index+1})} onClick={() => move(shot.id, doc.shots[index - 1]!.id)}>{t("creation.work.up")}</button><button disabled={busy || index === doc.shots.length - 1} aria-label={t("creation.work.moveDownShot",{index:index+1})} onClick={() => {
            const order = doc.shots.map(s => s.id);
            [order[index], order[index + 1]] = [order[index + 1]!, order[index]!];
            edit({
              type: "reorder_shots",
              expected_revision: doc.revision,
              shot_ids: order
            });
          }}>{t("creation.work.down")}</button></div>
 {shot.narration?<section aria-label={t("creation.work.shotNarration",{index:index+1})}><h4>{t("creation.work.audio.narration")}</h4>{shot.narration.parts.map((part,partIndex)=><p key={partIndex}>{part}</p>)}</section>:null}
 {shot.dialogue_captions?shot.dialogue_captions.cues.map((cue,cueIndex)=><label key={cue.utterance_id}>{t("creation.work.caption")} · {cueIndex+1}<textarea aria-label={`${t("creation.work.shotCaption",{index:index+1})} · ${cueIndex+1}`} defaultValue={cue.text} disabled={busy||shot.locked.caption} onBlur={event=>{
   if(event.target.value!==cue.text)edit({type:"set_dialogue_caption",expected_revision:doc.revision,shot_id:shot.id,utterance_id:cue.utterance_id,text:event.target.value});
 }}/></label>):<label>{t("creation.work.caption")}<textarea aria-label={t("creation.work.shotCaption",{index:index+1})} defaultValue={shot.caption ?? ""} disabled={busy || shot.locked.caption} onBlur={event => {
            if (event.target.value !== (shot.caption ?? "")) edit({
              type: "set_caption",
              expected_revision: doc.revision,
              shot_id: shot.id,
              caption: event.target.value
            });
          }} /></label>}
 <label>{t("creation.work.duration")}<input type="number" min={1} defaultValue={shot.duration_frames} disabled={busy || shot.locked.duration} onBlur={event => {
            const value = Number(event.target.value);
            if (Number.isSafeInteger(value) && value > 0 && value !== shot.duration_frames) edit({
              type: "set_duration",
              expected_revision: doc.revision,
              shot_id: shot.id,
              duration_frames: value
            });
          }} /></label>
 <label>{t("creation.work.visual")}<select disabled={busy || shot.locked.visual} value={shot.selected_visual ? `${shot.selected_visual.id}:${shot.selected_visual.revision}` : ""} onChange={event => {
            const candidate = shot.candidates.find(ref => `${ref.id}:${ref.revision}` === event.target.value);
            if (candidate) edit({
              type: "select_visual",
              expected_revision: doc.revision,
              shot_id: shot.id,
              artifact: candidate
            });
          }}><option value="" disabled>{t("creation.work.choose")}</option>{shot.candidates.map((ref, i) => <option key={`${ref.id}:${ref.revision}`} value={`${ref.id}:${ref.revision}`}>{t("creation.work.candidateRevision",{index:i+1,revision:ref.revision})}</option>)}</select></label>
 {shot.candidates.map((candidate,i) => {
   const key = `${candidate.id}:${candidate.revision}`;
   const artifact = candidateImages.get(key);
   return artifact && <CreationPreview key={key} api={api} detail={detail} documentRevision={doc.revision}
     label={t("imagePreview.candidate",{shot:index+1,index:i+1,revision:candidate.revision})} artifact={artifact}/>;
 })}
 {(["visual", "caption", "duration"] as const).map(field => <label key={field}><input type="checkbox" checked={shot.locked[field]} disabled={busy} onChange={event => edit({
            type: "set_lock",
            expected_revision: doc.revision,
            shot_id: shot.id,
            field,
            locked: event.target.checked
          })} />{field === "visual" ? t("creation.work.lock.visual") : field === "caption" ? t("creation.work.lock.caption") : t("creation.work.lock.duration")}</label>)}
 {showDramaOverlayControls && detail.creation_production && <ShotCharacterIntroductions shot={shot} roles={detail.creation_production.roles} output={doc.brief.output} disabled={overlaysDisabled} save={saveDramaOverlays} />}
 </li>)}</ol>
 {doc.audio_tracks.map(track => <label key={track.id}><input type="checkbox" checked={track.locked} disabled={busy} onChange={event => edit({
        type: "set_audio_lock",
        expected_revision: doc.revision,
        track_id: track.id,
        locked: event.target.checked
      })} />{t("creation.work.lockAudio",{role:t(`creation.work.audio.${track.role}`),id:track.id})}</label>)}
 {doc.artifacts.map((artifact, index) => <details data-work-script={artifact.kind === "text" ? index : undefined} tabIndex={artifact.kind === "text" ? -1 : undefined} key={`${artifact.id}:${artifact.revision}`}><summary>{artifactLabel(doc, artifact, index,t)} · {t("creation.work.artifactRevision",{revision:artifact.revision})}</summary>{artifact.kind === "text" ? <pre>{artifact.content}</pre> : <CreationPreview onCaptureFeedback={captureFromWork} api={api} detail={detail} artifact={artifact.content} />}</details>)}
 <fieldset><legend>{t("creation.work.selection")}</legend><label>{t("creation.work.from")}<input type="number" min={0} value={from} onChange={e => setFrom(Number(e.target.value))} /></label><label>{t("creation.work.to")}<input type="number" min={from} value={to} onChange={e => setTo(Number(e.target.value))} /></label><textarea aria-label={t("creation.work.feedback")} value={feedback} onChange={e => setFeedback(e.target.value)} /><button disabled={reviewBusy || !feedback.trim() || to < from} onClick={() => {close();onFeedback(t("creation.work.selectionRequest",{revision:doc.revision,shots:selected.join(t("creation.source.separator"))||t("creation.work.all"),from,to,feedback}));}}>{t("creation.work.sendFeedback")}</button></fieldset>
 </section>;}}</ConversationDetails>;
}

function ProductionWorkSummary({api,detail,document,busy,apply,onOpenTaskSession,onContinue,continueDisabled,continueBusy,continueLabel}:{onContinue?: (()=>void)|undefined;continueDisabled?:boolean|undefined;continueBusy?:boolean|undefined;continueLabel?:string|undefined;api:TaskSessionApi;detail:TaskSessionDetailViewV1;onOpenTaskSession?:((id:string)=>void)|undefined;document:Exclude<NonNullable<TaskSessionDetailViewV1["creation_document"]>,{work_kind:"video"}>;busy:boolean;apply:(action:()=>Promise<TaskSessionDetailViewV1>,originalOperationId?:string)=>void}){
 const {t}=useI18n(),work=detail.creation;if(!work)return null;
 const base=()=>({schema_version:1 as const,task_session_id:detail.task_session_id,expected_revision:work.aggregate_revision,document_revision:document.revision,operation_id:newTaskSessionOperationId()});
 const history=(kind:"creationUndo"|"creationRedo"|"creationContinue")=>{if(kind==="creationContinue"&&onContinue){onContinue();return;}const request=base();apply(()=>api[kind](request),request.operation_id);};
 const confirm=()=>{if(!work.pending_review)return;const request={...base(),review_id:work.pending_review.id,stage:work.pending_review.stage};apply(()=>api.creationConfirmReview(request),request.operation_id);};
 const resumeDisabled = continueDisabled ?? (work.work_actions?.continue === false || work.phase === "completed");
 const actions=<>
   <CreationHistoryButtons work={work} busy={busy} onAction={history} />
   <button className="secondary-button" disabled={(continueBusy ?? busy) || resumeDisabled || work.phase === "awaiting_review"} onClick={()=>history("creationContinue")}>{continueLabel ?? t("creation.work.continue")}</button>
   {work.pending_review?<button className="secondary-button" disabled={busy} onClick={confirm}>{t("creation.work.confirm")}</button>:null}</>;
 return <ConversationDetails actions={actions} ownerKey={detail.task_session_id} title={t("creation.work.summary",{revision:document.revision,stage:work.current_stage})} summary={work.pending_review ? t("creation.work.stageReview") : undefined}><section className="creation-work">
  <p>{t(document.work_kind==="asset_preparation"?"creation.work.kind.asset":"creation.work.kind.series")}</p>
  <div className="creation-work-actions">{actions}</div>
  <ProductionWorkDetails api={api} detail={detail} onOpenTaskSession={onOpenTaskSession}/>
  <ProductionAssessmentDetails api={api} detail={detail} busy={busy} apply={apply}/>
  {document.work_kind==="asset_preparation"?<><ul>{document.preparation?.assets.map(asset=><li key={asset.definition.asset_id}>{asset.definition.name} · {asset.recipe.required_views.join(" / ")}</li>)}</ul><p>{t("creation.work.packageCount",{count:document.packages.length})}</p></>:null}
  {document.artifacts.map(artifact=><details key={`${artifact.id}:${artifact.revision}`}><summary>{artifact.id}</summary>{artifact.kind==="text"?<pre>{artifact.content}</pre>:<CreationPreview api={api} detail={detail} artifact={artifact.content}/>}</details>)}
 </section></ConversationDetails>;
}
