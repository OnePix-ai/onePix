import {CreationSessionError,type CreationStateV2} from "./contracts.js";
/** Shared guarded transition for a distinct authorized execution. Callers commit
 * it with their own current CAS; no original owner, document or ledger changes. */
export function beginCreationExecution(state:CreationStateV2,input:{document_revision:number;pipeline_operation_id:string}):void{
 if(!["working","completed"].includes(state.session.phase)||state.session.pending_review)throw new CreationSessionError("INVALID_STATE");
 if(state.document.revision!==input.document_revision)throw new CreationSessionError("REVISION_CONFLICT");
 if(state.operations.some(row=>row.id===input.pipeline_operation_id)||state.receipts.some(row=>row.operation_id===input.pipeline_operation_id))throw new CreationSessionError("OPERATION_ID_REUSED");
 if(state.operations.some(row=>["prepared","dispatched","running","unknown"].includes(row.status)))throw new CreationSessionError("ACTIVE_OPERATION");
 const previous=state.production_phase?.proof.pipeline_operation_id??state.pipeline_stage_review?.operation_id;
 if(previous){const operation=state.operations.find(row=>row.id===previous);if(!operation||!["succeeded","failed","cancelled"].includes(operation.status))throw new CreationSessionError("ACTIVE_OPERATION");}
 delete state.production_phase;delete state.pipeline_stage_review;delete state.current_quality;delete state.pending_continuity_analysis;state.session.phase="working";
}
