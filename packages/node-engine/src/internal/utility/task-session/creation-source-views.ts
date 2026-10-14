import {createHash} from "node:crypto";
import {canonicalCreationValue,creationSourceAffectedShots,creationSourceAdoptionOriginSchema,type ArtifactStore,type CreationStateV1} from "@onepix/application";
import {FileCreationSourceAdoptionStore,FileWorkspaceOwnerStore} from "@onepix/persistence";
import type {CreationJournalEventV1} from "@onepix/agent-contracts";
import type {TaskSessionDetailViewV1} from "@onepix/contracts";
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
/** Disposable index of saved source evidence. It performs no external source reads or publication. */
export async function creationSourceViews(root:string,state:CreationStateV1,events:readonly CreationJournalEventV1[],artifacts:Pick<ArtifactStore,"get">){
 const owner=await new FileWorkspaceOwnerStore(root).get(state.session.task_session_id);
 if(!owner||owner.revoked)return {links:[],truncated:false};
 const candidates=new Map<string,{receipt_digest:string;path:string}>();
 for(const event of events){
  if(event.payload.type!=="action.observation"||event.payload.status!=="succeeded")continue;
  const actionId=event.payload.action_event_id,action=events.find(value=>value.event_id===actionId);if(action?.payload.type!=="action.intent")continue;
  const decisionId=action.payload.decision_event_id,decision=events.find(value=>value.event_id===decisionId);
  if(decision?.payload.type!=="model.decision"||decision.payload.decision.type!=="command"||decision.payload.decision.tool.id!=="creation.source.adopt")continue;
  const output=event.payload.output as {origin?:{workspace_adoption?:unknown};source?:{path?:unknown}},origin=creationSourceAdoptionOriginSchema.safeParse(output?.origin?.workspace_adoption);
  if(origin.success&&typeof output?.source?.path==="string")candidates.set(origin.data.id,{receipt_digest:origin.data.receipt_digest,path:output.source.path});
 }
 const links:NonNullable<TaskSessionDetailViewV1["creation_source_links"]>=[],store=new FileCreationSourceAdoptionStore(root);
 for(const [id,original] of [...candidates].slice(-128)){
  try {
   const saved=await store.get(id);if(!saved?.receipt||hash(saved.receipt)!==original.receipt_digest||saved.source.task_session_id!==state.session.task_session_id||saved.source.work_id!==state.document.id||saved.source.original_owner_digest!==owner.original_sha256||saved.source.task_id!==owner.task_id||hash(saved.source.scope)!==hash(owner.scope))throw Error("source_view_unavailable");
   const latest=saved.refresh_history?.at(-1);
   const proven={adoption_id:id,path:latest?.path??saved.source.relative_path,original_path:saved.source.relative_path,refresh_revision:latest?.revision??0,...(latest?{checked_at:latest.checked_at}:{}),affected_shots:creationSourceAffectedShots(state.document,saved.receipt.artifact),artifact:saved.receipt.artifact};
   // Immutable receipt identity remains useful for repair even when the corresponding bytes fail.
   // A missing or mismatched receipt never reaches this branch and exposes no such provenance.
   let available=false;try{const bytes=await artifacts.get(saved.receipt.artifact.task_id,saved.receipt.record.path);available=Boolean(bytes&&bytes.byteLength===saved.source.byte_count&&createHash("sha256").update(bytes).digest("hex")===saved.receipt.artifact.digest);}catch{}
   links.push({...proven,status:!available?"snapshot-unavailable":owner.source_read_revoked?"permission-revoked":latest?.status??"not-refreshed",snapshot_status:available?"retained":"unavailable"});
  }catch {links.push({adoption_id:id,path:original.path,status:"snapshot-unavailable",refresh_revision:0,affected_shots:[],snapshot_status:"unavailable"});}
 }
 const latestOwner=await new FileWorkspaceOwnerStore(root).get(state.session.task_session_id);if(hash(latestOwner)!==hash(owner))throw Error("source_view_authority_changed");
 return {links,truncated:candidates.size>128};
}
