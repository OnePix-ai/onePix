import {createHash} from "node:crypto";
import {canonicalCreationValue,seriesProductionInputSchema,type CreationStateV2,type TaskSessionStore} from "@onepix/application";
import {agentPlanningAdmissionSchema,creationAdmissionIdentity,type AgentSessionV1,type CreationAdmissionV2,type CreationJournalEventV2,type CreationPlanningAttemptV2} from "@onepix/agent-contracts";
import type {SeriesAuthoringOwner} from "@onepix/agent-planning";
import {screenplaySchema,type OutputSpecV1} from "@onepix/domain";
import {authenticateCreationPreparationOwner} from "../resources/creation-preparation-owner.js";
import type {DesktopCreationEntry} from "../task-session/creation-entry.js";
import {seriesPlanningRetryOperationId} from "../task-session/creation-planning-feedback.js";
import {seriesIterationAudioCues} from "./iteration-baseline.js";

const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const fresh=(state:CreationStateV2)=>state.document.work_kind==="series"&&Object.values(state.document.series).every(value=>value===undefined)&&state.operations.length===0;
interface OwnerOptions {
 read():Promise<CreationStateV2|undefined>;
 authorize():Promise<void>;
 preserveRetainedRecipe?:boolean;
 readIterationAudio?:SeriesAuthoringOwner["readIterationAudio"];
 retained?:{
  readOriginal:DesktopCreationEntry["originalAdmission"];
  authorize(admission:CreationAdmissionV2,signal:AbortSignal):Promise<void>;
  signal:AbortSignal;
 };
}

/** The caller authenticates the original host owner; JSON assertions never grant freshness. */
export async function resolveSeriesAuthoringOwner(options:OwnerOptions):Promise<SeriesAuthoringOwner|undefined>{
 await options.authorize();const state=await options.read();if(!state||state.document.work_kind!=="series")return undefined;
 const documentDigest=hash(state.document),operationDigest=hash(state.operations),scope=hash({id:state.session.task_session_id,scope:state.session.scope,project_id:state.session.project_id??null});
 const check=async()=>{
  await options.authorize();const latest=await options.read();
  if(!latest||hash(latest.document)!==documentDigest||hash(latest.operations)!==operationDigest||hash({id:latest.session.task_session_id,scope:latest.session.scope,project_id:latest.session.project_id??null})!==scope)throw Error("series_authoring_owner_changed");
 };
 const reference=state.document.series.delivery,retained=options.retained;
 const readRetainedInput=reference&&retained?async()=>{
  await check();
  retained.signal.throwIfAborted();
  const original=await retained.readOriginal(reference.task_id);
  if(!original||original.task_id!==reference.task_id||original.task_session_id!==state.session.task_session_id||
     original.scope!=="project"||original.scope!==state.session.scope||original.project_id!==state.session.project_id||
     original.document.work_kind!=="series"||original.document.id!==state.document.id||original.document.revision>=state.document.revision||
     original.series_parent||"kind" in original.request||original.request.pipeline_id!=="series-production"||
     original.identity_digest!==hash(creationAdmissionIdentity(original))||original.input_digest!==hash(original.request)){
   throw Error("series_authoring_retained_root_changed");
  }
  await retained.authorize(original,retained.signal);
  const input=seriesProductionInputSchema.parse(original.request.input);
  if(input.manifest.project_id!==original.project_id||input.work.id!==original.document.id||
     input.work.revision!==original.document.revision||input.work.digest!==hash(original.document)){
   throw Error("series_authoring_retained_input_changed");
  }
  await check();
  return input;
 }:undefined;
 await check();
 const language=screenplaySchema.shape.language.safeParse(state.document.brief.language).data;
 return {
  work:{id:state.document.id,revision:state.document.revision,digest:documentDigest},fresh:fresh(state),check,
  ...(language===undefined?{}:{language}),
  ...(options.readIterationAudio?{readIterationAudio:options.readIterationAudio}:{}),
  ...(readRetainedInput?{
   async readRetainedInputState(seriesId:string,episodeId:string){
    const input=await readRetainedInput();
    return input.series_id===seriesId?input.scripts.find(row=>row.state_source==="explicit"&&row.context.outline.episode_id===episodeId)?.context.input_state:undefined;
   },
   ...(options.preserveRetainedRecipe?{readRetainedRetryInput:readRetainedInput}:{}),
  }:{}),
 };
}

export function seriesAuthoringRetainedReader(entry:DesktopCreationEntry,signal:AbortSignal):OwnerOptions["retained"]{
 const authorize=entry.dependencies.series?.authorizeRead;
 return authorize?{readOriginal:id=>entry.originalAdmission(id),authorize,signal}:undefined;
}

