import type { CreationAdmissionV2, CreationJournalStore } from "@onepix/agent-contracts";
/** Cancellation is relative to an immutable explicit grant, never cleared by a later ordinary send. */
export async function assertCreationAdmissionNotCancelled(admission: Pick<CreationAdmissionV2, "source" | "task_session_id" | "intent_journal_revision" | "batch_parent">, journal: Pick<CreationJournalStore, "visit"> | undefined) {
  const source = admission.source;
  if (source.kind === "stage" && !journal?.visit) throw Error("creation_original_journal_missing");
  // A journal revision N contains events 0 through N-1. Only an explicit
  // root direct submission or plan approval grants new progression; a derived
  // batch child cannot use its parent's approval as a new user grant.
  let boundary = (source.kind === "direct" || source.kind === "approved_plan") && !admission.batch_parent ? (admission.intent_journal_revision ?? 0) - 1 : -1,
    latestCancellation = -1;
  await journal?.visit?.(admission.task_session_id, event => {
    if (event.payload.type !== "control.notice") return;
    if (event.payload.text === "The user cancelled future progression.") latestCancellation = event.sequence;
    if (source.kind === "stage" && source.authorization.kind === "intent" && event.payload.text === `Creation intent grant: ${source.authorization.operation_id} ${source.authorization.identity_digest}`) boundary = event.sequence;
  });
  if (source.kind === "stage" && source.authorization.kind === "intent" && boundary < 0) throw Error("creation_intent_activation_missing");
  if (latestCancellation > boundary) throw Error("creation_original_cancelled");
}
