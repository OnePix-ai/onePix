import {createHash} from "node:crypto";
import {canonicalCreationValue} from "@onepix/application";
import {FileCreationIntentStore,type FileCreationInitializationStore,type FileCreationAdmissionStore} from "@onepix/persistence";
import type {CreationIntentGrantV2,CreationJournalEventV2} from "@onepix/agent-contracts";
export interface CreationIntentEvidence {
 readonly root:string;
 readonly journal:{visit(id:string,visitor:(event:Readonly<CreationJournalEventV2>)=>void):Promise<void>};
 readonly initializations:Pick<FileCreationInitializationStore,"get">;
 readonly admissions:Pick<FileCreationAdmissionStore,"get">;
}
export const intentDigest = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
export const intentNotice = (grant: CreationIntentGrantV2) => `Creation intent grant: ${grant.operation_id} ${grant.identity_digest}`;
/** Select the original grant before an existing continuation, never today's authorization for recovery. */
export async function resolveActivatedCreationIntent(entry: CreationIntentEvidence, id: string, continuationId?: string) {
  const events: CreationJournalEventV2[] = [];
  await entry.journal.visit(id, event => {
    events.push(event);
  });
  return resolveActivatedCreationIntentFromEvents(entry,id,events,continuationId);
}
/** Reuse a complete projection already validated by the journal store in this
 * admission. The caller still compares its original head/state before return. */
export async function resolveActivatedCreationIntentFromEvents(entry:CreationIntentEvidence,id:string,events:readonly CreationJournalEventV2[],continuationId?:string){
  const start = continuationId ? events.find(event => event.payload.type === "continuation.start" && event.payload.continuation_id === continuationId) : undefined;
  const boundary = start?.sequence ?? Infinity;
  const activation = events.findLast(event => event.sequence < boundary && event.payload.type === "control.notice" && event.payload.text.startsWith("Creation intent grant: "));
  if (!activation || activation.payload.type !== "control.notice") return undefined;
  const match = /^Creation intent grant: ([a-zA-Z0-9_-]+) ([a-f0-9]{64})$/u.exec(activation.payload.text);
  if (!match) throw Error("creation_intent_evidence_invalid");
  const grant = await new FileCreationIntentStore(entry.root).get(match[1]!);
  if (!grant || grant.task_session_id !== id || grant.identity_digest !== match[2]) throw Error("creation_intent_evidence_missing");
  const {
    schema_version: _schema,
    identity_digest,
    created_at: _at,
    ...input
  } = grant;
  if (intentDigest(input) !== identity_digest) throw Error("creation_intent_identity_conflict");
  const user = events.find(event => event.event_id === grant.user_event_id);
  if (!user || user.payload.type !== "user.message" || user.payload.text !== grant.initial_message || user.sequence >= activation.sequence) throw Error("creation_intent_user_boundary_invalid");
  const original = grant.original_owner.source === "initialization" ? await entry.initializations.get(id) : await entry.admissions.get(grant.original_owner.operation_id);
  if (!original || original.identity_digest !== grant.original_owner.identity_digest || original.task_session_id !== id || original.scope !== grant.scope || original.project_id !== grant.project_id || original.document.id !== grant.document.id) throw Error("creation_intent_owner_changed");
  return {
    grant,
    activation,
    user
  };
}
