import { readResearchSettings } from "@onepix/node-engine/host";
import { freezeResearchAuthorization } from "@onepix/contracts/settings";
import { creationDirection, currentTaskComposition, type CreationResearchAuthorizationV1 } from "@onepix/domain";
import { verifyCreationConversationAction } from "@onepix/agent-execution";
import { createHash } from "node:crypto";
import { creatorResearchRequestSchema } from "@onepix/contracts";
import { canonicalCreationValue } from "@onepix/application";
import type { CreationJournalEventV2, CreationInitializationV2, CreationIntentGrantV2 } from "@onepix/agent-contracts";
import { FileCreationInitializationStore, FileCreationIntentStore, FileCreationAdmissionStore, FileCreationSessionStore, FileCreationJournalStore, FileCreationModelPinStore, FileTaskSessionStore } from "@onepix/persistence";
import { creationModelIdentitySchema } from "../creation-model-identity.js";
export const researchDigest=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const same=(left:unknown,right:unknown)=>canonicalCreationValue(left)===canonicalCreationValue(right);
/** Main reads original user and action evidence. No renderer/utility supplied scope or grant is trusted. */
export class CreatorResearchAuthority {
 constructor(readonly root:string,readonly configRoot?:string){}
 async resolve(raw:unknown,phase:"dispatch"|"lookup"){
  const request=creatorResearchRequestSchema.parse(raw),task=request.task_session_id;
  const sessions=new FileCreationSessionStore(this.root),journal=new FileCreationJournalStore(this.root);
  const current=await sessions.get(task),metadata=await new FileTaskSessionStore(this.root).get(task);
  if(!current||!metadata)throw Error("research_owner_missing");
  const events:CreationJournalEventV2[]=[];await journal.visit(task,event=>events.push(event));
  const head=await journal.readHead(task);
  const action=events.find(event=>event.event_id===request.action_event_id);
  if(!action||action.payload.type!=="action.intent")throw Error("research_action_missing");
  const actionPayload=action.payload;
  const decision=events.find(event=>event.event_id===actionPayload.decision_event_id);
  const start=events.find(event=>event.payload.type==="continuation.start"&&event.payload.continuation_id===actionPayload.continuation_id);
  if(!decision||decision.payload.type!=="model.decision"||decision.payload.decision.type!=="command"||!start)throw Error("research_decision_missing");
  if(!same(request.command,decision.payload.decision.tool)||!same(request.input,decision.payload.decision.input))throw Error("research_command_mismatch");
  const modelRequest=events.find(event=>decision.payload.type==="model.decision"&&event.event_id===decision.payload.request_event_id);
  if(!modelRequest||modelRequest.payload.type!=="model.request"||modelRequest.sequence>=decision.sequence||decision.sequence>=action.sequence)throw Error("research_request_missing");
  const activation=events.findLast(event=>event.sequence<start.sequence&&event.payload.type==="control.notice"&&event.payload.text.startsWith("Creation intent grant: "));
  let original:CreationInitializationV2|CreationIntentGrantV2|undefined;
  let kind:"initialization"|"intent"="initialization";
  if(activation?.payload.type==="control.notice"){
   const match=/^Creation intent grant: ([a-zA-Z0-9_-]+) ([a-f0-9]{64})$/u.exec(activation.payload.text);
   if(!match)throw Error("research_intent_invalid");
   kind="intent";const grant=await new FileCreationIntentStore(this.root).get(match[1]!);
   if(!grant||grant.identity_digest!==match[2])throw Error("research_intent_missing");
   const user=events.find(event=>event.event_id===grant.user_event_id);
   if(!user||user.payload.type!=="user.message"||user.payload.text!==grant.initial_message||user.sequence>=activation.sequence)throw Error("research_intent_user_boundary_invalid");
   const parent=grant.original_owner.source==="initialization"?await new FileCreationInitializationStore(this.root).get(task):await new FileCreationAdmissionStore(this.root).get(grant.original_owner.operation_id);
   if(!parent||parent.identity_digest!==grant.original_owner.identity_digest||parent.task_session_id!==task||parent.scope!==grant.scope||parent.project_id!==grant.project_id||parent.document.id!==grant.document.id)throw Error("research_intent_owner_changed");
   original=grant;
  }else original=await new FileCreationInitializationStore(this.root).get(task);
  if(!original?.research_authorization)throw Error("research_authorization_required");
  const {schema_version:_schema,created_at:_created,identity_digest,...input}=original;
  if(researchDigest(input)!==identity_digest)throw Error("research_original_identity_conflict");
  if(original.task_session_id!==task||original.scope!==current.session.scope||original.project_id!==current.session.project_id||metadata.project_id!==original.project_id||current.document.id!==original.document.id)throw Error("research_scope_mismatch");
  if(!original.research_authorization.allowed_actions.includes(request.command.id))throw Error("research_action_not_authorized");
  const pin=await new FileCreationModelPinStore({root:this.root,modelSchema:creationModelIdentitySchema}).get({task_session_id:task,continuation_id:actionPayload.continuation_id,original_owner_digest:identity_digest});
  if(!pin)throw Error("research_original_model_pin_missing");
  const nested=verifyCreationConversationAction({action,decision,request:modelRequest,events,head,state:current,phase,digest:researchDigest,model_digest:researchDigest(pin.model)});
  if(phase==="dispatch"&&!nested){
   if(events.some(event=>event.sequence>modelRequest.sequence&&(event.payload.type==="user.message"||event.payload.type==="control.notice")))throw Error("research_original_intent_changed");
   const cursor=head?.continuation;
   if(cursor?.status!=="active"||cursor.continuation_id!==actionPayload.continuation_id||cursor.active_action?.event_id!==action.event_id||cursor.active_decision?.event_id!==decision.event_id)throw Error("research_action_inactive");
   if(current.session.phase!=="working"||current.session.current_stage!==action.stage||current.document.revision!==action.document_revision)throw Error("research_original_work_changed");
  }
  // Bind live restrictions to this dispatch, never to the immutable owner or receipt key.
  let budgetLimit:CreationResearchAuthorizationV1["budget"]|undefined;
  if(phase==="dispatch"){
   // Downloads and screenshots publish files through the research import host.
   // This check also runs on each native commit revalidation, never on receipt lookup.
   if((request.command.id==="browser.download"||request.command.id==="browser.screenshot")&&
      currentTaskComposition(metadata.agent_composition)?.permission_mode==="read-only")throw Error("research_action_not_authorized");
   const latest=events.findLast(event=>event.payload.type==="user.message");
   const settings=this.configRoot?await readResearchSettings(this.configRoot):{};
   const effective=freezeResearchAuthorization(settings,original.research_authorization.connectors,original.research_authorization);
   if(!effective?.allowed_actions.includes(request.command.id)||
      (latest?.payload.type==="user.message"&&creationDirection(latest.payload.text).offline))throw Error("research_action_not_authorized");
   if(!same(effective.budget,original.research_authorization.budget))budgetLimit=effective.budget;
  }
  const finalHead=await journal.readHead(task),finalState=await sessions.get(task);
  if(finalHead?.revision!==head?.revision||finalState?.revision!==current.revision)throw Error("research_authority_changed");
  const owner={kind,operation_id:original.operation_id,identity_digest};
  return Object.freeze({request,owner,authorization:original.research_authorization,...(budgetLimit?{budgetLimit}:{}),
   grant_id:`research_grant_${researchDigest({task,owner})}`,operation_id:researchDigest({task,action:action.event_id,operation:actionPayload.operation_id}),
   input_digest:researchDigest({command:request.command,input:request.input,model_digest:pin.model.model_digest}),
   task_session_id:task,work_id:original.document.id,scope:original.scope,...(original.project_id?{project_id:original.project_id}:{}),
   request_digest:"request_digest" in original?original.request_digest:researchDigest({initial_message:original.initial_message??null,identity_digest}),
   model_digest:pin.model.model_digest,resource_digest:researchDigest(original.resources),created_at:original.created_at,
   continuation_id:actionPayload.continuation_id,action_event_id:action.event_id});
 }
}
