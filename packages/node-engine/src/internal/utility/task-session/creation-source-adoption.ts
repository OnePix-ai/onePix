import {createSourceRefreshCommand} from "./creation-source-refresh.js";
import { createHash } from "node:crypto";
import { z } from "zod";
import { canonicalCreationValue, creationSourceAdoptInputSchema, creationSourceAdmissionSchema, creationSourceAdoptionSchema, type ArtifactPutRequest, type ArtifactStore, type CreationSessionStore, type CreationSourceAdoption } from "@onepix/application";
import { artifactRefSchema, relativeArtifactPathSchema, taskOwnershipScope } from "@onepix/domain";
import { workspaceCommandSchema, type CreationJournalEventV2 } from "@onepix/agent-contracts";
import { MAX_TASK_RESOURCE_BYTES, FileCreationSourceAdoptionStore, FileWorkspaceOwnerStore, FileWorkspaceOperationStore, FileCreationJournalStore, FileCreationInitializationStore, FileCreationAdmissionStore, FileTaskSessionStore, FsArtifactStore, FsTaskStore, FsTaskWorkspaceStore, TaskResourceStore } from "@onepix/persistence";
import type { AgentCommandDefinition, AgentCommandExecutionContext } from "@onepix/agent-execution";
import type { CreationResourceExecutionBinding } from "./creation-runner-factory.js";
import { creationAdmissionIdentity } from "@onepix/agent-contracts";
import type { DesktopCreationEntry } from "./creation-entry.js";
const digest=(v:unknown)=>createHash("sha256").update(canonicalCreationValue(v)).digest("hex");
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
const mediaKinds:Record<string,{kind:"image"|"video"|"audio";extension:string}>={"image/png":{kind:"image",extension:"png"},"image/jpeg":{kind:"image",extension:"jpg"},"image/webp":{kind:"image",extension:"webp"},"video/mp4":{kind:"video",extension:"mp4"},"video/webm":{kind:"video",extension:"webm"},"audio/wav":{kind:"audio",extension:"wav"},"audio/mpeg":{kind:"audio",extension:"mp3"},"audio/mp4":{kind:"audio",extension:"m4a"},"audio/ogg":{kind:"audio",extension:"ogg"},"audio/flac":{kind:"audio",extension:"flac"}};
export interface CreationSourceCommandOptions {entry:DesktopCreationEntry;taskSessionId:string;binding:CreationResourceExecutionBinding;resources:TaskResourceStore;artifacts:ArtifactStore;sourceAdmission(request:{session_id:string;action_id:string;import_operation_id:string},signal:AbortSignal):Promise<unknown>;sourceRefresh?(request:{session_id:string;action_id:string;adoption_id:string;expected_revision:number},signal:AbortSignal):Promise<unknown>}
type ImportedSource = Pick<CreationSourceAdoption["source"], "resource" | "byte_count">;

async function readImportedSource(resources: TaskResourceStore, source: ImportedSource, signal: AbortSignal) {
 if (source.byte_count > MAX_TASK_RESOURCE_BYTES) {
  const stream = await resources.snapshotStream(source.resource, signal);
  if (stream.size !== source.byte_count || stream.sha256 !== source.resource.digest) throw Error("source_adoption_resource_mismatch");
  return stream;
 }
 const resource = await resources.resolve(source.resource, signal);
 if (resource.size !== source.byte_count || createHash("sha256").update(resource.bytes).digest("hex") !== source.resource.digest) throw Error("source_adoption_resource_mismatch");
 return resource;
}

