import {resolveCreationFileArtifact} from "../task-session/creation-file-references.js";
import { createHash } from "node:crypto";
import { canonicalCreationValue } from "@onepix/application";
import { resourceRefSchema, sameResourceScope } from "@onepix/domain";
import { FileCreationSourceAdoptionStore, FileWorkspaceOwnerStore, TaskResourceStore } from "@onepix/persistence";
import { creationSourceAdoptionOriginSchema } from "@onepix/application";
import type { CreationJournalEventV2 } from "@onepix/agent-contracts";
import type { CreationResourceExecution } from "../task-session/creation-runner-factory.js";
import type { DesktopCreationEntry } from "../task-session/creation-entry.js";
import { resolveCreationDocumentSource } from "../task-session/creation-document-source.js";
import { resolveCreationWorkspaceArtifact } from "../task-session/creation-source-adoption.js";
import { resolveCreationResearchArtifact } from "../task-session/creation-research-artifacts.js";
import type { ResourceAuthorSource } from "./resource-authoring.js";
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const bytesHash=(value:Uint8Array)=>createHash("sha256").update(value).digest("hex");
const MAX_BYTES=2_097_152;
function mediaType(path:string){const suffix=path.split(".").at(-1)?.toLowerCase();return ({png:"image/png",jpg:"image/jpeg",jpeg:"image/jpeg",webp:"image/webp",md:"text/markdown",txt:"text/plain",json:"application/json"} as Record<string,string>)[suffix??""]??"application/octet-stream";}
/** Handles identify immutable, host-verified events, current work, or retained imported/adopted bytes. */
export async function creationResourceAuthorSources(entry:DesktopCreationEntry,execution:CreationResourceExecution,signal:AbortSignal,requested?:readonly string[]):Promise<readonly ResourceAuthorSource[]> {
 await execution.revalidate();signal.throwIfAborted();
 const candidates:ResourceAuthorSource[]=[];
 const selected=requested?new Set(requested):undefined;
 const sourceHandle=(key:unknown,digest:string)=>`source_${hash([execution.task_session_id,key,digest])}`;
 const complete=()=>selected!==undefined&&[...selected].every(handle=>candidates.some(source=>source.handle===handle));
 const finish=async()=>{await execution.revalidate();signal.throwIfAborted();const conversation=(source:ResourceAuthorSource)=>source.kind==="user"||source.kind==="assistant";return [...candidates.filter(source=>!conversation(source)),...candidates.filter(conversation).reverse()];};
 const add=(kind:string,key:unknown,bytes:Uint8Array,media_type:string,provenance:string)=>{
  if(!bytes.length||bytes.length>MAX_BYTES)return;
  const digest=bytesHash(bytes),handle=sourceHandle(key,digest);
  if(!requested||requested.includes(handle))candidates.push({handle,kind,digest,media_type,base64:requested?Buffer.from(bytes).toString("base64"):"",byte_length:bytes.length,excerpt:media_type.startsWith("text/")||media_type==="application/json"?Buffer.from(bytes).toString("utf8").slice(0,512):"",provenance});
 };
 const current=await entry.sessions.get(execution.task_session_id);
 if(!current||!sameResourceScope(execution.access.task_scope,current.session.project_id?{kind:"project",project_id:current.session.project_id}:{kind:"global"}))throw Error("resource_authoring_work_scope_changed");
 add("work",[current.document.id,current.document.revision],Buffer.from(canonicalCreationValue(current.document)),"application/json",`Saved work ${current.document.id} revision ${current.document.revision}`);
 if(complete())return finish();
 const events:CreationJournalEventV2[]=[];
 await entry.journal.visit(execution.task_session_id,event=>{signal.throwIfAborted();if(events.length>=10000)throw Error("resource_authoring_journal_limit");if(event.sequence<execution.decision.sequence)events.push(event);});
 for(const event of events){const p=event.payload;if(p.type==="user.message"||p.type==="assistant.response"||p.type==="phase.feedback.response")add(p.type==="user.message"?"user":"assistant",event.event_id,Buffer.from(p.text),"text/plain",`${p.type} ${event.event_id} at sequence ${event.sequence}`);}
 if(complete())return finish();
 for(const artifact of current.document.artifacts){
  if(artifact.kind==="text"){add("work_text",[artifact.id,artifact.revision,artifact.digest],Buffer.from(artifact.content),"text/plain",`Saved work text ${artifact.id} revision ${artifact.revision}`);continue;}
  const ref=artifact.content;
  if(selected&&!selected.has(sourceHandle(ref,ref.digest)))continue;
  const producer=await entry.dependencies.workspaces.load(ref.task_id);
  if(!producer||producer.project_id!==current.session.project_id)throw Error("resource_authoring_artifact_scope_mismatch");
  const generated=await entry.dependencies.analysis?.source?.(execution.task_session_id,ref,signal);
  const adopted=generated?undefined:await resolveCreationWorkspaceArtifact({root:entry.dependencies.root,tasksRoot:entry.dependencies.sourceTasksRoot,sessions:entry.sessions.store,artifacts:entry.dependencies.artifacts},execution.task_session_id,ref);
  const researched=generated||adopted?undefined:await resolveCreationResearchArtifact({root:entry.dependencies.root,sessions:entry.sessions.store,artifacts:entry.dependencies.artifacts},execution.task_session_id,ref);
  const file=generated||adopted||researched?undefined:await resolveCreationFileArtifact({root:entry.dependencies.root,tasksRoot:entry.dependencies.sourceTasksRoot,sessions:entry.sessions.store,artifacts:entry.dependencies.artifacts},execution.task_session_id,ref,signal);
  if(!generated&&!adopted&&!researched&&!file&&!await entry.verifyOriginalFinalArtifact(ref))continue;
  if(generated&&generated.proof.work.digest!==hash(current.document))throw Error("resource_authoring_artifact_work_mismatch");
  const record=(await entry.dependencies.artifacts.list(ref.task_id)).find(record=>record.task_id===ref.task_id&&record.kind===ref.kind&&record.sha256===ref.digest);
  if(!record||record.size>MAX_BYTES)continue;
  const bytes=await entry.dependencies.artifacts.get(ref.task_id,record.path);
  if(!bytes||bytes.length!==record.size||bytesHash(bytes)!==ref.digest)throw Error("resource_authoring_artifact_digest_mismatch");
  add("generated_artifact",ref,bytes,mediaType(record.path),`Verified work artifact ${artifact.id} revision ${artifact.revision}`);
 }
 // Only successful original tool observations may nominate retained files; the adapters recheck all ownership.
 for(const event of events.slice(-128)){
  if(event.payload.type!=="action.observation"||event.payload.status!=="succeeded")continue;
  const p=event.payload,action=events.find(item=>item.event_id===p.action_event_id);
  if(action?.payload.type!=="action.intent")continue;const actionPayload=action.payload;
  const decision=events.find(item=>item.event_id===actionPayload.decision_event_id);
  if(decision?.payload.type!=="model.decision"||decision.payload.decision.type!=="command")continue;
  const output=p.output as {resource?:unknown;origin?:{workspace_adoption?:unknown}}|null;
  if(decision.payload.decision.tool.id==="workspace.import"&&entry.dependencies.sourceTasksRoot){
   const resource=resourceRefSchema.safeParse(output?.resource);if(!resource.success)continue;
   const operation=hash({task_session_id:execution.task_session_id,operation_id:actionPayload.operation_id});
   const proof=await resolveCreationDocumentSource(entry,execution.task_session_id,operation,resource.data,signal);
   if(proof.byte_count>MAX_BYTES)continue;
   const resolved=await new TaskResourceStore(entry.dependencies.sourceTasksRoot).resolve(resource.data,signal);
   add("retained_file",operation,resolved.bytes,resolved.mediaType,`Imported source ${resolved.displayName}; operation ${operation}`);
  }else if(decision.payload.decision.tool.id==="creation.source.adopt"){
   const origin=creationSourceAdoptionOriginSchema.safeParse(output?.origin?.workspace_adoption);if(!origin.success)continue;
   const saved=await new FileCreationSourceAdoptionStore(entry.dependencies.root).get(origin.data.id,signal),owner=await new FileWorkspaceOwnerStore(entry.dependencies.root).get(execution.task_session_id);
   if(!saved?.receipt||!owner||owner.revoked||owner.source_read_revoked||saved.source.task_session_id!==execution.task_session_id||saved.source.original_owner_digest!==owner.original_sha256||saved.source.task_id!==owner.task_id||!sameResourceScope(saved.source.scope,execution.access.task_scope)||hash(saved.receipt)!==origin.data.receipt_digest)throw Error("resource_authoring_retained_owner_mismatch");
   if(saved.source.byte_count>MAX_BYTES)continue;
   const bytes=await entry.dependencies.artifacts.get(saved.receipt.artifact.task_id,saved.receipt.record.path);
   if(!bytes||bytes.length!==saved.source.byte_count||bytesHash(bytes)!==saved.receipt.artifact.digest)throw Error("resource_authoring_retained_digest_mismatch");
   add("retained_file",origin.data.id,bytes,mediaType(saved.receipt.record.path),`Retained adopted source ${saved.source.relative_path}; ${origin.data.id}`);
  }
 }
 // Keep useful owned sources at the front: adding a retry message must not
 // move current work or verified files onto another source page.
 return finish();
}
