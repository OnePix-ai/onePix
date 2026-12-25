import { canonicalCreationValue, snapshotResourceOwnerInput, type CreationSessionService } from "@onepix/application";
import { sha256Schema } from "@onepix/domain";
import { CreationJournalError, creationAuxiliaryModelReservationSchema, creationJournalEventSchema, type CreationAuxiliaryModelReservation, type CreationJournalEventV2, type CreationJournalStore } from "@onepix/agent-contracts";

export interface CreationAuxiliaryModelCallsOptions {
  readonly journal:CreationJournalStore;
  readonly sessions:Pick<CreationSessionService,"get">;
  readonly clock:{now():Date};
  readonly digests:{digest(value:unknown):Promise<string>};
  /** Mandatory original host authorization; a reservation never grants provider dispatch. */
  readonly reserveSharedCall?:(request:CreationAuxiliaryModelReservation,key:string,signal:AbortSignal)=>Promise<void>;
  readonly authorize:(request:CreationAuxiliaryModelReservation,signal:AbortSignal,purpose:"reserve"|"lookup")=>Promise<void>;
}
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
function originalRequest(event:CreationJournalEventV2) {
  const p=event.payload;
  if(p.type!=="auxiliary.model.reserve") throw Error("creation_auxiliary_call_conflict");
  return creationAuxiliaryModelReservationSchema.parse({schema_version:1,task_session_id:event.task_session_id,document_revision:event.document_revision,stage:event.stage,continuation_id:p.continuation_id,...(p.conversation_id?{conversation_id:p.conversation_id}:{}),action_event_id:p.action_event_id,operation_id:p.operation_id,call:p.call});
}
/** Debits one shared continuation model call; owns neither model execution nor refunds. */
export class CreationAuxiliaryModelCalls {
  readonly #d:CreationAuxiliaryModelCallsOptions;
  constructor(options:CreationAuxiliaryModelCallsOptions) {
    if(typeof options.authorize!=="function") throw Error("creation_auxiliary_original_authority_required");
    this.#d={...options};
  }
  async #key(request:CreationAuxiliaryModelReservation,signal:AbortSignal) {
    signal.throwIfAborted();
    const digest=sha256Schema.parse(await this.#d.digests.digest(["creation-auxiliary-model-v1",request.task_session_id,request.continuation_id,request.action_event_id,request.operation_id,request.call.evaluation_operation_id,request.call.call_id]));
    signal.throwIfAborted();return `aux_model_${digest}`;
  }
  async #authorize(request:CreationAuxiliaryModelReservation,signal:AbortSignal,purpose:"reserve"|"lookup") {
    signal.throwIfAborted();await this.#d.authorize(request,signal,purpose);signal.throwIfAborted();
  }
  async #find(request:CreationAuxiliaryModelReservation,key:string,signal:AbortSignal) {
    let found:CreationJournalEventV2|undefined;
    const accept=(event:Readonly<CreationJournalEventV2>)=>{
      signal.throwIfAborted();
      if(event.event_id!==key)return;
      if(found || !same(originalRequest(event),request)) throw Error("creation_auxiliary_call_conflict");
      found=creationJournalEventSchema.parse(event);
    };
    signal.throwIfAborted();
    if(this.#d.journal.visit) await this.#d.journal.visit(request.task_session_id,accept);
    else {
      let cursor:number|undefined;
      do {
        signal.throwIfAborted();
        const page=await this.#d.journal.page(request.task_session_id,{limit:100,...(cursor===undefined?{}:{after_sequence:cursor})});
        signal.throwIfAborted();page.items.forEach(accept);
        if(page.next_cursor!==undefined && (!Number.isSafeInteger(page.next_cursor) || page.next_cursor<0 || cursor!==undefined && page.next_cursor<=cursor)) throw Error("creation_auxiliary_journal_cursor_invalid");
        cursor=page.next_cursor;
      }while(cursor!==undefined);
    }
    signal.throwIfAborted();return found;
  }
  async lookup(raw:CreationAuxiliaryModelReservation,signal:AbortSignal) {
    const request=snapshotResourceOwnerInput(raw,creationAuxiliaryModelReservationSchema);
    await this.#authorize(request,signal,"lookup");
    return this.#find(request,await this.#key(request,signal),signal);
  }
  async reserve(raw:CreationAuxiliaryModelReservation,signal:AbortSignal) {
    const request=snapshotResourceOwnerInput(raw,creationAuxiliaryModelReservationSchema);
    const key=await this.#key(request,signal);
    for(let retries=0;retries<8;retries++) {
      await this.#authorize(request,signal,"reserve");
      const existing=await this.#find(request,key,signal);
      if(existing)return existing;
      const state=await this.#d.sessions.get(request.task_session_id);
      signal.throwIfAborted();
      if(!state || state.session.task_session_id!==request.task_session_id || state.document.revision!==request.document_revision || state.session.current_stage!==request.stage || (!request.conversation_id && state.session.phase!=="working")) throw Error("creation_auxiliary_original_state_changed");
      const head=await this.#d.journal.readHead(request.task_session_id);
      signal.throwIfAborted();
      const c=head?.continuation,lane=request.conversation_id?c?.conversation:c,a=lane?.active_action;
      if(request.conversation_id && !["awaiting_review","completed"].includes(state.session.phase) &&
          !(state.session.phase==="working" && c?.conversation?.binding.phase==="working" && c.conversation.binding.collaboration_followup))
        throw Error("creation_auxiliary_original_state_changed");
      if(!head || c?.continuation_id!==request.continuation_id || (request.conversation_id?c.status==="cancelled"||c.conversation?.conversation_id!==request.conversation_id:c.status!=="active"||!!c.conversation) || lane?.active_decision?.type!=="command" || !a || a.event_id!==request.action_event_id || a.operation_id!==request.operation_id || a.document_revision!==request.document_revision || a.stage!==request.stage) throw Error("creation_auxiliary_original_action_changed");
      if(c.model_call_limit!==null&&c.model_calls>=c.model_call_limit) throw Error("creation_auxiliary_model_budget_exhausted");
      await this.#authorize(request,signal,"reserve");
      await this.#d.reserveSharedCall?.(request,key,signal);
      const {schema_version:_version,task_session_id,document_revision,stage,...payload}=request;
      const event=creationJournalEventSchema.parse({schema_version:2,task_session_id,event_id:key,sequence:head.event_count,timestamp:this.#d.clock.now().toISOString(),document_revision,stage,payload:{type:"auxiliary.model.reserve",...payload}});
      signal.throwIfAborted();
      try {
        const result=await this.#d.journal.append(event,head.revision);
        signal.throwIfAborted();
        return result.event;
      }catch(error) {
        signal.throwIfAborted();
        if(!(error instanceof CreationJournalError) || !["journal_conflict","journal_id_conflict"].includes(error.code)) throw error;
      }
    }
    throw Error("creation_auxiliary_reservation_conflict");
  }
}
