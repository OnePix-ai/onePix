import {createHash} from "node:crypto";
import {canonicalCreationValue,creationSourceAffectedShots,creationSourceAdoptionOriginSchema,type ArtifactStore,type CreationSourceAdoption,type CreationStateV2} from "@onepix/application";
import {FileCreationSourceAdoptionStore,FileWorkspaceOwnerStore} from "@onepix/persistence";
import type {CreationJournalEventV2} from "@onepix/agent-contracts";
import type {TaskSessionDetailViewV1} from "@onepix/contracts";
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
type SnapshotReader = Pick<ArtifactStore,"get"|"getVerified">;

/** The verified store checks the full immutable record, file identity, size and
 * SHA-256 while holding its guard. Basic readers still need a digest check. */
async function verifySnapshot(artifacts:SnapshotReader,receipt:CreationSourceAdoption) {
 const {record,artifact}=receipt;
 try {
  if(artifacts.getVerified)return (await artifacts.getVerified(record))?.byteLength===record.size;
  const bytes=await artifacts.get(artifact.task_id,record.path);
  return !!bytes&&bytes.byteLength===record.size&&createHash("sha256").update(bytes).digest("hex")===artifact.digest;
 }catch{return false;}
}

/** Disposable index of saved source evidence. It performs no external source reads or publication. */
export async function creationSourceViews(root:string,state:CreationStateV2,events:readonly CreationJournalEventV2[],artifacts:SnapshotReader){
 const owner=await new FileWorkspaceOwnerStore(root).get(state.session.task_session_id);
 if(!owner||owner.revoked)return {links:[],truncated:false};
 const decisions=new Set<string>(),actions=new Map<string,string>();
 const candidates=new Map<string,{receipt_digest:string;path:string}>();
 for(const event of events){
  if(event.task_session_id!==state.session.task_session_id)continue;
  const p=event.payload;
  if(p.type==="model.decision"&&p.decision.type==="command"&&p.decision.tool.id==="creation.source.adopt")decisions.add(event.event_id);
  if(p.type==="action.intent"&&decisions.has(p.decision_event_id))actions.set(event.event_id,p.operation_id);
  if(p.type!=="action.observation"||p.status!=="succeeded"||actions.get(p.action_event_id)!==p.operation_id)continue;
  const output=p.output as {origin?:{workspace_adoption?:unknown};source?:{path?:unknown}},origin=creationSourceAdoptionOriginSchema.safeParse(output?.origin?.workspace_adoption);
  if(origin.success&&typeof output?.source?.path==="string")candidates.set(origin.data.id,{receipt_digest:origin.data.receipt_digest,path:output.source.path});
 }
 const links:NonNullable<TaskSessionDetailViewV1["creation_source_links"]>=[],store=new FileCreationSourceAdoptionStore(root);
 // Share only the outcome for an identical record in this projection. Every
 // adoption still proves its own receipt, owner, scope and work independently.
 const snapshots=new Map<string,boolean>(),scopeDigest=hash(owner.scope);
 for(const [id,original] of [...candidates].slice(-128)){
  try {
   const saved=await store.get(id);if(!saved?.receipt||hash(saved.receipt)!==original.receipt_digest||saved.source.task_session_id!==state.session.task_session_id||saved.source.work_id!==state.document.id||saved.source.original_owner_digest!==owner.original_sha256||saved.source.task_id!==owner.task_id||hash(saved.source.scope)!==scopeDigest)throw Error("source_view_unavailable");
   const latest=saved.refresh_history?.at(-1);
   const proven={adoption_id:id,path:latest?.path??saved.source.relative_path,original_path:saved.source.relative_path,refresh_revision:latest?.revision??0,...(latest?{checked_at:latest.checked_at}:{}),affected_shots:creationSourceAffectedShots(state.document,saved.receipt.artifact),artifact:saved.receipt.artifact};
   // Immutable receipt identity remains useful for repair even when the corresponding bytes fail.
   // A missing or mismatched receipt never reaches this branch and exposes no such provenance.
   const key=canonicalCreationValue(saved.receipt.record);
   let available=snapshots.get(key);
   if(available===undefined){
    available=await verifySnapshot(artifacts,saved.receipt);
    snapshots.set(key,available);
   }
   links.push({...proven,status:!available?"snapshot-unavailable":owner.source_read_revoked?"permission-revoked":latest?.status??"not-refreshed",snapshot_status:available?"retained":"unavailable"});
  }catch {links.push({adoption_id:id,path:original.path,status:"snapshot-unavailable",refresh_revision:0,affected_shots:[],snapshot_status:"unavailable"});}
 }
 const latestOwner=await new FileWorkspaceOwnerStore(root).get(state.session.task_session_id);if(hash(latestOwner)!==hash(owner))throw Error("source_view_authority_changed");
 return {links,truncated:candidates.size>128};
}
