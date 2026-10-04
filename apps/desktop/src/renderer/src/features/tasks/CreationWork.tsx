import {useI18n} from "../../localization/LocaleProvider.js";
import { useEffect, useState } from "react";
import type { TaskSessionDetailViewV1 } from "@onepix/contracts";
import { previewMediaExtensions, type ArtifactRef, type PreviewRef, type CreationEdit, type CreationQualityTargetV1, type CreationQualityFindingV1 } from "@onepix/domain";
import type {OnePixApi} from "../../../../preload/api.js";
import type { TaskSessionApi } from "../../../../preload/task-session-api.js";
import { newTaskSessionOperationId } from "./task-session-identities.js";
const previewCache = new WeakMap<TaskSessionApi, Map<string, PreviewRef>>();
interface CreationPreviewProps {
  api: TaskSessionApi;
  detail: TaskSessionDetailViewV1;
  artifact: ArtifactRef;
  documentRevision?: number | undefined;
}
export function CreationPreview({
  api,
  detail,
  artifact,
  documentRevision
}: CreationPreviewProps) {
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
      if (!result.creation_preview) throw Error("preview_missing");
      if (cache.size >= 128) cache.delete(cache.keys().next().value!);
      cache.set(key, result.creation_preview);
      if (active) setRef(result.creation_preview);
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
  const url = ref && `onepix-media://${ref.id}/${ref.digest}.${previewMediaExtensions[type]}`;
  return <details className="creation-preview-disclosure" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>查看{artifact.kind === "image" ? "图像" : artifact.kind === "audio" ? "音频" : "视频"}预览</summary>
    {open ? error ? <p role="status">预览暂不可用。<button className="secondary-button" onClick={() => setRetry(value => value + 1)}>重新读取预览</button></p> : !url ? <p role="status">正在读取预览…</p> : <figure className="creation-preview">
        {type.startsWith("image/") ? <img src={url} alt="作品素材预览" onError={failed} /> : type.startsWith("audio/") ? <audio src={url} controls preload="metadata" onError={failed} /> : <video src={url} controls preload="metadata" onError={failed} />}
        <figcaption>第 {producingRevision} 版素材</figcaption>
      </figure> : null}
  </details>;
}
type CreationDocument = NonNullable<TaskSessionDetailViewV1["creation_document"]>;
const qualityCategoryLabels: Record<CreationQualityFindingV1["category"], string> = {
  "output-profile": "输出规格", timeline: "时间线", "text-bounds": "文字边界",
  "placeholder-copy": "示例文字", "blank-frames": "空白画面", "visual-content": "画面内容",
  continuity: "画面连续性", "voice-configuration": "声音配置", "audio-content": "音频内容",
  "source-claims": "来源依据", script: "脚本", capability: "能力支持"
};
function qualityTargetLabel(doc: CreationDocument, target: CreationQualityTargetV1): string {
  if (target.kind === "work" && target.id === doc.id) return "整部作品";
  if (target.kind === "shot") {
    const index = doc.shots.findIndex(shot => shot.id === target.id);
    if (index >= 0) return `镜头 ${index + 1}`;
  }
  if (target.kind === "cue") {
    for (const [index, shot] of doc.shots.entries()) {
      if (target.id === `caption:${shot.id}`) return `镜头 ${index + 1} 字幕`;
      if (target.id === `title:${shot.id}`) return `镜头 ${index + 1} 标题`;
    }
  }
  if (target.kind === "clip") {
    const clip = doc.timeline.clips.find(clip => clip.id === target.id);
    const index = doc.shots.findIndex(shot => shot.id === clip?.shot_id);
    if (index >= 0) return `镜头 ${index + 1} 片段`;
  }
  if (target.kind === "track") {
    const index = doc.audio_tracks.findIndex(track => track.id === target.id), track = doc.audio_tracks[index];
    if (track) return `${({narration:"旁白",music:"配乐",effect:"音效",source:"原声"} as const)[track.role]} ${index + 1}`;
  }
  return "报告所列目标（需确认位置）";
}
function artifactLabel(doc: CreationDocument, artifact: CreationDocument["artifacts"][number], index: number): string {
  if (artifact.kind === "text") return "脚本 / 分镜";
  const matches = (ref: { id: string; revision: number } | undefined) =>
    ref?.id === artifact.id && ref.revision === artifact.revision;
  const labels: string[] = [];
  doc.shots.forEach((shot, shotIndex) => {
    if (shot.candidates.some(matches) || matches(shot.selected_visual)) {
      labels.push(`镜头 ${shotIndex + 1} ${artifact.kind === "video" ? "视频" : "图像"}候选${matches(shot.selected_visual) ? "（已选）" : ""}`);
    }
  });
  doc.audio_tracks.forEach(track => {
    if (track.clips.some(clip => matches(clip.artifact))) labels.push(track.role === "narration" ? "旁白" : track.role === "music" ? "配乐" : track.role === "effect" ? "音效" : "原音轨");
  });
  return [...new Set(labels)].join("、") || `${artifact.kind === "image" ? "图像素材" : artifact.kind === "audio" ? "音频素材" : "视频产物"} ${index + 1}`;
}

