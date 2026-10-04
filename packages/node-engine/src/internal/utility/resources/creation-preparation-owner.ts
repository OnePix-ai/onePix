import {creationAdmissionAuthorization,creationAdmissionIdentity,creationInitializationSchema,creationAdmissionSchema,creationIntentGrantSchema} from "@onepix/agent-contracts";
import type {TaskSessionV1} from "@onepix/domain";
import type {TaskSessionStore} from "@onepix/application";
import type {DesktopCreationEntry} from "../task-session/creation-entry.js";
import {currentCreationIntent,intentDigest} from "../task-session/creation-intent.js";
export async function authenticateCreationPreparationOwner(creationEntry:DesktopCreationEntry,taskSessions:Pick<TaskSessionStore,"get">,task:TaskSessionV1,signal:AbortSignal,operationId?:string) {
    const intent=operationId?undefined:await currentCreationIntent(creationEntry,task.task_session_id);
    let kind:"initialization"|"admission"|"intent"=operationId?"admission":intent?"intent":"initialization";
    let original:import("@onepix/agent-contracts").CreationInitializationV1|import("@onepix/agent-contracts").CreationAdmissionV1|import("@onepix/agent-contracts").CreationIntentGrantV1|undefined=operationId?await creationEntry.admissions.get(operationId):intent?.grant??await creationEntry.initializations.get(task.task_session_id);
    const state=await creationEntry.sessions.get(task.task_session_id);
    if(!original){kind="admission";for(const operation of state?.operations??[]){const admitted=await creationEntry.admissions.get(operation.id);if(admitted){original=admitted;break;}}}
    if(!original||!state)throw Error("creation_resource_preparation_owner_missing");
    const validateIdentity=async(value:typeof original)=>{
      if(!value)throw Error("creation_resource_preparation_owner_missing");
      if(kind==="admission"){
        const admission=creationAdmissionSchema.parse(value);
        const operation=(await creationEntry.sessions.get(task.task_session_id))?.operations.find(item=>item.id===admission.operation_id);
        const document=await creationEntry.sessions.store.getDocument(task.task_session_id,admission.document.revision);
        if(intentDigest(creationAdmissionIdentity(admission))!==admission.identity_digest||intentDigest(admission.request)!==admission.input_digest)throw Error("creation_resource_preparation_admission_identity_mismatch");
        if(!document||intentDigest(document)!==intentDigest(admission.document)||operation&&(operation.document_revision!==admission.document.revision||operation.input_digest!==admission.input_digest||intentDigest(operation.authorization)!==intentDigest(creationAdmissionAuthorization(admission))||intentDigest(operation.resource_versions)!==intentDigest(document.resource_bindings)))throw Error("creation_resource_preparation_admission_payload_mismatch");
      }else{
        const parsed=kind==="intent"?creationIntentGrantSchema.parse(value):creationInitializationSchema.parse(value);
        const {schema_version:_schema,created_at:_at,identity_digest,...input}=parsed;
        if(intentDigest(input)!==identity_digest)throw Error("creation_resource_preparation_original_identity_mismatch");
        const document=await creationEntry.sessions.store.getDocument(task.task_session_id,parsed.document.revision);
        if(!document||intentDigest(document)!==intentDigest(parsed.document))throw Error("creation_resource_preparation_original_document_mismatch");
      }
    };
    await validateIdentity(original);
    const pinned=original,bytes=intentDigest(pinned),metadataDigest=intentDigest(task);
    const selection="resource_selection_intent" in pinned?pinned.resource_selection_intent:undefined;
    const expectedStyles=selection?selection.choices.flatMap(choice=>choice.observation.selection?.ref.kind==="style"?[{ref:choice.observation.selection.ref}]:[]):[];
    if(selection?.rendering_fallback)expectedStyles.push({ref:selection.rendering_fallback});
    const adoptionOperation=kind==="intent"?`intent_readiness_${intentDigest(pinned.operation_id).slice(0,40)}`:`readiness_bind_${intentDigest(task.task_session_id).slice(0,40)}`;
    const receipt=state.receipts.find(item=>item.operation_id===adoptionOperation);
    const adoptedDocument=receipt?await creationEntry.sessions.store.getDocument(task.task_session_id,receipt.document_revision):undefined;
    const adopted=kind==="admission"?Boolean(selection&&state.operations.some(item=>item.id===pinned.operation_id&&item.document_revision===pinned.document.revision)&&intentDigest(pinned.document.resource_bindings)===intentDigest(expectedStyles)&&intentDigest(state.document.resource_bindings)===intentDigest(expectedStyles)):Boolean(selection&&receipt&&adoptedDocument&&receipt.command_identity===intentDigest({kind:"revise_document",task_session_id:task.task_session_id,operation_id:adoptionOperation,document:adoptedDocument})&&intentDigest(adoptedDocument.resource_bindings)===intentDigest(expectedStyles)&&intentDigest(state.document.resource_bindings)===intentDigest(expectedStyles));
    const stateDocumentDigest=intentDigest(state.document);
    const check=async()=>{
      signal.throwIfAborted();
      const latest=await taskSessions.get(task.task_session_id),current=await creationEntry.sessions.get(task.task_session_id);
      const saved=kind==="intent"?(await currentCreationIntent(creationEntry,task.task_session_id))?.grant:kind==="initialization"?await creationEntry.initializations.get(task.task_session_id):await creationEntry.admissions.get(pinned.operation_id);
      if(!saved||intentDigest(saved)!==bytes||!latest||intentDigest(latest)!==metadataDigest||pinned.task_session_id!==task.task_session_id||pinned.project_id!==task.project_id||current?.session.scope!==pinned.scope||current.session.project_id!==pinned.project_id||current.document.id!==pinned.document.id||intentDigest(current.document)!==stateDocumentDigest)throw Error("creation_resource_preparation_owner_changed");
      await validateIdentity(saved);
      if(kind==="admission"&&((await creationEntry.journal.readHead(task.task_session_id))?.revision??null)!==("intent_journal_revision" in pinned?pinned.intent_journal_revision:null))throw Error("creation_resource_preparation_intent_changed");
      if(kind!=="admission"&&intentDigest(latest.agent_composition??null)!==intentDigest(("agent_composition" in pinned?pinned.agent_composition:undefined)??null))throw Error("creation_resource_preparation_selection_changed");
      if(current.operations.some(operation=>operation.cancel_requested_at&&["prepared","running","unknown","dispatched"].includes(operation.status)))throw Error("creation_resource_preparation_cancelled");
      signal.throwIfAborted();
    };
    await check();
    return {adopted,owner:{kind,operation_id:pinned.operation_id,identity_digest:pinned.identity_digest},...("resource_selection_intent" in pinned&&pinned.resource_selection_intent?{intent:pinned.resource_selection_intent}:{}),check};
}
