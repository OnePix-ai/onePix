import type {CreationQualityReportV2,CreationQualityTargetV2,CreationQualityRemedyV2} from "@onepix/domain";
import {canonicalCreationValue,creationStateSchema,CreationSessionError,type CreationSessionStore,type CreationStateV2} from "./contracts.js";
import {creationRepairRequestSchema,creationRepairAttemptSchema,type CreationRepairRequest,type CreationRepairAttempt} from "./repair-contracts.js";
import {qualityRepairInput} from "./quality-inputs.js";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
export interface CreationRepairAuthority {
 /** Authenticate current report/output, actual action intent, exact original policy/targets/locks and remaining parent authority. */
 verify(request:CreationRepairRequest,state:CreationStateV2,signal:AbortSignal):Promise<{report:CreationQualityReportV2;policy_digest:string;parent_allowance_id:string;max_automatic_attempts:0|1;remedies:readonly CreationQualityRemedyV2["kind"][];targets:readonly CreationQualityTargetV2[];production?:{work_id:string;paid_rounds_granted:0|1;affected_media_nodes:readonly string[];snapshot_digest:string}}>;
 /** Read only the original local receipt or operation outcome; never dispatch here. */
 outcome(attempt:CreationRepairAttempt,signal:AbortSignal):Promise<{status:"succeeded"|"failed"|"unknown"|"cancelled";receipt_revision?:number}>;
}
/** Revision-safe attempt history in the existing session CAS; no dispatch or independent spend accounting. */
type CreationRepairServiceOptions={sessions:CreationSessionStore;authority:CreationRepairAuthority;digest:(value:unknown)=>string;clock:{now():Date}};
export class CreationRepairService {
 readonly options:CreationRepairServiceOptions;
 constructor(options:CreationRepairServiceOptions){this.options=options;}
 async reserve(raw:CreationRepairRequest,signal:AbortSignal){
  const request=creationRepairRequestSchema.parse(raw),{sessions,authority,digest}=this.options;
  signal.throwIfAborted();const state=await sessions.get(request.task_session_id);if(!state)throw Error("repair_session_missing");
  const scope=await authority.verify(request,state,signal),report=scope.report;
  if(report.id!==request.report_id||report.task_session_id!==request.task_session_id||report.work.id!==state.document.id||!state.parent_allowance||state.parent_allowance.owner_id!==scope.parent_allowance_id)throw Error("repair_original_authority_mismatch");
  const finding=report.findings.find(row=>row.id===request.finding_id);
  if(!finding||!["fail","concern"].includes(finding.status)||!finding.targets.some(target=>same(target,request.target))||!finding.remedies.some(remedy=>remedy.kind===request.remedy&&same(remedy.target,request.target))||!scope.targets.some(target=>same(target,request.target))||!scope.remedies.includes(request.remedy)||request.mode==="automatic"&&scope.max_automatic_attempts!==1)throw Error("repair_remedy_not_admitted");
  const relevant_input_digest=digest(qualityRepairInput(state.document,finding.category,request.target));
  const stable_input_key=digest([finding.category,request.target,relevant_input_digest,scope.policy_digest]);
  const identity={...request,expected_revision:undefined},request_digest=digest(identity),attemptId=digest([stable_input_key,request.mode==="automatic"?"automatic":["explicit",request.explicit_authorization_id]]);
  const previous=state.repair_attempts?.find(row=>row.request.operation_id===request.operation_id);
  if(previous){if(previous.request_digest!==request_digest||previous.stable_input_key!==stable_input_key)throw Error("repair_original_identity_conflict");return {created:false,attempt:previous};}
  const sameInput=state.repair_attempts?.filter(row=>row.stable_input_key===stable_input_key)??[];
  if(sameInput.some(row=>row.status==="unknown"||row.status==="reserved"))throw Error("repair_same_input_unknown");
  if(sameInput.some(row=>request.mode==="automatic"?row.request.mode==="automatic":row.request.mode==="explicit"&&row.request.explicit_authorization_id===request.explicit_authorization_id))throw Error("repair_same_input_attempted");
  const productionRequired=state.document.work_kind==="asset_preparation"||state.document.work_kind==="video"&&state.document.production?.recipe.id==="short-drama";
  if(productionRequired&&!scope.production)throw Error("production_repair_scope_missing");
  let production:CreationRepairAttempt["production"];
  if(scope.production){
   const policy=scope.production,kind=request.remedy==="regenerate"?"paid":"local",nodes=[...policy.affected_media_nodes];
   if(policy.work_id!==state.document.id||new Set(nodes).size!==nodes.length)throw Error("production_repair_scope_mismatch");
   const history=(state.repair_attempts??[]).filter(attempt=>!attempt.production||attempt.production.work_id===policy.work_id),local=history.filter(attempt=>attempt.production?.kind==="local"||!attempt.production&&attempt.request.remedy!=="regenerate").length,paid=history.filter(attempt=>attempt.production?.kind==="paid"||!attempt.production&&attempt.request.remedy==="regenerate").length;
   if(kind==="local"&&local>=2)throw Error("production_repair_local_limit");
   if(kind==="paid"){if(policy.paid_rounds_granted!==1)throw Error("production_repair_paid_not_granted");if(nodes.length<1||nodes.length>3)throw Error("production_repair_impact_required");if(paid>=1)throw Error("production_repair_paid_limit");}
   production={policy_version:"production-repair-v1",work_id:policy.work_id,kind,affected_media_nodes:nodes,snapshot_digest:policy.snapshot_digest};
  }
  if(state.revision!==request.expected_revision)throw new CreationSessionError("REVISION_CONFLICT");
  const now=this.options.clock.now().toISOString(),attempt=creationRepairAttemptSchema.parse({schema_version:1,id:attemptId,stable_input_key,request,request_digest,category:finding.category,relevant_input_digest,policy_digest:scope.policy_digest,parent_allowance_id:scope.parent_allowance_id,document_revision:state.document.revision,report_digest:digest(report),...(production?{production}:{}),status:"reserved",created_at:now,updated_at:now});
  signal.throwIfAborted();const confirmed=await authority.verify(request,state,signal);
  if(!same(confirmed,scope))throw Error("repair_authority_changed");
  signal.throwIfAborted();state.repair_attempts=[...(state.repair_attempts??[]),attempt];state.revision++;
  if(!await sessions.save(creationStateSchema.parse(state),request.expected_revision))throw new CreationSessionError("REVISION_CONFLICT");
  return {created:true,attempt};
 }
 async reconcile(taskSessionId:string,attemptId:string,signal:AbortSignal){
  const state=await this.options.sessions.get(taskSessionId),attempt=state?.repair_attempts?.find(row=>row.id===attemptId);if(!state||!attempt)throw Error("repair_original_missing");
  if(!["reserved","unknown"].includes(attempt.status))return attempt;
  const outcome=await this.options.authority.outcome(attempt,signal),expected=state.revision;
  const settled=creationRepairAttemptSchema.parse({...attempt,...outcome,updated_at:this.options.clock.now().toISOString()});
  state.repair_attempts=state.repair_attempts!.map(row=>row.id===attemptId?settled:row);state.revision++;
  signal.throwIfAborted();if(!await this.options.sessions.save(creationStateSchema.parse(state),expected))throw new CreationSessionError("REVISION_CONFLICT");
  return settled;
 }
}