async function publishSnapshot(artifacts: ArtifactStore, target: Omit<ArtifactPutRequest,"bytes"|"admit">, source: Awaited<ReturnType<typeof readImportedSource>>, admit: () => Promise<void>) {
 if ("bytes" in source) return artifacts.put({...target, bytes: source.bytes, admit});
 if (!artifacts.putStream) throw Error("source_adoption_stream_unavailable");
 return artifacts.putStream({...target, size: source.size, sha256: source.sha256, chunks: source.chunks, admit});
}
export async function verifyCreationSourceAdoption(options:{root:string;tasksRoot?:string|undefined;sessions:CreationSessionStore;artifacts:Pick<ArtifactStore,"get"|"list"|"withVerifiedSource">},receipt:CreationSourceAdoption,signal:AbortSignal=new AbortController().signal){
 const source=receipt.source;
 const expectedId=`adoption_${digest({import_operation_id:source.import_operation_id,work_id:source.work_id,task_session_id:source.task_session_id}).slice(0,26)}`;
 if(receipt.id!==expectedId||receipt.artifact.id!==`art_${expectedId.slice(9)}`)throw Error("source_adoption_identity_mismatch");
 await verifyCreationSourceTask(options.root,options.tasksRoot,source,signal);
 const state=await options.sessions.get(source.task_session_id),owner=await new FileWorkspaceOwnerStore(options.root).get(source.task_session_id);
 if(!state||!owner||owner.revoked||state.document.id!==source.work_id||owner.task_id!==source.task_id||owner.original_sha256!==source.original_owner_digest||!same(owner.scope,source.scope)||state.session.scope!==source.scope.kind||state.session.project_id!==(source.scope.kind==="project"?source.scope.project_id:undefined))throw Error("source_adoption_work_access_denied");
 const store=new FileWorkspaceOperationStore(options.root),operation=await store.get(source.import_operation_id),imported=await store.getImport(source.import_operation_id);
 if(!operation||!imported?.resource||imported.status!=="committed"||operation.session_id!==source.task_session_id||operation.task_id!==source.task_id||operation.action_id!==source.import_action_id||operation.binding_sha256!==source.import_binding_digest||operation.command_sha256!==source.import_command_digest||operation.root_id!==source.root_id||operation.root_identity!==source.root_identity||operation.root_revision!==source.root_revision||imported.binding_sha256!==operation.binding_sha256||imported.byte_count!==source.byte_count||imported.sha256!==source.resource.digest||!same(imported.resource,source.resource))throw Error("source_adoption_import_mismatch");
 const events:CreationJournalEventV2[]=[];await new FileCreationJournalStore(options.root).visit(source.task_session_id,e=>{if(events.length>=10000)throw Error("source_adoption_journal_limit");events.push(e);});
 const adoptionAction=events.find(e=>e.event_id===source.action_id),importAction=events.find(e=>e.event_id===source.import_action_id);
 if(adoptionAction?.payload.type!=="action.intent"||digest(adoptionAction)!==source.action_digest||importAction?.payload.type!=="action.intent"||digest({task_session_id:source.task_session_id,operation_id:importAction.payload.operation_id})!==source.import_operation_id)throw Error("source_adoption_action_mismatch");
 const importDecisionId=importAction.payload.decision_event_id,adoptionDecisionId=adoptionAction.payload.decision_event_id;
 const importDecision=events.find(e=>e.event_id===importDecisionId),adoptionDecision=events.find(e=>e.event_id===adoptionDecisionId);
 if(importDecision?.payload.type!=="model.decision"||importDecision.payload.decision.type!=="command"||importDecision.payload.decision.tool.id!=="workspace.import"||adoptionDecision?.payload.type!=="model.decision"||adoptionDecision.payload.decision.type!=="command"||adoptionDecision.payload.decision.tool.id!=="creation.source.adopt"||digest(adoptionDecision.payload.decision.input)!==source.request_digest)throw Error("source_adoption_action_mismatch");
 const command=workspaceCommandSchema.parse(importDecision.payload.decision.input);
 if(command.operation!=="import"||command.path!==source.relative_path||command.root_id!==source.root_id||command.expected_sha256!==source.resource.digest||digest(command)!==source.import_command_digest)throw Error("source_adoption_import_mismatch");
 const record=(await options.artifacts.list(receipt.artifact.task_id)).find(v=>v.path===receipt.record.path);
 if(!record||!same(record,receipt.record)||record.size!==source.byte_count||record.sha256!==receipt.artifact.digest)throw Error("source_adoption_snapshot_corrupt");
 if(record.size>MAX_TASK_RESOURCE_BYTES && options.artifacts.withVerifiedSource) {
  await options.artifacts.withVerifiedSource(record, async () => {}, signal);
 } else {
  const bytes=await options.artifacts.get(receipt.artifact.task_id,receipt.record.path);
  if(!bytes||bytes.byteLength!==source.byte_count||createHash("sha256").update(bytes).digest("hex")!==receipt.artifact.digest)throw Error("source_adoption_snapshot_corrupt");
 }
 signal.throwIfAborted();return receipt;
}
/** Historical verification uses saved import/task bytes and current work access, never external source binding. */
export async function resolveCreationWorkspaceArtifact(options:Parameters<typeof verifyCreationSourceAdoption>[0],sessionId:string,raw:unknown,signal:AbortSignal=new AbortController().signal){
 const ref=artifactRefSchema.parse(raw);if(!/^art_[a-f0-9]{26}$/u.test(ref.id))return undefined;
 const saved=await new FileCreationSourceAdoptionStore(options.root).get(`adoption_${ref.id.slice(4)}`);
 if(!saved?.receipt)return undefined;
 if(saved.source.task_session_id!==sessionId||!same(saved.receipt.artifact,ref))throw Error("source_adoption_artifact_mismatch");
 return verifyCreationSourceAdoption(options,saved.receipt,signal);
}
async function readAdoption(options:Pick<CreationSourceCommandOptions,"entry"|"taskSessionId"|"resources"|"artifacts"> & Partial<Pick<CreationSourceCommandOptions,"sourceAdmission">>,raw:unknown,context:Pick<AgentCommandExecutionContext,"request"|"signal">&{task:Pick<AgentCommandExecutionContext["task"],"id">},recover=false){
 const {entry,resources,artifacts}=options,root=entry.dependencies.root,store=new FileCreationSourceAdoptionStore(root);
   context.signal.throwIfAborted();const input=creationSourceAdoptInputSchema.parse(raw),sessionId=options.taskSessionId,state=await entry.sessions.get(sessionId);
   if(!state)throw Error("source_adoption_work_access_denied");
   const id=`adoption_${digest({import_operation_id:input.import_operation_id,work_id:state.document.id,task_session_id:sessionId}).slice(0,26)}`,saved=await store.get(id);
   if(!saved)return {status:"unknown" as const,output:{reason:"source_adoption_incomplete"}};
   let action:CreationJournalEventV2|undefined;await entry.journal.visit(sessionId,event=>{if(event.event_id===saved.source.action_id)action=event;});
   if(!action||action.payload.type!=="action.intent"||saved.source.action_digest!==digest(action)||saved.source.request_digest!==digest(input)||saved.source.task_session_id!==sessionId||!same(context.request,{schema_version:1,command_id:`cmd_${action.event_id.replaceAll("-","")}`,task_id:`agtask_${digest(sessionId).slice(0,32)}`,command:{id:"creation.source.adopt",version:"1.0.0"},input,idempotency_key:digest({task_session_id:sessionId,operation_id:action.payload.operation_id})})||context.task.id!==context.request.task_id)throw Error("source_adoption_original_conflict");
   const verification={root,tasksRoot:entry.dependencies.sourceTasksRoot,sessions:entry.sessions.store,artifacts};
   let receipt=saved.receipt;
   if(!receipt&&recover){
    const resource=await readImportedSource(resources,saved.source,context.signal),media=mediaKinds[resource.mediaType];
    if (!media) throw Error("source_adoption_resource_mismatch");
    const target = {task_id: saved.source.task_id, kind: media.kind, path: relativeArtifactPathSchema.parse(`adopted/${id}.${media.extension}`)};
    const existing = (await artifacts.list(target.task_id)).find(value => value.path === target.path);
    let record = existing;
    if (!record) {
     const admit = options.sourceAdmission;
     if (!admit) return {status:"unknown" as const,output:{reason:"source_adoption_incomplete"}};
     const checkLive = async () => {
      context.signal.throwIfAborted();
      const proof = await admit({session_id:sessionId, action_id:saved.source.action_id, import_operation_id:input.import_operation_id}, context.signal);
      if (!same(creationSourceAdmissionSchema.parse(proof), saved.source)) throw Error("source_adoption_authority_changed");
     };
     await verifyCreationSourceTask(root,entry.dependencies.sourceTasksRoot,saved.source,context.signal);
     await checkLive();
     record = await publishSnapshot(artifacts,target,resource,checkLive);
    }
    if(record.kind!==media.kind||record.sha256!==saved.source.resource.digest||record.size!==saved.source.byte_count)throw Error("source_adoption_snapshot_corrupt");
    receipt=creationSourceAdoptionSchema.parse({schema_version:1,id,source:saved.source,artifact:{schema_version:1,id:`art_${id.slice(9)}`,task_id:saved.source.task_id,kind:media.kind,digest:saved.source.resource.digest},record,created_at:action.timestamp});
    const candidate=receipt;
    const check=async()=>{await verifyCreationSourceAdoption(verification,candidate,context.signal);};
    await check();
    // The manifest is already committed; this idempotent read clears only its matching pending marker.
    const checkAccess=async()=>{
     context.signal.throwIfAborted();
     const current=await entry.sessions.get(sessionId),owner=await new FileWorkspaceOwnerStore(root).get(sessionId);
     if(!current||!owner||owner.revoked||current.document.id!==saved.source.work_id||owner.task_id!==saved.source.task_id||owner.original_sha256!==saved.source.original_owner_digest||!same(owner.scope,saved.source.scope)||current.session.scope!==saved.source.scope.kind||current.session.project_id!==(saved.source.scope.kind==="project"?saved.source.scope.project_id:undefined))throw Error("source_adoption_work_access_denied");
     context.signal.throwIfAborted();
    };
    if (existing) {
     const published=await publishSnapshot(artifacts,target,resource,checkAccess);
     if(!same(published,existing))throw Error("source_adoption_snapshot_corrupt");
    }
    await check();await store.finish(candidate,check);
   }
   if(!receipt)return {status:"unknown" as const,output:{reason:"source_adoption_incomplete"}};
   return {status:"succeeded" as const,output:output(await verifyCreationSourceAdoption(verification,receipt,context.signal))};
  }

