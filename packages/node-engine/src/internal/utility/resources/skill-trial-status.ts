import { skillTrialStatusSchema, type SkillTrialStatus } from "@onepix/contracts";
import { requireOwnerScope, unwrapResource, type ResourceAccessContext } from "@onepix/application";
import { sameResourceRevision, sameResourceScope } from "@onepix/domain";
import { resourceMutationOutcomeSchema, resourceToolResultSchema, type SkillResourceBody } from "@onepix/library-management";
import { FileCreationJournalStore, FileCreationSessionStore, FileCreationModelPinStore, type SkillEvaluationTrialAdmission, type FileResourceOwnerRepository } from "@onepix/persistence";
import { z } from "zod";
import { reduceCreationJournal, type CreationJournalHeadV1 } from "@onepix/agent-contracts";
import { creationModelIdentitySchema } from "../agent/runtime-factory.js";
type Sources = {readonly repositories:{readonly skill:Pick<FileResourceOwnerRepository<SkillResourceBody>,"get"|"readValidationIssues">}};
const proveOutput=z.object({schema_version:z.literal(1),trial_id:skillTrialStatusSchema.shape.trial_id,state:z.enum(["passed","pending","failed"]),issues:z.array(z.string()).max(32),proof_digest:z.string().regex(/^[a-f0-9]{64}$/u).nullable()}).strict();
const boundedIssues=(issues:readonly string[])=>issues.slice(0,16).map(issue=>issue.slice(0,512));
export function originalProtectedTrialIssues(output:unknown,trialId:string):string[]{
 const result=proveOutput.safeParse(output);
 return result.success&&result.data.trial_id===trialId?boundedIssues(result.data.issues):["skill_trial_original_validation_unavailable"];
}
/** Shared read facet; no evaluator, command dispatch, budget reservation or model call. */
export async function readSkillTrialStatus({root,sources,access,trial,now,journal=new FileCreationJournalStore(root)}:{root:string;sources:Sources;access:ResourceAccessContext;trial:SkillEvaluationTrialAdmission;now:()=>Date;journal?:Pick<FileCreationJournalStore,"visit">}):Promise<SkillTrialStatus>{
 requireOwnerScope(access,trial.candidate_ref.scope);
 if(!sameResourceScope(trial.scope,access.task_scope))throw Error("skill_trial_status_original_task_mismatch");
 const state=await new FileCreationSessionStore(root).get(trial.task_session_id);
 if(!state)throw Error("skill_trial_status_original_task_missing");
 if(!sameResourceScope(trial.scope,state.session.scope==="project"?{kind:"project",project_id:state.session.project_id!}:{kind:"global"}))throw Error("skill_trial_status_original_task_mismatch");
 const pin=await new FileCreationModelPinStore({root,modelSchema:creationModelIdentitySchema}).get({task_session_id:trial.task_session_id,continuation_id:trial.continuation_id,original_owner_digest:trial.original_owner_digest});
 if(!pin||pin.model.model_digest!==trial.model_digest)throw Error("skill_trial_status_original_model_missing");
      const current=unwrapResource(await sources.repositories.skill.get(access,{kind:"skill",id:trial.candidate_ref.id,scope:trial.candidate_ref.scope}));
      const events:import("@onepix/agent-contracts").CreationJournalEventV1[]=[];
      await journal.visit(trial.task_session_id,event=>events.push(event));
      const byId=new Map(events.map(event=>[event.event_id,event]));
      const trialAction=byId.get(trial.action_event_id);
      if(trialAction?.payload.type!=="action.intent"||trialAction.payload.operation_id!==trial.action_operation_id)throw Error("skill_trial_status_original_admission_missing");
      const evidence: z.infer<typeof skillTrialStatusSchema>["evidence"]=[];
      let validation:"passed"|"failed"|"pending"|"unknown"|undefined;
      let validationIssues:string[]=[];
      for(const action of events){
        if(action.payload.type!=="action.intent"||action.sequence<=trialAction.sequence)continue;
        const decision=byId.get(action.payload.decision_event_id);
        if(decision?.payload.type!=="model.decision"||decision.payload.decision.type!=="command")continue;
        const tool=decision.payload.decision.tool.id;
        const observed=events.findLast(event=>event.payload.type==="action.observation"&&event.payload.action_event_id===action.event_id);
        const status=observed?.payload.type==="action.observation"?observed.payload.status:"unknown";
        if((tool==="resources.skill.mutate"||tool==="resources.skill.prove")&&typeof decision.payload.decision.input==="object"&&decision.payload.decision.input!==null&&"trial_id" in decision.payload.decision.input&&decision.payload.decision.input.trial_id===trial.trial_id){
          validationIssues=[];
          if(status==="failed"){validation="failed";validationIssues=["skill_trial_original_validation_action_failed"];}
          else if(status!=="succeeded"){validation="unknown";validationIssues=["skill_trial_original_validation_unavailable"];}
          else if(tool==="resources.skill.prove"){
            const result=proveOutput.safeParse(observed?.payload.type==="action.observation"?observed.payload.output:undefined);
            validationIssues=originalProtectedTrialIssues(observed?.payload.type==="action.observation"?observed.payload.output:undefined,trial.trial_id);
            validation=result.success&&result.data.trial_id===trial.trial_id?result.data.state==="passed"?"passed":result.data.state:"unknown";
          }else{
            const result=resourceToolResultSchema(resourceMutationOutcomeSchema).safeParse(observed?.payload.type==="action.observation"?observed.payload.output:undefined);
            if(!result.success)validation="unknown";
            else if(result.data.status==="error"){validation="failed";validationIssues=boundedIssues([result.data.error.message]);}
            else if(result.data.value.settlement==="pending")validation="pending";
            else if(result.data.value.settlement==="superseded")validation="failed";
            else {
              const receipt=result.data.value.completion_receipt;
              const issues=receipt&&receipt.resource_ref&&sameResourceRevision(receipt.resource_ref,trial.candidate_ref)?await sources.repositories.skill.readValidationIssues(access,receipt):undefined;
              validationIssues=issues?boundedIssues(issues):["skill_trial_original_validation_diagnostics_unavailable"];
              validation=result.data.value.completion_receipt?.result&&"validation" in result.data.value.completion_receipt.result?result.data.value.completion_receipt.result.validation==="passed"?"passed":result.data.value.completion_receipt.result.validation==="failed"?"failed":"pending":"unknown";
            }
            if(validation==="pending"&&!validationIssues.length)validationIssues=["skill_trial_original_validation_pending"];
          }
          continue;
        }
        if(action.payload.continuation_id!==trial.continuation_id)continue;
        if(!["workspace.","browser.","web.","creation.compose","pipeline.execute"].some(prefix=>tool.startsWith(prefix)))continue;
        const request=byId.get(decision.payload.request_event_id);
        if(request?.payload.type!=="model.request"||!request.payload.applied_resources.some(page=>page.trial_id===trial.trial_id&&sameResourceRevision(page.ref,trial.candidate_ref)&&page.page_digest===trial.page_digest))continue;
        if(evidence.length<16)evidence.push({action_event_id:action.event_id,command:tool,status});
      }
      const head=events.reduce<CreationJournalHeadV1|undefined>((head,event)=>reduceCreationJournal(head,event),undefined);
      const passed=validation==="passed";
      const failed=validation==="failed";
      const superseded=!current||!sameResourceRevision(current.state.ref,trial.candidate_ref)||current.state.status.lifecycle!=="live";
      const closed=head?.continuation?.continuation_id!==trial.continuation_id||head?.continuation?.status!=="active"||Date.parse(trial.deadline_at)<=now().getTime();
      const resolved:z.infer<typeof skillTrialStatusSchema.shape.state>=superseded?"superseded":passed?"passed":failed?"failed":closed?"closed":evidence.some(item=>item.status==="running")?"running":evidence.length||validation==="unknown"||validation==="pending"?"awaiting_evidence":"admitted";
      return skillTrialStatusSchema.parse({schema_version:1,trial_id:trial.trial_id,candidate_ref:trial.candidate_ref,state:resolved,issues:boundedIssues([...validationIssues,...(resolved==="superseded"?["skill_trial_superseded"]:resolved==="closed"?["trial_context_closed"]:resolved==="awaiting_evidence"&&evidence.some(item=>item.status==="unknown")?["skill_trial_original_outcome_unknown"]:[])]),evidence});
}

/** Expected historical proof loss is displayable; authorization and identity errors still fail closed. */
export function unavailableSkillTrialProofIssue(error:unknown):string|undefined{
 if(!(error instanceof Error))return undefined;
 return ["skill_trial_status_original_task_missing","skill_trial_status_original_model_missing","skill_trial_status_original_admission_missing","creation_model_pin_quarantined","record_quarantined","journal_committed_history_invalid","journal_committed_event_missing","Skill trial has quarantined evidence"].includes(error.message)?error.message:undefined;
}