export function CreationWork({
  api,
  detail,
  busy,
  apply,
  onFeedback,workspace
}: {
  api: TaskSessionApi;
  detail: TaskSessionDetailViewV1;
  busy: boolean;
  apply: (action: () => Promise<TaskSessionDetailViewV1>) => void;
  onFeedback: (text: string) => void;
  workspace?:Pick<OnePixApi["project"],"onFilesChanged">;
}) {
  const {t}=useI18n();
  const work = detail.creation,
    doc = detail.creation_document;
  const [expanded, setExpanded] = useState(work?.pending_review !== undefined);
  useEffect(() => {
    setExpanded(work?.pending_review !== undefined);
  }, [detail.task_session_id]);
  useEffect(() => {
    if (work?.pending_review) setExpanded(true);
  }, [work?.pending_review?.id]);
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
  if (!work || !doc || !doc.shots.length && !doc.artifacts.length && !work.pending_review&&!detail.creation_source_links?.length) return null;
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
    apply(() => api.creationEdit(request));
  };
  const history = (kind: "creationUndo" | "creationRedo" | "creationContinue") => {
    const request = base();
    apply(() => api[kind](request));
  };
  const confirm = () => {
    if (!work.pending_review) return;
    const request = {
      ...base(),
      review_id: work.pending_review.id,
      stage: work.pending_review.stage
    };
    apply(() => api.creationConfirmReview(request));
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
  return <details className="creation-work" open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
 <summary>当前作品 · 第 {doc.revision} 版 · {work.current_stage}</summary>
    {detail.creation_style_provenance?<p className="creation-work-status">{detail.creation_style_provenance.source==="product_fallback"?"渲染样式：产品中性兜底":detail.creation_style_provenance.source==="explicit"?"渲染样式：明确选择":"渲染样式：已采用默认选择"} · {detail.creation_style_provenance.ref.id}{detail.creation_style_provenance.automatic_context_suppressed?" · 已关闭自动样式上下文":""}</p>:null}
 {detail.creation_source_links?.length?<section aria-label={t("creation.source.title")}><h4>{t("creation.source.title")}</h4><p>{t("creation.source.notice")}</p>{detail.creation_source_links.map(source=><details key={source.adoption_id}><summary>{source.path} · {staleSources.has(source.adoption_id)?t("creation.source.stale"):t(`creation.source.${source.status}`)}</summary>{source.checked_at?<p>{t("creation.source.checked",{time:source.checked_at})}</p>:null}<p>{t("creation.source.affected",{shots:source.affected_shots.length?source.affected_shots.map(id=>doc.shots.findIndex(shot=>shot.id===id)+1).join(t("creation.source.separator")):t("creation.source.none")})}</p>{source.snapshot_status==="retained"&&source.artifact?<CreationPreview api={api} detail={detail} artifact={source.artifact}/>:<p role="alert">{t("creation.source.repair")}</p>}<button disabled={busy||source.snapshot_status!=="retained"} onClick={()=>onFeedback(t("creation.source.request",{path:source.path,id:source.adoption_id,revision:source.refresh_revision}))}>{t("creation.source.refresh")}</button></details>)}{detail.creation_source_links_truncated?<p>{t("creation.source.truncated")}</p>:null}</section>:null}
 <label>推进方式<select disabled={busy} value={work.current_mode} onChange={event => {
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
        apply(() => api.creationPolicy(request));
      }}><option value="direct">一键完成</option><option value="plan_review">计划批准后执行</option><option value="interactive">逐阶段审阅</option></select></label>
 <div className="creation-actions"><button disabled={busy} onClick={() => history("creationUndo")}>撤销</button><button disabled={busy} onClick={() => history("creationRedo")}>重做</button><button disabled={busy} onClick={() => history("creationContinue")}>继续制作</button></div>
 {work.pending_review ? <section aria-label="阶段审阅"><p>请审阅当前 {work.pending_review.stage} 阶段，第 {work.pending_review.document_revision} 版。</p><button disabled={busy} onClick={confirm}>确认此版本并继续</button></section> : null}
 {work.phase_preview?<section aria-label="阶段粗剪预览"><h4>阶段粗剪预览</h4><CreationPreview key={`${work.phase_preview.phase_id}:${work.phase_preview.document_revision}`} api={api} detail={detail} artifact={work.phase_preview.preview} documentRevision={work.phase_preview.document_revision}/></section>:null}
 {work.quality_report?<section aria-label="作品质量报告"><h4>作品质量报告 · 第 {work.quality_report.report.work.revision} 版</h4><p>{work.quality_report.status==="stale"?"作品已修改；此报告属于历史版本，不能据此修改当前作品。":"报告与当前作品产物对应。"}</p>
 <button disabled={busy} onClick={()=>onFeedback(`请先读取当前质量报告，复查第 ${doc.revision} 版作品与对应产物。按原授权使用已有证据或抽样分析，说明未覆盖内容，不擅自修改作品。`)}>请求复查</button>
 {work.quality_report.report.artifacts.map(artifact=><CreationPreview key={`quality:${work.quality_report!.report.id}:${artifact.id}`} api={api} detail={detail} artifact={artifact} documentRevision={work.quality_report!.report.work.revision}/>)}
 <ul>{work.quality_report.report.findings.map(finding=><li key={finding.id}><details open={finding.status!=="pass"}><summary>{({pass:"通过",fail:"失败",concern:"需关注",unavailable:"不可用","not-covered":"未覆盖"} as const)[finding.status]} · {qualityCategoryLabels[finding.category]} · {finding.targets.map(target=>qualityTargetLabel(doc,target)).join("、")}</summary><p>{finding.source==="hard-check"?"确定性检查":"模型判断"} · {finding.explanation}</p>{finding.interval?<p>时间：{(Number(finding.interval.start_pts)*finding.interval.time_base.numerator/finding.interval.time_base.denominator).toFixed(2)}–{(Number(finding.interval.end_pts)*finding.interval.time_base.numerator/finding.interval.time_base.denominator).toFixed(2)} 秒</p>:null}<p>{finding.coverage.kind==="complete"?`已检查 ${finding.coverage.examined_frames}/${finding.coverage.total_frames} 帧`:finding.coverage.kind==="sampled"?`仅抽样 ${finding.coverage.examined_frames}/${finding.coverage.total_frames} 帧，未观察全部内容${finding.coverage.truncated?"；样本已截断":""}`:finding.coverage.kind==="unavailable"?finding.coverage.reason:finding.coverage.kind==="authored-text"?`文字证据 ${finding.coverage.examined_ids.length}/${finding.coverage.expected_ids.length}`:"音频证据无时间标记"}</p>{finding.remedies.length?<><ul>{finding.remedies.map((remedy,index)=><li key={index}>{remedy.explanation} · {remedy.estimated_cost.kind==="local"?"局部编辑":remedy.estimated_cost.kind==="unknown"?"生成费用未知":"已估算生成费用"}</li>)}</ul><p>仅修改作品，重新编码另计；不重新生成素材。</p><button disabled={busy||work.quality_report!.status!=="current"} onClick={()=>onFeedback(`请先读取当前质量报告，核对第 ${doc.revision} 版${finding.targets.map(target=>qualityTargetLabel(doc,target)).join("、")}的“${qualityCategoryLabels[finding.category]}”问题：${finding.explanation}。目标或问题无法唯一对应时先澄清；确认对应后尝试一次原授权内的局部修复，不改动其他镜头和锁定音轨。保留原产物，重新编码后给出对应的新报告；未知结果不要重试。`)}>请求局部修复</button></>:null}</details></li>)}</ul></section>:null}
 <ol className="creation-shots">{doc.shots.map((shot, index) => <li key={`${shot.id}:${doc.revision}`} onDragEnd={() => setDragged(undefined)} onDragOver={event => event.preventDefault()} onDrop={event => {
        event.preventDefault();
        if (!busy && dragged && dragged !== shot.id) move(dragged, shot.id);
        setDragged(undefined);
      }}>
 <label><input type="checkbox" checked={selected.includes(shot.id)} onChange={event => setSelected(event.target.checked ? [...selected, shot.id] : selected.filter(id => id !== shot.id))} />镜头 {index + 1}：{shot.intent}</label>
 <div className="creation-actions"><button className="creation-drag-handle" onDragStart={() => { if (!busy) setDragged(shot.id); }} type="button" draggable={!busy} disabled={busy} aria-label={`拖动镜头 ${index + 1} 到目标镜头之前`} title="拖动到目标镜头之前；也可使用上移、下移按钮">⠿ 拖动</button><button disabled={busy || index === 0} aria-label={`上移镜头 ${index + 1}`} onClick={() => move(shot.id, doc.shots[index - 1]!.id)}>上移</button><button disabled={busy || index === doc.shots.length - 1} aria-label={`下移镜头 ${index + 1}`} onClick={() => {
            const order = doc.shots.map(s => s.id);
            [order[index], order[index + 1]] = [order[index + 1]!, order[index]!];
            edit({
              type: "reorder_shots",
              expected_revision: doc.revision,
              shot_ids: order
            });
          }}>下移</button></div>
 {shot.narration?<section aria-label={`镜头 ${index + 1} 旁白`}><h4>旁白</h4>{shot.narration.parts.map((part,partIndex)=><p key={partIndex}>{part}</p>)}</section>:null}
 <label>字幕<textarea aria-label={`镜头 ${index + 1} 字幕`} defaultValue={shot.caption ?? ""} disabled={busy || shot.locked.caption} onBlur={event => {
            if (event.target.value !== (shot.caption ?? "")) edit({
              type: "set_caption",
              expected_revision: doc.revision,
              shot_id: shot.id,
              caption: event.target.value
            });
          }} /></label>
 <label>时长（帧）<input type="number" min={1} defaultValue={shot.duration_frames} disabled={busy || shot.locked.duration} onBlur={event => {
            const value = Number(event.target.value);
            if (Number.isSafeInteger(value) && value > 0 && value !== shot.duration_frames) edit({
              type: "set_duration",
              expected_revision: doc.revision,
              shot_id: shot.id,
              duration_frames: value
            });
          }} /></label>
 <label>候选画面<select disabled={busy || shot.locked.visual} value={shot.selected_visual ? `${shot.selected_visual.id}:${shot.selected_visual.revision}` : ""} onChange={event => {
            const candidate = shot.candidates.find(ref => `${ref.id}:${ref.revision}` === event.target.value);
            if (candidate) edit({
              type: "select_visual",
              expected_revision: doc.revision,
              shot_id: shot.id,
              artifact: candidate
            });
          }}><option value="" disabled>选择候选</option>{shot.candidates.map((ref, i) => <option key={`${ref.id}:${ref.revision}`} value={`${ref.id}:${ref.revision}`}>候选 {i + 1} · 版本 {ref.revision}</option>)}</select></label>
 {(["visual", "caption", "duration"] as const).map(field => <label key={field}><input type="checkbox" checked={shot.locked[field]} disabled={busy} onChange={event => edit({
            type: "set_lock",
            expected_revision: doc.revision,
            shot_id: shot.id,
            field,
            locked: event.target.checked
          })} />{field === "visual" ? "锁定画面" : field === "caption" ? "锁定字幕" : "锁定时长"}</label>)}
 </li>)}</ol>
 {doc.audio_tracks.map(track => <label key={track.id}><input type="checkbox" checked={track.locked} disabled={busy} onChange={event => edit({
        type: "set_audio_lock",
        expected_revision: doc.revision,
        track_id: track.id,
        locked: event.target.checked
      })} />锁定{track.role === "narration" ? "旁白" : track.role === "music" ? "配乐" : "音轨"} {track.id}</label>)}
 {doc.artifacts.map((artifact, index) => <details key={`${artifact.id}:${artifact.revision}`}><summary>{artifactLabel(doc, artifact, index)} · 版本 {artifact.revision}</summary>{artifact.kind === "text" ? <pre>{artifact.content}</pre> : <CreationPreview api={api} detail={detail} artifact={artifact.content} />}</details>)}
 <fieldset><legend>选区反馈</legend><label>起始秒<input type="number" min={0} value={from} onChange={e => setFrom(Number(e.target.value))} /></label><label>结束秒<input type="number" min={from} value={to} onChange={e => setTo(Number(e.target.value))} /></label><textarea aria-label="选区修改意见" value={feedback} onChange={e => setFeedback(e.target.value)} /><button disabled={busy || !feedback.trim() || to < from} onClick={() => onFeedback(`第 ${doc.revision} 版；镜头 ${selected.join("、") || "全部"}；${from}–${to} 秒：${feedback}`)}>将选区意见带入对话</button></fieldset>
 </details>;
}