/** Explicit Continue may seal only the original pending source action's already published artifact. */
export async function reconcilePublishedCreationSourceAdoption(entry:DesktopCreationEntry,sessionId:string,signal:AbortSignal){
 const head=await entry.journal.readHead(sessionId),cursor=head?.continuation;
 if(cursor?.status!=="active"||!cursor.active_action||cursor.conversation||!entry.dependencies.sourceTasksRoot)return;
 let action:CreationJournalEventV2|undefined,decision:CreationJournalEventV2|undefined;
 await entry.journal.visit(sessionId,event=>{if(event.event_id===cursor.active_action!.event_id)action=event;if(event.event_id===cursor.active_decision?.event_id)decision=event;});
 if(action?.payload.type!=="action.intent"||decision?.payload.type!=="model.decision"||decision.payload.decision.type!=="command"||decision.payload.decision.tool.id!=="creation.source.adopt"||action.payload.decision_event_id!==decision.event_id)return;
 const task_id=`agtask_${digest(sessionId).slice(0,32)}`;
 await readAdoption({entry,taskSessionId:sessionId,resources:new TaskResourceStore(entry.dependencies.sourceTasksRoot),artifacts:new FsArtifactStore(entry.dependencies.sourceTasksRoot,entry.dependencies.clock)},decision.payload.decision.input,{signal,task:{id:task_id},request:{schema_version:1,command_id:`cmd_${action.event_id.replaceAll("-","")}`,task_id,command:decision.payload.decision.tool,input:decision.payload.decision.input,idempotency_key:digest({task_session_id:sessionId,operation_id:action.payload.operation_id})}},true);
}
export function createCreatorSourceCommands(options:CreationSourceCommandOptions):readonly AgentCommandDefinition<unknown,unknown>[] {
 const {entry,binding,resources,artifacts}=options,root=entry.dependencies.root,store=new FileCreationSourceAdoptionStore(root);

 const commands:AgentCommandDefinition<unknown,unknown>[]=[{id:"creation.source.adopt",version:"1.0.0",sideEffect:"local-write",approval:"conditional",idempotency:"keyed",description:"Adopt the exact committed workspace.import operation into an immutable work artifact. Supply only its original operation_id. A browser.download operation is not a workspace import: use its returned media.artifact directly in revise_document. Changed workspace source bytes require a new import. Source snapshots remain stable.",inputSchema:creationSourceAdoptInputSchema,outputSchema:z.json(),
  async preflight(raw,context,recovering){
   const input=creationSourceAdoptInputSchema.parse(raw),owned=await binding.resolve(context,recovering?"lookup":"execute");
   if(!recovering)await owned.revalidate();
   const id=`adoption_${digest({import_operation_id:input.import_operation_id,work_id:owned.original.document.id,task_session_id:owned.task_session_id}).slice(0,26)}`;
   // Reservation precedes every adoption effect. An existing reservation is always reconciled.
   if(await store.get(id,context.signal))return undefined;
   let sourceAction:CreationJournalEventV2|undefined;const decisions=new Map<string,CreationJournalEventV2>();let count=0;
   await entry.journal.visit(owned.task_session_id,event=>{
    if(++count>10000)throw Error("source_adoption_journal_limit");
    if(event.payload.type==="model.decision")decisions.set(event.event_id,event);
    if(event.payload.type==="action.intent"&&digest({task_session_id:owned.task_session_id,operation_id:event.payload.operation_id})===input.import_operation_id)sourceAction=event;
   });
   const sourceDecision=sourceAction?.payload.type==="action.intent"?decisions.get(sourceAction.payload.decision_event_id):undefined;
   if(sourceDecision?.payload.type==="model.decision"&&sourceDecision.payload.decision.type==="command"&&sourceDecision.payload.decision.tool.id==="workspace.import"&&sourceDecision.payload.decision.tool.version==="1.0.0"){
    if(!recovering)return undefined;
    // Both registry lookup and reconciliation enter here. Only the original,
    // authenticated action can be settled, never an arbitrary missing receipt.
    const {action,decision,original,task_session_id}=owned;
    if(task_session_id!==options.taskSessionId||action.payload.type!=="action.intent"||
       action.payload.decision_event_id!==decision.event_id||decision.payload.type!=="model.decision"||
       decision.payload.decision.type!=="command"||decision.payload.decision.tool.id!=="creation.source.adopt"||
       !same(decision.payload.decision.input,input)||!same(owned.request,context.request)||
       context.request.idempotency_key!==digest({task_session_id,operation_id:action.payload.operation_id}))
      throw Error("source_adoption_original_conflict");
    const owners=new FileWorkspaceOwnerStore(root),owner=await owners.get(task_session_id);
    const originalDigest="original_owner" in original?original.original_owner.identity_digest:original.identity_digest;
    if(!owner||owner.revoked||owner.original_sha256!==originalDigest||!same(owner.scope,owned.access.task_scope))return undefined;
    // Publication always follows a durable reservation. Contradictory evidence
    // (an orphaned manifest entry) or a racing reservation remains uncertain.
    const prefix=`adopted/${id}.`;
    if((await artifacts.list(owner.task_id)).some(record=>record.path.toLowerCase().startsWith(prefix)))return undefined;
    await owned.revalidate();
    const current=await owners.get(task_session_id);
    if(!current||!same(current,owner)||await store.get(id,context.signal))return undefined;
    return {code:"source_adoption_not_started",retryable:true,message:"No source snapshot was reserved or published. Check workspace access and retry adoption with the original committed workspace.import operation_id."};
   }
   context.signal.throwIfAborted();
   if(await store.get(id,context.signal))return undefined;
   return{code:"source_adoption_workspace_import_required",retryable:true,message:"creation.source.adopt requires the original committed workspace.import operation_id. For browser.download, use its returned media.artifact directly in revise_document; do not pass the download operation_id here."};
  },
  async execute(raw,context){
   const input=creationSourceAdoptInputSchema.parse(raw),owned=await binding.resolve(context,"execute");await owned.revalidate();
   const request={session_id:owned.task_session_id,action_id:owned.action.event_id,import_operation_id:input.import_operation_id};
   const source=creationSourceAdmissionSchema.parse(await options.sourceAdmission(request,context.signal));
   if(source.task_session_id!==owned.task_session_id||source.action_id!==owned.action.event_id||source.action_digest!==digest(owned.action)||source.request_digest!==digest(input)||source.work_id!==owned.original.document.id||!same(source.scope,owned.access.task_scope))throw Error("source_adoption_host_proof_mismatch");
   const id=`adoption_${digest({import_operation_id:source.import_operation_id,work_id:source.work_id,task_session_id:source.task_session_id}).slice(0,26)}`;
   const prior=await store.get(id);
   if(prior?.receipt){if(!same(prior.source,source))throw Error("source_adoption_original_conflict");return output(await verifyCreationSourceAdoption({root,tasksRoot:entry.dependencies.sourceTasksRoot,sessions:entry.sessions.store,artifacts},prior.receipt,context.signal));}
   const check=async()=>{context.signal.throwIfAborted();await owned.revalidate();if(!same(creationSourceAdmissionSchema.parse(await options.sourceAdmission(request,context.signal)),source))throw Error("source_adoption_authority_changed");};
   await verifyCreationSourceTask(root,entry.dependencies.sourceTasksRoot,source,context.signal);
   await check();await store.reserve(id,source);
   const resource=await readImportedSource(resources,source,context.signal),media=mediaKinds[resource.mediaType];
   if(!media)throw Error("source_adoption_resource_mismatch");
   const artifact=artifactRefSchema.parse({schema_version:1,id:`art_${id.slice(9)}`,task_id:source.task_id,kind:media.kind,digest:source.resource.digest});
   await check();
   const record=await publishSnapshot(artifacts,{task_id:source.task_id,kind:media.kind,path:relativeArtifactPathSchema.parse(`adopted/${id}.${media.extension}`)},resource,check);
   await check();
   const receipt=creationSourceAdoptionSchema.parse({schema_version:1,id,source,artifact,record,created_at:owned.action.timestamp});
   await store.finish(receipt,check);return output(await verifyCreationSourceAdoption({root,tasksRoot:entry.dependencies.sourceTasksRoot,sessions:entry.sessions.store,artifacts},receipt,context.signal));
  },
  lookup:(raw,context)=>readAdoption(options,raw,context),
  reconcile:(raw,context)=>readAdoption(options,raw,context,true)

 }];
 if(options.sourceRefresh)commands.push(createSourceRefreshCommand(options));
 return commands.map(command=>({...command,reconcile:command.reconcile??(async(input:unknown,context:AgentCommandExecutionContext)=>await command.lookup!(input,context)??{status:"unknown" as const,output:{reason:"source_adoption_incomplete"}})}));
}
function output(receipt:CreationSourceAdoption){return {schema_version:1,artifact:receipt.artifact,record:receipt.record,origin:{workspace_adoption:{id:receipt.id,receipt_digest:digest(receipt)}},source:{root_id:receipt.source.root_id,path:receipt.source.relative_path,digest:receipt.source.resource.digest}};}

