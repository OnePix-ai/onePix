import {createHash} from "node:crypto";
import {creationDocumentSourceSchema,canonicalCreationValue} from "@onepix/application";
import {FileWorkspaceOperationStore,FileWorkspaceOwnerStore,TaskResourceStore} from "@onepix/persistence";
import {resourceRefSchema} from "@onepix/domain";
import {workspaceCommandSchema,type CreationJournalEventV1} from "@onepix/agent-contracts";
import type {DesktopCreationEntry} from "./creation-entry.js";
import {verifyCreationSourceTask} from "./creation-source-adoption.js";
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
/** Derive only from the immutable original Main import, independent of external root availability. */
export async function resolveCreationDocumentSource(entry:DesktopCreationEntry,sessionId:string,operationId:string,raw:unknown,signal:AbortSignal=new AbortController().signal){
 const resource=resourceRefSchema.parse(raw),root=entry.dependencies.root,tasksRoot=entry.dependencies.sourceTasksRoot;
 const owner=await new FileWorkspaceOwnerStore(root).get(sessionId),state=await entry.sessions.get(sessionId),store=new FileWorkspaceOperationStore(root),operation=await store.get(operationId),receipt=await store.getImport(operationId);
 if(!tasksRoot||!owner||owner.revoked||!state||!operation||!receipt||receipt.status!=="committed"||hash(receipt.resource)!==hash(resource)||receipt.sha256!==resource.digest||resource.task_id!==owner.task_id||operation.task_id!==owner.task_id||operation.session_id!==sessionId||operation.binding_sha256!==receipt.binding_sha256||state.session.scope!==owner.scope.kind||state.session.project_id!==(owner.scope.kind==="project"?owner.scope.project_id:undefined))throw Error("document_source_owner_mismatch");
 const events:CreationJournalEventV1[]=[];await entry.journal.visit(sessionId,event=>{if(events.length>=10000)throw Error("document_source_journal_limit");events.push(event);});
 const action=events.find(event=>event.event_id===operation.action_id);if(action?.payload.type!=="action.intent"||hash({task_session_id:sessionId,operation_id:action.payload.operation_id})!==operationId)throw Error("document_source_action_mismatch");
 const actionPayload=action.payload,decision=events.find(event=>event.event_id===actionPayload.decision_event_id);
 if(decision?.payload.type!=="model.decision"||decision.payload.decision.type!=="command"||decision.payload.decision.tool.id!=="workspace.import"||decision.payload.decision.tool.version!=="1.0.0")throw Error("document_source_command_mismatch");
 const command=workspaceCommandSchema.parse(decision.payload.decision.input);
 if(command.operation!=="import"||command.expected_sha256!==resource.digest||hash(command)!==operation.command_sha256||command.root_id!==operation.root_id)throw Error("document_source_command_mismatch");
 const resolved=await new TaskResourceStore(tasksRoot).resolve(resource,signal);
 const proof=creationDocumentSourceSchema.parse({schema_version:1,task_session_id:sessionId,work_id:state.document.id,scope:owner.scope,task_id:owner.task_id,original_owner_digest:owner.original_sha256,import_operation_id:operationId,import_action_id:action.event_id,import_action_digest:hash(action),import_command_digest:operation.command_sha256,import_binding_digest:operation.binding_sha256,root_id:operation.root_id,root_identity:operation.root_identity,root_revision:operation.root_revision,relative_path:command.path,resource,byte_count:receipt.byte_count,media_type:resolved.mediaType});
 await verifyCreationSourceTask(root,tasksRoot,proof,signal);
 if(resolved.size!==proof.byte_count)throw Error("document_source_bytes_mismatch");return proof;
}