export async function seriesAuthoringIterationAudio(entry:DesktopCreationEntry,state:CreationStateV2,signal:AbortSignal) {
 const baseline=await entry.readSeriesIteration(state,signal);
 const editions=new Map(baseline?.baselines.map(row=>[row.episode_id,row]));
 return editions.size ? async (episodeId:string,output?:OutputSpecV1)=>{
  const edition=editions.get(episodeId);
  return edition?seriesIterationAudioCues(edition,output):undefined;
 } : undefined;
}

interface PlanningOwnerOptions {
 entry:DesktopCreationEntry;
 tasks:Pick<TaskSessionStore,"get">;
 agents:{get(id:string):Promise<Pick<AgentSessionV1,"agent_session_id"|"status"|"goal_request"|"planning_admission"|"authoritative_goal_digest">|undefined>};
 signal:AbortSignal;
}
async function preserveSeriesRetryRecipe(entry:DesktopCreationEntry,attempt:CreationPlanningAttemptV2):Promise<boolean>{
 if(attempt.journal_revision===null)return false;
 const boundary=attempt.journal_revision;
 let marker:CreationJournalEventV2|undefined;
 await entry.journal.visit(attempt.task_session_id,event=>{
  if(event.sequence<boundary&&event.payload.type!=="recovery.chat.message"&&event.payload.type!=="recovery.chat.reply")marker=event;
 });
 if(marker?.payload.type!=="planning.retry"||attempt.operation_id!==seriesPlanningRetryOperationId(marker))return false;
 const state=await entry.sessions.get(attempt.task_session_id);
 if(!state||marker.task_session_id!==attempt.task_session_id||marker.document_revision!==attempt.document.revision||marker.stage!==state.session.current_stage||
    marker.payload.expected_revision!==attempt.aggregate_revision||marker.payload.metadata_revision!==attempt.metadata_revision){
  throw Error("series_authoring_retry_owner_changed");
 }
 return true;
}
export async function resolvePlanningSeriesAuthoringOwner(options:PlanningOwnerOptions,agentSessionId:string):Promise<SeriesAuthoringOwner|undefined>{
 const session=await options.agents.get(agentSessionId);if(!session?.planning_admission)return undefined;
 const admission=agentPlanningAdmissionSchema.parse(session.planning_admission),original=admission.original_request;if(original.kind!=="task_session_generate")return undefined;
 const id=original.generate.task_session_id,attempt=await options.entry.planning.getAttempt(original.generate.idempotency_key),task=await options.tasks.get(id);
 if(!attempt||!task||attempt.task_session_id!==id||admission.host_selection.task_session_id!==id||original.generate.expected_revision!==attempt.metadata_revision||task.current_planning_operation_id!==attempt.operation_id)throw Error("series_planning_owner_changed");
 const preparation=await authenticateCreationPreparationOwner(options.entry,options.tasks,task,options.signal);
 const check=async()=>{
  options.signal.throwIfAborted();await preparation.check();
  const latest=await options.agents.get(agentSessionId);
  if(!latest||latest.status!=="planning"||latest.agent_session_id!==agentSessionId||hash(latest.planning_admission)!==hash(admission)||latest.authoritative_goal_digest!==hash(latest.goal_request)||admission.submitted_goal_digest!==hash(admission.submitted_goal)||!await options.entry.planningOriginCurrent(attempt))throw Error("series_planning_owner_changed");
  const work={id:attempt.document.id,revision:attempt.document.revision,digest:hash(attempt.document)};
  if(hash(latest.goal_request.constraints.current_work_ref)!==hash(work)||hash(admission.submitted_goal.constraints.current_work_ref)!==hash(work))throw Error("series_planning_work_changed");
 };
 const retained=seriesAuthoringRetainedReader(options.entry,options.signal);
 const preserveRetainedRecipe=retained?await preserveSeriesRetryRecipe(options.entry,attempt):false;
 const owner=await resolveSeriesAuthoringOwner({read:()=>options.entry.sessions.get(id),authorize:check,preserveRetainedRecipe,...(retained?{retained}:{})});
 if(!owner||preserveRetainedRecipe||!options.entry.dependencies.seriesIterationBaselines)return owner;
 const state=await options.entry.sessions.get(id);
 if(!state||state.document.work_kind!=="series")return owner;
 const readIterationAudio=await seriesAuthoringIterationAudio(options.entry,state,options.signal);
 await check();
 return readIterationAudio?{...owner,readIterationAudio}:owner;
}
