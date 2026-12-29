import { promises as filesystem } from "node:fs";
import { join } from "node:path";
import { readdir } from "node:fs/promises";
import { isCollaborationAddress, taskSessionIdSchema, type CollaborationProgress } from "@onepix/domain";
import {
  CreationJournalError, creationActivityTurn, creationJournalEventSchema, creationJournalHeadSchema, reduceCreationJournal,
  type CreationJournalEventV2, type CreationJournalHeadV2, type CreationJournalStore,
  type CreationJournalAppendResult, type CreationJournalPage, type CreationJournalPageQuery,
} from "@onepix/agent-contracts";
import { DirectoryGuard, MAX_JSON_BYTES, type DirectoryIdentityToken } from "./atomic-json.js";
import { AgentStoreError, agentRecordNamespaceReference, getExistingAgentRecordNamespaceReference, recordFileName, canonicalAgentJson, readAgentRecord, readQuarantinedJournalRecord, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";

const namespace = "creation-journals-v2";
const activityTailLimit = 32;
const headId = (task: string) => `${task}:head`;
const eventId = (task: string, sequence: number) => `${task}:event:${sequence}`;
function assertRecordFits(record: unknown) {
  // The shared writer emits canonical envelope JSON plus one newline.
  const envelope = { digest: "0".repeat(64), record, schema_version: 1 };
  if (Buffer.byteLength(canonicalAgentJson(envelope), "utf8") + 1 > MAX_JSON_BYTES) throw new CreationJournalError("journal_event_too_large");
}
function readHeadRecord(root: string, task: string, expected?: DirectoryIdentityToken) {
  return readAgentRecord(root, namespace, headId(task), (value) => creationJournalHeadSchema.parse(value), (head) => headId(head.task_session_id), expected);
}
async function readHead(root: string, task: string) {
  const head = await readHeadRecord(root, task);
  if (head === undefined) {
    // Shared reads quarantine corruption. Its durable evidence must not turn into a fresh journal.
    const directory = await agentRecordNamespaceReference(root, namespace);
    const guard = await DirectoryGuard.tryOpen(directory.path, directory.identity);
    if (!guard) throw new CreationJournalError("journal_committed_history_invalid");
    try {
      const entries = await readdir(directory.path);
      await guard.assertStable(true);
      const prefix = `${recordFileName(headId(task))}.`;
      if (entries.some((name) => name.startsWith(prefix) && name.endsWith(".bad"))) throw new CreationJournalError("journal_committed_history_invalid");
    } finally { await guard.close(); }
  }
  return head;
}
function parseEventForRead(value: unknown) {
  const result = creationJournalEventSchema.safeParse(value);
  if (result.success) return result.data;
  // A newer writer may attach additional diagnostics to a failure. Keep the original
  // after its envelope and identity have been checked, but do not replay a stripped event.
  const [issue] = result.error.issues;
  if (result.error.issues.length === 1 && issue?.code === "unrecognized_keys" &&
      issue.path.length === 1 && issue.path[0] === "payload" &&
      value && typeof value === "object" && "payload" in value &&
      value.payload && typeof value.payload === "object" && "type" in value.payload && value.payload.type === "model.failure") {
    const known = Object.fromEntries(Object.entries(value.payload).filter(([key]) => !issue.keys.includes(key)));
    const event = creationJournalEventSchema.parse({ ...value, payload: known });
    return { task_session_id: event.task_session_id, sequence: event.sequence, unsupportedDiagnostics: true } as const;
  }
  throw result.error;
}
async function readEvent(root: string, task: string, sequence: number, repairs?: (() => Promise<void>)[]): Promise<CreationJournalEventV2> {
  const identifier = eventId(task, sequence);
  const identify = (value: Pick<CreationJournalEventV2,"task_session_id"|"sequence">) => eventId(value.task_session_id, value.sequence);
  const event = await readAgentRecord(root, namespace, identifier, parseEventForRead, identify);
  if (event && "unsupportedDiagnostics" in event) throw new CreationJournalError("journal_committed_history_invalid");
  if (event) return event;
  if (repairs) {
    const candidate = await readQuarantinedJournalRecord(root, identifier, value => creationJournalEventSchema.parse(value), identify);
    if (candidate?.record.payload.type === "model.failure" &&
        (candidate.record.payload.provider_phase !== undefined || candidate.record.payload.configuration_issue !== undefined)) {
      repairs.push(candidate.restore);
      return candidate.record;
    }
  }
  throw new CreationJournalError("journal_committed_event_missing");
}
type ActionBinding = Pick<CreationJournalEventV2,"sequence"|"document_revision"|"stage"> & {
  payload:Extract<CreationJournalEventV2["payload"],{type:"action.intent"}>;
  delegation?: { statuses:Map<string,CollaborationProgress["status"]>; reservations:number };
};
/** Rebuild dispatch evidence from authoritative events, never a tool's output.
 * Neither a queued child nor a reservation by itself proves a model call. */
function validateCollaboration(event:CreationJournalEventV2, actions:ReadonlyMap<string,ActionBinding>) {
  const p=event.payload;
  if(p.type!=="collaboration.progress" && p.type!=="auxiliary.model.reserve") return;
  const delegation=actions.get(p.action_event_id)?.delegation;
  if(p.type==="auxiliary.model.reserve") {
    if(delegation) delegation.reservations++;
    return;
  }
  if(!delegation) throw new CreationJournalError("journal_transition_invalid");
  const {role,round,status}=p.progress;
  const key=`${role}:${round}`;
  const prior=delegation.statuses.get(key);
  const valid = status==="queued" ? prior===undefined
    : status==="running" ? prior==="queued" && delegation.reservations>0
    : status==="succeeded" ? prior==="running"
    : prior==="queued" || prior==="running";
  if(!valid) throw new CreationJournalError("journal_transition_invalid");
  if(status==="running") delegation.reservations--;
  delegation.statuses.set(key,status);
}
function validateConversationSupersession(event:CreationJournalEventV2,trusted:ReadonlyMap<string,CreationJournalEventV2>){
  if (event.payload.type === "conversation.start" && event.payload.binding.collaboration_followup) {
    const binding = event.payload.binding;
    const message = trusted.get(binding.message_event_id);
    if (message?.payload.type !== "user.message" || !isCollaborationAddress(message.payload.text) ||
        message.payload.images?.length || message.sequence !== binding.message_sequence || message.sequence >= event.sequence ||
        message.document_revision !== event.document_revision || message.stage !== event.stage || binding.outer_action)
      throw new CreationJournalError("journal_transition_invalid");
  }
  const p=event.payload;if(p.type!=="conversation.finish"||!p.superseded_by)return;
  const grant=trusted.get(p.superseded_by.event_id);
  if(!grant||grant.sequence!==p.superseded_by.sequence||grant.sequence>=event.sequence||grant.document_revision!==event.document_revision||grant.stage!==event.stage)throw new CreationJournalError("journal_transition_invalid");
}
function validatePlanningObservation(event:CreationJournalEventV2,latestUser:CreationJournalEventV2|undefined){
  const p=event.payload;if(p.type!=="planning.observation")return;
  // The service proves the immutable attempt and current work. The journal also
  // authenticates its original user locator on every append and guarded replay.
  if(!latestUser||latestUser.payload.type!=="user.message"||latestUser.event_id!==p.user_message_event_id||latestUser.sequence>=event.sequence||latestUser.document_revision>event.document_revision)throw new CreationJournalError("journal_transition_invalid");
}
function validatePlanningRetry(event:CreationJournalEventV2,latestUser:CreationJournalEventV2|undefined,latestFailure:CreationJournalEventV2|undefined){
  const payload=event.payload;
  if(payload.type!=="planning.retry")return;
  if(latestFailure?.payload.type!=="planning.observation"||latestFailure.event_id!==payload.failure_event_id||
      latestFailure.sequence>=event.sequence||latestFailure.document_revision!==event.document_revision||latestFailure.stage!==event.stage||
      latestFailure.payload.user_message_event_id!==latestUser?.event_id||latestFailure.payload.code!=="invalid_model_output"||
      latestFailure.payload.retryable!==true||latestFailure.payload.diagnostic.stage!=="plan_validation")throw new CreationJournalError("journal_transition_invalid");
}
function validateRecoveryChatReply(event: CreationJournalEventV2, questions: ReadonlyMap<string, CreationJournalEventV2>) {
  const payload = event.payload;
  if (payload.type !== "recovery.chat.reply") return;
  const question = questions.get(payload.message_event_id);
  if (question?.payload.type !== "recovery.chat.message" || question.task_session_id !== event.task_session_id ||
      question.sequence >= event.sequence || question.document_revision !== event.document_revision || question.stage !== event.stage) {
    throw new CreationJournalError("journal_transition_invalid");
  }
}
function validateActionReconciliation(event:CreationJournalEventV2,actions:ReadonlyMap<string,ActionBinding>,terminal:ReadonlySet<string>) {
  const payload=event.payload;if(payload.type!=="action.reconciliation")return;
  const action=actions.get(payload.action_event_id),original=action?.payload;
  if(!action||!original||terminal.has(payload.action_event_id)||original.conversation_id!==undefined||
      original.continuation_id!==payload.continuation_id||original.operation_id!==payload.operation_id||original.decision_event_id!==payload.decision_event_id||
      action.sequence>=event.sequence||action.document_revision!==event.document_revision||action.stage!==event.stage)throw new CreationJournalError("journal_transition_invalid");
}
type ReplayState = {
  ids: Set<string>; runs: Set<string>; operations: Set<string>;
  actions: Map<string,ActionBinding>; terminalActions: Set<string>; delegations: Set<string>;
  trusted: Map<string,CreationJournalEventV2>; chatQuestions: Map<string,CreationJournalEventV2>;
  latestUser: CreationJournalEventV2|undefined; latestFailure: CreationJournalEventV2|undefined;
};
type RecordStamp = { path: string; identity: string; size: number };
type Checkpoint = ReplayState & {
  directory: DirectoryIdentityToken;
  head: CreationJournalHeadV2; events: readonly CreationJournalEventV2[];
  files: readonly RecordStamp[]; bytes: number;
};
// Process-local, bounded by both bytes and journal count. No authority survives a restart.
// Holding a lease is still mandatory for writes, cold replay, recovery and quarantine.
const checkpoints = new Map<string,Checkpoint>();
const maxCheckpointBytes = 16 * 1024 * 1024;
function retain(key:string, next: Checkpoint) {
  checkpoints.delete(key);
  checkpoints.set(key,next);
  let bytes=0;
  for(const value of checkpoints.values()) bytes+=value.bytes;
  for(const [oldest,entry] of checkpoints) {
    if(checkpoints.size<=12 && bytes<=2*maxCheckpointBytes) break;
    checkpoints.delete(oldest);
    bytes-=entry.bytes;
  }
}

// A head revision or a directory timestamp alone cannot prove that the immutable
// prefix still exists. Check every path without following links, including changes
// made in-place with a preserved mtime. Any doubt falls back to the guarded reader.
async function stamp(path:string): Promise<RecordStamp|undefined> {
  try {
    const s=await filesystem.lstat(path,{bigint:true});
    if(!s.isFile() || s.nlink!==1n || !s.ino || !s.ctimeNs || s.size>BigInt(MAX_JSON_BYTES)) return;
    // Coarse filesystem timestamps cannot reliably distinguish an immediate in-place write.
    if(s.ctimeNs%1_000_000n===0n && s.mtimeNs%1_000_000n===0n) return;
    return {path,size:Number(s.size),identity:[s.dev,s.ino,s.mode,s.size,s.birthtimeNs,s.ctimeNs,s.mtimeNs].join("/")};
  } catch { return; }
}
async function matchesPrefix(root:string, saved:Checkpoint) {
  const guard=await DirectoryGuard.tryOpen(join(root,namespace),saved.directory).catch(()=>undefined);
  if(!guard) return false;
  try {
    // Bound outstanding requests even on slow volumes. Never block the
    // desktop event loop with synchronous metadata reads.
    for(let i=0;i<saved.files.length;i+=16) {
      const batch=saved.files.slice(i,i+16);
      const stats=await Promise.all(batch.map(file=>stamp(file.path)));
      if(stats.some((s,index)=>s?.identity!==batch[index]!.identity)) return false;
    }
    await guard.assertStable(true);
    return true;
  } finally { await guard.close(); }
}
function forkActions(prior?:ReadonlyMap<string,ActionBinding>) {
  const next=new Map(prior);
  for(const [id,action] of next) {
    const d=action.delegation;
    if(d) next.set(id,{...action,delegation:{statuses:new Map(d.statuses), reservations:d.reservations}});
  }
  return next;
}
type ProjectionLimit = Parameters<NonNullable<CreationJournalStore["snapshot"]>>[1];
function checkLimit(head: CreationJournalHeadV2 | undefined, limit: ProjectionLimit) {
  if (limit && (head?.event_count ?? 0) > limit.maxEvents) throw Error(limit.error);
}
type Observer = (event:CreationJournalEventV2)=>void;
async function inspectHistory(root:string, task:string, head:CreationJournalHeadV2, visit?:Observer,
    replay?:{id:string; accept:(event:CreationJournalEventV2, head:CreationJournalHeadV2)=>void}) {
  const key=root+"\0"+task;
  const prior=checkpoints.get(key);
  const directory=await getExistingAgentRecordNamespaceReference(root,namespace);
  // An idempotent duplicate needs its original intermediate head, not today's
  // aggregate. Reconstruct on that rare path rather than keeping N full heads.
  const prefix=prior && prior.head.event_count<=head.event_count &&
    !(replay && prior.ids.has(replay.id)) && await matchesPrefix(root,prior) ? prior : undefined;
  if(prior && !prefix) checkpoints.delete(key);
  let reconstructed=prefix?.head;
  const repairs: (() => Promise<void>)[] = [];
  const ids=new Set(prefix?.ids), runs=new Set(prefix?.runs), operations=new Set(prefix?.operations);
  const actions=forkActions(prefix?.actions), terminalActions=new Set(prefix?.terminalActions);
  const delegations=new Set(prefix?.delegations), trusted=new Map(prefix?.trusted), chatQuestions=new Map(prefix?.chatQuestions);
  let latestUser=prefix?.latestUser, latestFailure=prefix?.latestFailure;
  const files=prefix ? [...prefix.files] : [];
  const events=prefix ? [...prefix.events] : [];
  if(visit) for(const event of events) visit(event);
  let bytes=prefix?.bytes??0;
  let caching=true;
  let partial:Checkpoint|undefined;
  for (let first = events.length; first < head.event_count; first += 8) {
    const batch = await Promise.allSettled(Array.from({length:Math.min(8,head.event_count-first)},async(_,offset)=>{
      const i=first+offset;
      const before=caching ? await stamp(join(root,namespace,recordFileName(eventId(task,i)))) : undefined;
      const event=await readEvent(root,task,i,repairs);
      const file=before && (await stamp(before.path))?.identity===before.identity ? before : undefined;
      return {event,file};
    }));
    for (const result of batch) {
    if(result.status==="rejected")throw result.reason;
    const {event,file}=result.value;
    if(caching && events.length<10000 && file && bytes+file.size<=maxCheckpointBytes) {
      bytes+=file.size;
      freezeProjection(event);
      events.push(event);
      files.push(file);
    } else if(caching) {
      // A large suffix should not evict the verified prefix. Detach the
      // mutable replay indexes *before* reducing the first uncached record.
      caching=false;
      if(reconstructed && directory) {
        partial=prefix && prefix.events.length===events.length ? prefix : {
          directory:directory.identity,head:reconstructed,events:Object.freeze(events),files,bytes,
          ids:new Set(ids),runs:new Set(runs),operations:new Set(operations),actions:forkActions(actions),
          terminalActions:new Set(terminalActions),delegations:new Set(delegations),trusted:new Map(trusted),
          latestUser,latestFailure,chatQuestions:new Map(chatQuestions),
        };
      }
    }
    if (ids.has(event.event_id)) throw new CreationJournalError("journal_committed_history_invalid");
    ids.add(event.event_id);
    if(event.payload.type==="user.message"||event.payload.type==="control.notice")trusted.set(event.event_id,event);
    if(event.payload.type==="user.message")latestUser=event;
    validatePlanningObservation(event,latestUser);
    validatePlanningRetry(event,latestUser,latestFailure);
    if(event.payload.type==="planning.observation"||event.payload.type==="planning.preflight")latestFailure=event;
    validateConversationSupersession(event,trusted);
    validateRecoveryChatReply(event,chatQuestions);
    if (event.payload.type === "recovery.chat.message") chatQuestions.set(event.event_id,event);
    if (event.payload.type === "recovery.chat.reply") chatQuestions.delete(event.payload.message_event_id);
    if (event.payload.type === "continuation.start") {
      if (runs.has(event.payload.continuation_id)) throw new CreationJournalError("journal_committed_history_invalid");
      runs.add(event.payload.continuation_id);
    }
    if (event.payload.type === "model.decision" && event.payload.decision.type === "command" &&
        event.payload.decision.tool.id === "creation.review.delegate") delegations.add(event.event_id);
    if (event.payload.type === "action.intent") {
      if (operations.has(event.payload.operation_id)) throw new CreationJournalError("journal_committed_history_invalid");
      operations.add(event.payload.operation_id);
      actions.set(event.event_id,{sequence:event.sequence,document_revision:event.document_revision,stage:event.stage,payload:event.payload,
        ...(delegations.delete(event.payload.decision_event_id) && {delegation:{statuses:new Map(),reservations:0}})});
    }
    validateCollaboration(event,actions);
    validateActionReconciliation(event,actions,terminalActions);
    if(event.payload.type==="action.reconciliation"||event.payload.type==="action.observation"&&["succeeded","failed"].includes(event.payload.status))terminalActions.add(event.payload.action_event_id);
    reconstructed = reduceCreationJournal(reconstructed, event);
    visit?.(event);
    if (replay?.id === event.event_id) replay.accept(event, reconstructed);
    }
  }
  if (canonicalAgentJson(reconstructed) !== canonicalAgentJson(head)) throw new CreationJournalError("journal_committed_history_invalid");
  for (const restore of repairs) await restore();
  const result = {ids,runs,operations,actions,terminalActions,delegations,trusted,latestUser,latestFailure,chatQuestions};
  if(caching && !repairs.length && reconstructed && directory) {
    retain(key,{...result,directory:directory.identity,head:reconstructed,events:Object.freeze(events),files,bytes});
  } else if(partial && !repairs.length) retain(key,partial);
  else checkpoints.delete(key);
  return result;
}
function freezeProjection(value: unknown): void {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return;
  for (const child of Object.values(value)) freezeProjection(child);
  Object.freeze(value);
}
export class FileCreationJournalStore implements CreationJournalStore {
  readonly root: string;
  readonly #observers = new Set<(event: CreationJournalEventV2) => void>();
  constructor(root: string) { this.root = root; }
  /** In-process notifications only. Reopening a session still reads the durable journal. */
  subscribeCommitted(observer: (event: CreationJournalEventV2) => void): () => void {
    this.#observers.add(observer);
    return () => { this.#observers.delete(observer); };
  }
  /** Display-only projection. The atomic head names a committed, immutable event prefix. */
  async readActivityTurn(rawTask: string, signal?: AbortSignal) {
    const task = taskSessionIdSchema.parse(rawTask);
    try {
      signal?.throwIfAborted();
      const head = await readHeadRecord(this.root, task);
      if (!head?.continuation) return undefined;
      const active = creationActivityTurn(head);
      if (active) return {turn: active};
      const first = Math.max(0, head.event_count - activityTailLimit);
      for (let sequence = head.event_count - 1; sequence >= first; sequence--) {
        signal?.throwIfAborted();
        const event = await readEvent(this.root, task, sequence);
        const turn = creationActivityTurn(head, event);
        if (turn) return {turn, timestamp: event.timestamp};
      }
    } catch (error) {
      signal?.throwIfAborted();
      // An unavailable optional badge must not prevent listing the task.
      if (!(error instanceof CreationJournalError || error instanceof AgentStoreError)) throw error;
    }
    return undefined;
  }
  /** An unchanged, verified prefix does not queue behind writes to unrelated
   * tasks. Any change uses the serialized replay path. */
  async #read(task:string,visit?:Observer,limit?:ProjectionLimit) {
    const key=this.root+"\0"+task;
    const saved=checkpoints.get(key);
    if(saved) {
      const pinnedHead=()=>readHeadRecord(this.root,task,saved.directory).catch(error=>{
        if(checkpoints.get(key)===saved) checkpoints.delete(key);
        throw error;
      });
      const head=await pinnedHead();
      checkLimit(head,limit);
      if(head && head.revision===saved.head.revision &&
          canonicalAgentJson(head)===canonicalAgentJson(saved.head) && await matchesPrefix(this.root,saved)) {
        const after=await pinnedHead();
        if(after && canonicalAgentJson(after)===canonicalAgentJson(head)) {
          if(visit) for(const event of saved.events) visit(event);
          return head;
        }
      }
    }
    return withAgentRecordLease(this.root,namespace,task,async()=>{
      const head=await readHead(this.root,task);
      checkLimit(head,limit);
      if(head) await inspectHistory(this.root,task,head,visit);
      else checkpoints.delete(key);
      return head;
    });
  }
  async snapshot(rawTask: string, limit?: ProjectionLimit): Promise<{readonly head: CreationJournalHeadV2 | undefined; readonly events: readonly CreationJournalEventV2[]}> {
    const task = taskSessionIdSchema.parse(rawTask);
    const events: CreationJournalEventV2[] = [];
    const head=await this.#read(task,event=>{freezeProjection(event);events.push(event);},limit);
    return {head, events:Object.freeze(events)};
  }
  async readHead(rawTask: string): Promise<CreationJournalHeadV2 | undefined> {
    return this.#read(taskSessionIdSchema.parse(rawTask));
  }
  /** Change detector for a caller that has already replayed this exact journal.
   * A count alone does not authenticate any historical event. */
  async readCommittedEventCount(rawTask: string): Promise<number> {
    const task = taskSessionIdSchema.parse(rawTask);
    return (await readHead(this.root, task))?.event_count ?? 0;
  }
  async append(rawEvent: CreationJournalEventV2, expectedRevision: number | null): Promise<CreationJournalAppendResult> {
    // Must detach synchronously before the first await, including while waiting on CAS lease.
    const parsed = creationJournalEventSchema.safeParse(rawEvent);
    if (!parsed.success) throw new CreationJournalError(parsed.error.issues.some((issue) => issue.message === "journal_event_too_large") ? "journal_event_too_large" : "journal_invalid");
    const event = parsed.data;
    assertRecordFits(event);
    if (expectedRevision !== null && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1)) throw new CreationJournalError("journal_conflict");
    const result = await withAgentRecordLease(this.root, namespace, event.task_session_id, async () => {
      const head = await readHead(this.root, event.task_session_id);
      let replay: CreationJournalAppendResult | undefined;
      const history = head ? await inspectHistory(this.root, event.task_session_id, head, undefined, {id:event.event_id,accept:(prior, originalHead) => {
        if (canonicalAgentJson(prior) !== canonicalAgentJson(event)) throw new CreationJournalError("journal_id_conflict");
        replay = { appended: false, event: structuredClone(prior), head: structuredClone(originalHead) };
      }}) : undefined;
      if (replay) return replay;
      if ((head?.revision ?? null) !== expectedRevision || event.sequence !== (head?.event_count ?? 0)) throw new CreationJournalError("journal_conflict");
      if (event.payload.type === "continuation.start" && history?.runs.has(event.payload.continuation_id)) throw new CreationJournalError("journal_id_conflict");
      if (event.payload.type === "action.intent" && history?.operations.has(event.payload.operation_id)) throw new CreationJournalError("journal_id_conflict");
      validateActionReconciliation(event,history?.actions??new Map(),history?.terminalActions??new Set());
      if(history) validateCollaboration(event,forkActions(history.actions));
      validateConversationSupersession(event,history?.trusted??new Map());
      validatePlanningObservation(event,history?.latestUser);
      validatePlanningRetry(event,history?.latestUser,history?.latestFailure);
      validateRecoveryChatReply(event,history?.chatQuestions??new Map());
      const next = reduceCreationJournal(head, event);
      assertRecordFits(next);
      // Only the uncommitted slot can be replaced. A crash here leaves invisible recoverable intent.
      await writeAgentRecord(this.root, namespace, eventId(event.task_session_id, event.sequence), event);
      await writeAgentRecord(this.root, namespace, headId(event.task_session_id), next);
      return { appended: true, event, head: next };
    });
    // Release the file lease before delivery. Replays and rejected appends
    // cannot produce a second notification or mutate the original receipt.
    if (result.appended) for (const observe of this.#observers) {
      try { observe(structuredClone(result.event)); } catch { /* Rendering cannot fail a commit. */ }
    }
    return result;
  }
  async visit(rawTask: string, visitor: (event: Readonly<CreationJournalEventV2>) => void): Promise<void> {
    const task = taskSessionIdSchema.parse(rawTask);
    await this.#read(task,event=>{freezeProjection(event);visitor(event);});
  }
  async page(rawTask: string, query: CreationJournalPageQuery = {}): Promise<CreationJournalPage> {
    const task = taskSessionIdSchema.parse(rawTask);
    const limit = query.limit ?? 50;
    const after = query.after_sequence ?? -1;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(after) || after < -1) throw new CreationJournalError("journal_invalid");
    const items: CreationJournalEventV2[] = [];
    const head=await this.#read(task,event=>{
      if(event.sequence>after && items.length<limit) items.push(structuredClone(event));
    });
    const last=items.at(-1)?.sequence;
    return {items,...(head && last!==undefined && last+1<head.event_count ? {next_cursor:last} : {})};
  }
}
