import { creationInitializationSchema, type CreationAdmissionV2 } from "@onepix/agent-contracts";
import {taskOwnershipScope} from "@onepix/domain";
import { FileCreationInitializationStore, FileCreationJournalStore } from "@onepix/persistence";
import { compositionDigest } from "../media/creation-composition-authority.js";
import type { DesktopPipelineRunCompositionPortOptions } from "./full-pipeline-port.js";

/** Local clock changes do not grant another provider call or revive a cancelled batch. */
export async function verifyAutomaticBatchOwner(options: Pick<DesktopPipelineRunCompositionPortOptions, "root" | "manualMetadata">, child: CreationAdmissionV2, signal: AbortSignal, historical = false): Promise<void> {
  function fail(): never { throw Error("final_timing_batch_owner_denied"); }
  const proof = child.batch_budget_owner;
  if (!proof || child.batch_parent || child.source.kind !== "direct") fail();
  const raw = await new FileCreationInitializationStore(options.root).get(proof.task_session_id);
  const metadata = await options.manualMetadata?.get(proof.task_session_id);
  if (!raw || !metadata) fail();
  const { schema_version: _schema, identity_digest, created_at: _created, ...input } = creationInitializationSchema.parse(raw);
  if (identity_digest !== proof.identity_digest || identity_digest !== compositionDigest(input) ||
    input.kind !== "manual" || input.manual_draft?.kind !== "batch" || input.scope !== child.scope || input.project_id !== child.project_id ||
    metadata.task_session_id !== proof.task_session_id || metadata.project_id !== child.project_id || taskOwnershipScope(metadata).kind !== child.scope ||
    metadata.output_policy !== input.output_policy || !metadata.run_task_ids.includes(proof.batch_id)) fail();
  if (!historical) {
    // Current manual settings gate new work. Completed children keep the
    // original batch identity from initialization even after a conversation edit.
    if (metadata.kind !== "manual" || metadata.manual_draft?.kind !== "batch") fail();
    const journal = new FileCreationJournalStore(options.root), head = await journal.readHead(proof.task_session_id);
    await journal.visit(proof.task_session_id, event => {
      if (event.payload.type === "control.notice" && event.payload.text === "The user cancelled future progression.") fail();
    });
    if (compositionDigest(head ?? null) !== compositionDigest(await journal.readHead(proof.task_session_id) ?? null)) fail();
  }
  signal.throwIfAborted();
}