export async function verifyCreationSourceTask(root:string,tasksRoot:string|undefined,source:Pick<CreationSourceAdoption["source"],"task_session_id"|"task_id"|"original_owner_digest"|"scope"|"work_id"|"resource"|"byte_count">,signal:AbortSignal){
 if(!tasksRoot)throw Error("source_adoption_task_store_missing");
 const owner=await new FileWorkspaceOwnerStore(root).get(source.task_session_id);
 if(!owner||owner.revoked||owner.task_id!==source.task_id||owner.original_sha256!==source.original_owner_digest||!same(owner.scope,source.scope))throw Error("source_adoption_work_access_denied");
 const tasks=new FsTaskStore(tasksRoot),workspace=await new FsTaskWorkspaceStore(tasksRoot).loadSnapshot(source.task_id),metadata=await tasks.loadMetadata(source.task_id);
 if(!workspace||!metadata||!same(taskOwnershipScope(workspace),source.scope))throw Error("source_adoption_task_owner_mismatch");
 if(owner.source==="initialization"){
  if(workspace.output_policy!==source.scope.kind)throw Error("source_adoption_task_owner_mismatch");
  const original=await new FileCreationInitializationStore(root).get(source.task_session_id);if(!original)throw Error("source_adoption_original_missing");
  const {schema_version:_schema,identity_digest,created_at:_at,...input}=original;
  if(digest(input)!==identity_digest||identity_digest!==source.original_owner_digest||original.document.id!==source.work_id||!same(metadata.input,{schema_version:1,kind:"creation-workspace",task_session_id:source.task_session_id,original_sha256:identity_digest}))throw Error("source_adoption_task_owner_mismatch");
 }else{
  const original=await new FileCreationAdmissionStore(root).get(owner.source_operation_id),run=await tasks.loadRun(source.task_id),session=await new FileTaskSessionStore(root).get(source.task_session_id);
  if(!session||session.task_session_id!==source.task_session_id||!same(taskOwnershipScope(session),source.scope)||session.output_policy!==workspace.output_policy||!session.run_task_ids.includes(source.task_id)||
    !original||digest(creationAdmissionIdentity(original))!==original.identity_digest||original.identity_digest!==source.original_owner_digest||original.task_id!==source.task_id||original.task_session_id!==source.task_session_id||!same(taskOwnershipScope(original),source.scope)||original.document.id!==source.work_id||run?.origin?.kind!=="creation"||run.origin.task_session_id!==source.task_session_id||run.origin.operation_id!==original.operation_id)throw Error("source_adoption_task_owner_mismatch");
 }
 const resource=await readImportedSource(new TaskResourceStore(tasksRoot),source,signal);
 // The stream verifies the held file, byte count and digest when exhausted.
 if ("chunks" in resource) for await (const _ of resource.chunks) { signal.throwIfAborted(); }
 signal.throwIfAborted();
 return { mediaType:resource.mediaType, size:resource.size };
}
