import {isSecretBearingString} from "@onepix/agent-contracts";
import type {DesktopCreationEntry} from "./creation-entry.js";
import type {CreationResourceExecution} from "./creation-runner-factory.js";
import {parseAddress,priorThread,type TeamFrame,type ThreadItem,type teamInput} from "./creation-team.js";
import {isPrivateReviewField,projectReviewEvidence,projectReviewSource} from "./review-media-evidence.js";
import type {z} from "zod";

// Only take named content fields from the current parent's observed public
// results. Drop URLs, raw tool payloads, provider metadata and local paths.
function excerpts(value:unknown,depth=0):string[] {
  if(depth>3 || !value || typeof value!=="object")return [];
  if(Array.isArray(value))return value.slice(0,8).flatMap(v=>excerpts(v,depth+1)).slice(0,12);
  const row=value as Record<string,unknown>;
  const fields=["content","title","name","snippet","summary","description","excerpt","text","tags"];
  const contents=fields.flatMap(k=>{
    const item=row[k];
    if(typeof item!=="string" || isPrivateReviewField(item))return [];
    return [item.slice(0,384)];
  });
  return [...contents,...["results","items","data","matches","content","page","sources"].flatMap(k=>excerpts(row[k],depth+1))].slice(0,12);
}

export async function teamEvidence(entry:DesktopCreationEntry,owned:CreationResourceExecution,
    input:z.infer<typeof teamInput>,frame:TeamFrame|undefined,signal:AbortSignal) {
  const id=owned.task_session_id;
  const state=await entry.sessions.get(id);
  if(!state || state.document.revision!==owned.action.document_revision)throw Error("review_revision_changed");
  const document=state.document;
  const report=await entry.dependencies.quality?.current(id,signal);
  const current=report?.status==="current"?report.report:undefined;
  const decisions=new Set<string>(),actions=new Set<string>();
  const observations:{sequence:number;source:ReturnType<typeof projectReviewSource>;excerpt:unknown}[]=[];
  const history:ThreadItem[]=[];
  let verified=false;
  const user=frame?.user;
  await entry.journal.visit(id,event=>{
    signal.throwIfAborted();
    if(event.sequence>=owned.action.sequence)return;
    const p=event.payload;
    if(input.reply_to && user){
      if(p.type==="user.message" && event.event_id===user.event_id && event.sequence===user.sequence && p.text===user.text)verified=true;
      if(event.sequence<user.sequence && p.type==="collaboration.progress" && p.progress.role===input.roles[0] &&
        p.progress.status==="succeeded" && p.progress.advice){
        history.push({role:p.progress.role,round:p.progress.round,tools:p.progress.tools,action:p.action_event_id,revision:event.document_revision,
          question:p.progress.task,advice:p.progress.advice,...(p.progress.reply_to?{reply_to:p.progress.reply_to}:{})});
      }
    }
    if(event.document_revision!==document.revision)return;
    if(p.type==="model.decision" && p.decision.type==="command" &&
      ["creation.asset.analyze","creation.media.inspect"].includes(p.decision.tool.id))decisions.add(event.event_id);
    if(p.type==="action.intent" && decisions.has(p.decision_event_id))actions.add(event.event_id);
    if((p.type==="action.observation" || p.type==="action.reconciliation") && p.status==="succeeded" && actions.has(p.action_event_id)){
      observations.push({sequence:event.sequence,source:projectReviewSource(p.output,report?.status==="current"?report.publication.output:undefined),
        excerpt:projectReviewEvidence(p.output)});
      if(observations.length>3)observations.shift();
    }
  });
  const prior=input.reply_to?priorThread(history,input.roles[0]!,input.reply_to):[];
  if(input.reply_to){
    const address=parseAddress(user?.text??"");
    if(!verified || !prior.length || address?.role!==input.roles[0] || address?.reply_to!==input.reply_to ||
      address.question!==input.question || input.assignments)throw Error("review_thread_unavailable");
  }
  const findings=current?.findings.filter(f=>f.status!=="pass")??[];
  const shots=document.work_kind==="video"?document.shots:[];
  const observed=frame?.observations??[];
  const results=(tools:string[])=>observed.filter(o=>o.status==="succeeded" && tools.includes(o.tool.id)).slice(-4)
    .map(o=>({sequence:o.source_event?.sequence,tool:o.tool.id,excerpts:excerpts(o.output).slice(0,6)}));
  const report_id=current?.id??null;
  const document_revision=document.revision;
  const reads={
    "work.read":{document_revision,objective:document.brief.objective.slice(0,1200),title:document.brief.title.slice(0,256),
      shot_count:shots.length,shots:shots.slice(0,24).map(s=>({id:s.id,intent:s.intent.slice(0,256),duration_frames:s.duration_frames}))},
    "script.read":shots.slice(0,24).map(s=>({id:s.id,intent:s.intent.slice(0,256),caption:s.caption,
      cues:s.dialogue_captions?.cues.slice(0,8).map(c=>({id:c.utterance_id,start:c.start_frame,duration:c.duration_frames})),timing:s.caption_timing})),
    "quality.read":{report_id,findings_count:findings.length,findings:findings.slice(0,12).map(f=>({
      id:f.id,status:f.status,category:f.category,coverage:f.coverage.kind,targets:f.targets.slice(0,4),explanation:f.explanation.slice(0,256),
    }))},
    "media.read":observations,
    "history.read":{decisions:frame?.inputs.project_decisions?.map(({key,value})=>({key,value})),
      episodes:frame?.episodes?.map(({episode_id,audio_roles})=>({episode_id,audio_roles}))},
    "materials.read":{results:results(["assets.query","assets.search"]),catalog:frame?.inputs.managed_resource_directory?.items
      .filter(i=>i.ready && i.managed_reference.kind==="asset").map(i=>({name:i.name.slice(0,128),summary:i.summary.slice(0,256)}))},
    "research.read":results(["web.search","web.fetch","browser.read"]),
    "guidance.read":frame?.pages?.filter(p=>p.ref.kind!=="skill" && !p.trial_id)
      .slice(0,6).map(p=>({kind:p.ref.kind,id:p.ref.id,text:p.text.slice(0,1024)}))??[],
    "diagnostics.read":observed.filter(o=>o.status!=="succeeded").slice(-12).map(o=>({tool:o.tool.id,status:o.status,sequence:o.source_event?.sequence})),
  };
  const receipt=(r:{tool:string;sequence?:number|undefined})=>r.sequence===undefined?[]:[r.tool+":"+r.sequence];
  const sources:Record<keyof typeof reads,string[]>={
    "work.read":["work:"+document_revision],
    "script.read":["script:"+document_revision],
    "quality.read":report_id?[report_id]:[],
    "media.read":observations.map(o=>"media:"+o.sequence),
    "research.read":reads["research.read"].flatMap(receipt),
    "materials.read":reads["materials.read"].results.flatMap(receipt),
    "history.read":reads["history.read"].episodes?.map(e=>"episode:"+e.episode_id)??[],
    "diagnostics.read":reads["diagnostics.read"].flatMap(receipt),
    "guidance.read":reads["guidance.read"].map(p=>p.kind+":"+p.id),
  };
  return {document_revision,report_id,prior,sources:(tool:keyof typeof reads)=>sources[tool],read(tool:keyof typeof reads){
    const data=reads[tool];
    const encoded=JSON.stringify(data,(_key,value:unknown)=>
      typeof value==="string" && isPrivateReviewField(value)?undefined:value);
    if(isSecretBearingString(encoded))throw Error("review_evidence_denied");
    return encoded.length>12288?JSON.stringify({truncated:true,excerpt:encoded.slice(0,12288)}):encoded;
  }};
}
