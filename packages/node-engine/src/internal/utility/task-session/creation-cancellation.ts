import type { CreationAdmissionV1, CreationJournalStore } from "@onepix/agent-contracts";
/** Cancellation is relative to an immutable explicit grant, never cleared by a later ordinary send. */
export async function assertCreationAdmissionNotCancelled(admission: CreationAdmissionV1, journal: Pick<CreationJournalStore, "visit"> | undefined) {
  const source = admission.source;
  if (source.kind === "stage" && !journal?.visit) throw Error("creation_original_journal_missing");
  let boundary = -1,
    latestCancellation = -1;
  await journal?.visit?.(admission.task_session_id, event => {
    if (event.payload.type !== "control.notice") return;
    if (event.payload.text === "The user cancelled future progression.") latestCancellation = event.sequence;
    if (source.kind === "stage" && source.authorization.kind === "intent" && event.payload.text === `Creation intent grant: ${source.authorization.operation_id} ${source.authorization.identity_digest}`) boundary = event.sequence;
  });
  if (source.kind === "stage" && source.authorization.kind === "intent" && boundary < 0) throw Error("creation_intent_activation_missing");
  if (latestCancellation > boundary) throw Error("creation_original_cancelled");
}
