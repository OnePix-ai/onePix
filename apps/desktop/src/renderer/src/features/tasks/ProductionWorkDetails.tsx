import {useEffect,useState} from "react";
import type {TaskSessionDetailViewV1} from "@onepix/contracts";
import type {TaskSessionApi} from "../../../../preload/task-session-api.js";
import {useI18n} from "../../localization/LocaleProvider.js";
import {CreationPreview} from "./CreationWork.js";
/** Uses the existing disclosure/preview controls; all labels and media are projected by the native owner. */
export function ProductionWorkDetails({api,detail,onOpenTaskSession}:{api:TaskSessionApi;detail:TaskSessionDetailViewV1;onOpenTaskSession?:((id:string)=>void)|undefined}){
 const {t}=useI18n(),value=detail.creation_production,[selectedId,setSelectedId]=useState<string>();useEffect(()=>setSelectedId(undefined),[value?.series?.series_id]);if(!value)return null;
 const series=value.series,episode=series?.episodes.find(row=>row.episode_id===(selectedId??series.active_episode_id??series.requested_episode_ids[0])),content=series?(episode?.content??{assets:[],roles:[],dialogue:[],boards:[],assessment:"not-assessed" as const}):value;

 const partialDelivery = series?.delivery_status === "partial";
 const playableCount = series?.episodes.filter(row => row.content?.final_video).length ?? 0;
 const pendingAudio = [...new Set(episode?.audio_gaps?.map(gap => gap.role))];
 const creativeVersion = detail.series_iteration?.episodes.find(version => version.episode_id === episode?.episode_id);
 const episodeSession = creativeVersion?.task_session_id ?? episode?.task_session_id;
 const isEarlierDelivery = creativeVersion && content.final_video && creativeVersion.task_id !== content.final_video.task_id;
 return <section aria-label={t("creation.production.title")}><h4>{t("creation.production.title")}</h4><p>{t("creation.production.unassessed")}</p>
 {series ? <div className="creation-series-summary">
   <p>{series.title} · {t(`creation.series.delivery.${series.delivery_status}`)}{series.current&&(detail.creation_series_assessment?.current??true)?"":` · ${t("creation.series.stale")}`}</p>
   {partialDelivery && playableCount > 0 ? <p>{t("creation.series.playableCount", {count: playableCount, total: series.requested_episode_ids.length})}</p> : null}
   <p>{t("creation.series.allowance",{used:series.allowance.call_count,maximum:series.allowance.max_calls??t("creation.series.unlimited"),unknown:series.allowance.unknown_reserved_count})}</p>
   <label>{t("creation.series.select")}
     <select aria-label={t("creation.series.select")} value={episode?.episode_id??""} onChange={event=>setSelectedId(event.target.value)}>
       {series.episodes.map(row=><option key={row.episode_id} value={row.episode_id}>
         {row.display_number}. {row.title}{partialDelivery && row.content?.final_video ? ` · ${t("creation.series.playable")}` : ""}
       </option>)}
     </select>
   </label>
   {episode ? <>
     {creativeVersion ? <p>{t("creation.series.creativeVersion", {revision: creativeVersion.document_revision})}</p> : null}
     {episodeSession && onOpenTaskSession ? <button onClick={() => onOpenTaskSession(episodeSession)}>{t("creation.series.openEpisode")}</button> : null}
     <p>{t(`creation.series.node.${episode.status}`)}{episode.stage?` · ${episode.stage}`:""}{episode.review_stage?` · ${t("creation.series.review",{stage:episode.review_stage})}`:""}</p>
     {pendingAudio.length ? <p>{pendingAudio.map(role => t(`creation.series.audioPending.${role}`)).join(" · ")}</p> : null}
     {episode.progress && !content.final_video ? <p>{t(`creation.series.progress.${episode.progress.operation}`,{shot:episode.progress.shot_number})}</p> : null}
     {episode.progress?.completed_shots !== undefined && episode.progress.total_shots !== undefined && !content.final_video ?
       <p>{t("creation.series.retainedShots", {count: episode.progress.completed_shots, total: episode.progress.total_shots})}</p> : null}
   </> : null}
 </div> : null}
 {value.assets.map(asset=><details key={asset.id}><summary>{asset.name}</summary>{asset.views.map(view=><div key={view.id}><span>{t(`creation.production.view.${view.angle}`)}</span><CreationPreview api={api} detail={detail} artifact={view.artifact}/></div>)}</details>)}
 {content.roles.length?<ul>{content.roles.map(role=><li key={role.id}>{role.name}{role.voice_id?` · ${role.voice_id}`:""}</li>)}</ul>:null}
 {content.dialogue.map(line=><p key={line.id}><strong>{content.roles.find(role=>role.id===line.role_id)?.name??line.role_id}</strong>：<span>{line.text}</span></p>)}
 {content.boards.length?<details><summary>{t("creation.production.boards")}</summary>{content.boards.map((board,index)=><div key={board.shot_id}><span>{t("creation.work.shot",{index:index+1})}</span><CreationPreview api={api} detail={detail} artifact={board.artifact}/></div>)}</details>:null}
 {series && content.final_video ? <>
   {isEarlierDelivery ? <p>{t("creation.series.deliveryPreview")}</p> : null}
   <CreationPreview api={api} detail={detail} artifact={content.final_video}/>
 </> : null}
 </section>;
}
