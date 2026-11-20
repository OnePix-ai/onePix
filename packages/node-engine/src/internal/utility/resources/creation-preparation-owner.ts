import {creationStyleBindingsCoverIntent} from "../task-session/creation-resources.js";
import {creationAdmissionAuthorization,creationAdmissionIdentity,creationInitializationSchema,creationAdmissionSchema,creationIntentGrantSchema,matchesCreationAdmissionJournal} from "@onepix/agent-contracts";
import {currentTaskComposition,isCreationResourceMaintenance,type TaskSessionV1} from "@onepix/domain";
import {FileCreationIntentStore} from "@onepix/persistence";
import type {TaskSessionStore} from "@onepix/application";
import type {DesktopCreationEntry} from "../task-session/creation-entry.js";
import {currentCreationIntent,intentDigest} from "../task-session/creation-intent.js";
export async function authenticateCreationPreparationOwner(creationEntry:DesktopCreationEntry,taskSessions:Pick<TaskSessionStore,"get">,task:TaskSessionV1,signal:AbortSignal,operationId?:string) {
    const intent=operationId?undefined:await currentCreationIntent(creationEntry,task.task_session_id);
    let kind:"initialization"|"admission"|"intent"=operationId?"admission":intent?"intent":"initialization";
    let original:import("@onepix/agent-contracts").CreationInitializationV2|import("@onepix/agent-contracts").CreationAdmissionV2|import("@onepix/agent-contracts").CreationIntentGrantV2|undefined=operationId?await creationEntry.admissions.get(operationId):intent?.grant??await creationEntry.initializations.get(task.task_session_id);
    const state=await creationEntry.sessions.get(task.task_session_id);
    if(!original){kind="admission";for(const operation of state?.operations??[]){const admitted=await creationEntry.admissions.get(operation.id);if(admitted){original=admitted;break;}}}
    if(!original||!state)throw Error("creation_resource_preparation_owner_missing");
    const validateIdentity=async(value:typeof original,ownerKind:typeof kind=kind)=>{
      if(!value)throw Error("creation_resource_preparation_owner_missing");
      if(ownerKind==="admission"){
        const admission=creationAdmissionSchema.parse(value);
        const operation=(await creationEntry.sessions.get(task.task_session_id))?.operations.find(item=>item.id===admission.operation_id);
        const document=await creationEntry.sessions.store.getDocument(task.task_session_id,admission.document.revision);
        if(intentDigest(creationAdmissionIdentity(admission))!==admission.identity_digest||intentDigest(admission.request)!==admission.input_digest)throw Error("creation_resource_preparation_admission_identity_mismatch");
        if(!document||intentDigest(document)!==intentDigest(admission.document)||operation&&(operation.document_revision!==admission.document.revision||operation.input_digest!==admission.input_digest||intentDigest(operation.authorization)!==intentDigest(creationAdmissionAuthorization(admission))||intentDigest(operation.resource_versions)!==intentDigest(document.resource_bindings)))throw Error("creation_resource_preparation_admission_payload_mismatch");
      }else{
        const parsed=ownerKind==="intent"?creationIntentGrantSchema.parse(value):creationInitializationSchema.parse(value);
        const {schema_version:_schema,created_at:_at,identity_digest,...input}=parsed;
        if(intentDigest(input)!==identity_digest)throw Error("creation_resource_preparation_original_identity_mismatch");
        const document=await creationEntry.sessions.store.getDocument(task.task_session_id,parsed.document.revision);
        if(!document||intentDigest(document)!==intentDigest(parsed.document))throw Error("creation_resource_preparation_original_document_mismatch");
      }
    };
    await validateIdentity(original);
    const pinned=original,bytes=intentDigest(pinned),metadataDigest=intentDigest(task);
    const selection="resource_selection_intent" in pinned?pinned.resource_selection_intent:undefined;
    const pinnedIntent=kind==="intent"?creationIntentGrantSchema.parse(pinned):undefined;
    const inherited=pinnedIntent?.retained_resource_readiness;
    let adoptionSource=pinned,adoptionKind=kind;
    const readInherited=async()=>{
      if(!inherited)return;
      if(!isCreationResourceMaintenance("initial_message" in pinned?pinned.initial_message??"":"")||inherited.owner.operation_id===pinned.operation_id)throw Error("creation_resource_readiness_purpose_mismatch");
      const source=inherited.owner.kind==="intent"?await new FileCreationIntentStore(creationEntry.dependencies.root).get(inherited.owner.operation_id):await creationEntry.initializations.get(task.task_session_id);
      if(!source)throw Error("creation_resource_readiness_source_missing");
      await validateIdentity(source,inherited.owner.kind);
      const sourceIntent=inherited.owner.kind==="intent"?creationIntentGrantSchema.parse(source):undefined;
      if(source.operation_id!==inherited.owner.operation_id||source.identity_digest!==inherited.owner.identity_digest||source.task_session_id!==pinned.task_session_id||source.scope!==pinned.scope||source.project_id!==pinned.project_id||source.document.id!==pinned.document.id||intentDigest(source.resource_selection_intent??null)!==intentDigest(selection??null)||intentDigest(currentTaskComposition(source.agent_composition)?.source_selections??null)!==intentDigest(currentTaskComposition("agent_composition" in pinned?pinned.agent_composition:undefined)?.source_selections??null)||sourceIntent?.retained_resource_readiness)throw Error("creation_resource_readiness_source_mismatch");
      return source;
    };
    const inheritedSource=await readInherited();if(inheritedSource){adoptionSource=inheritedSource;adoptionKind=inherited!.owner.kind;}
    const adoptionOperation=adoptionKind==="intent"?`intent_readiness_${intentDigest(adoptionSource.operation_id).slice(0,40)}`:`readiness_bind_${intentDigest(task.task_session_id).slice(0,40)}`;
    const receipt=state.receipts.find(item=>item.operation_id===adoptionOperation);
    const adoptedDocument=receipt?await creationEntry.sessions.store.getDocument(task.task_session_id,receipt.document_revision):undefined;
    const originalBindings=adoptionKind==="admission"?pinned.document.resource_bindings:adoptedDocument?.resource_bindings;
    const adopted=Boolean(selection&&originalBindings&&creationStyleBindingsCoverIntent(originalBindings,selection)&&intentDigest(state.document.resource_bindings)===intentDigest(originalBindings)&&(adoptionKind==="admission"?state.operations.some(item=>item.id===pinned.operation_id&&item.document_revision===pinned.document.revision):receipt&&adoptedDocument&&receipt.command_identity===intentDigest({kind:"revise_document",task_session_id:task.task_session_id,operation_id:adoptionOperation,document:adoptedDocument})));
    const readinessProof=adopted&&adoptionKind!=="admission"&&receipt?{owner:{kind:adoptionKind,operation_id:adoptionSource.operation_id,identity_digest:adoptionSource.identity_digest},operation_id:adoptionOperation,document_revision:receipt.document_revision}:undefined;
    if(inherited&&(!readinessProof||intentDigest(readinessProof)!==intentDigest(inherited)||intentDigest(pinned.document.resource_bindings)!==intentDigest(originalBindings)))throw Error("creation_resource_readiness_receipt_mismatch");
    const stateDocumentDigest=intentDigest(state.document);
    const check=async()=>{
      signal.throwIfAborted();
      const latest=await taskSessions.get(task.task_session_id),current=await creationEntry.sessions.get(task.task_session_id);
      const saved=kind==="intent"?(await currentCreationIntent(creationEntry,task.task_session_id))?.grant:kind==="initialization"?await creationEntry.initializations.get(task.task_session_id):await creationEntry.admissions.get(pinned.operation_id);
      if(!saved||intentDigest(saved)!==bytes||!latest||intentDigest(latest)!==metadataDigest||pinned.task_session_id!==task.task_session_id||pinned.project_id!==task.project_id||current?.session.scope!==pinned.scope||current.session.project_id!==pinned.project_id||current.document.id!==pinned.document.id||intentDigest(current.document)!==stateDocumentDigest)throw Error("creation_resource_preparation_owner_changed");
      await validateIdentity(saved);
      if(inherited&&intentDigest(await readInherited())!==intentDigest(adoptionSource))throw Error("creation_resource_readiness_source_changed");
      if(kind==="admission"&&(!("intent_journal_revision" in pinned)||!await matchesCreationAdmissionJournal(
        creationEntry.journal,pinned,await creationEntry.journal.readHead(task.task_session_id)
      )))throw Error("creation_resource_preparation_intent_changed");
      if(kind!=="admission"&&intentDigest(latest.agent_composition??null)!==intentDigest(("agent_composition" in pinned?pinned.agent_composition:undefined)??null))throw Error("creation_resource_preparation_selection_changed");
      if(current.operations.some(operation=>operation.cancel_requested_at&&["prepared","running","unknown","dispatched"].includes(operation.status)))throw Error("creation_resource_preparation_cancelled");
      signal.throwIfAborted();
    };
    await check();
    return {adopted,...(readinessProof?{readinessProof}:{}),owner:{kind,operation_id:pinned.operation_id,identity_digest:pinned.identity_digest},...("resource_selection_intent" in pinned&&pinned.resource_selection_intent?{intent:pinned.resource_selection_intent}:{}),check};
}
