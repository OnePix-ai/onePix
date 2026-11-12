import { AsyncLocalStorage } from "node:async_hooks";
import type { CreationAdmissionV2 } from "@onepix/agent-contracts";
import { seriesProductionInputSchema } from "@onepix/application";
import type { SeriesRunJournalV1, SeriesRunNodeV1, TaskRunV1 } from "@onepix/domain";
import type { FileSeriesRunStore } from "@onepix/persistence";
import { productionDigest } from "../short-drama/files.js";
import { assertCreationAdmissionNotCancelled } from "../task-session/creation-cancellation.js";
import type { NativeSeriesHost } from "./host.js";

function reservedEpisode(root: CreationAdmissionV2, journal: SeriesRunJournalV1 | undefined) {
  if (!journal || journal.cancelled || journal.root.task_id !== root.task_id ||
      journal.root.operation_id !== root.operation_id || journal.root.identity_digest !== root.identity_digest ||
      journal.project_id !== root.project_id) return undefined;
  const node = journal.nodes.find(row => row.id === journal.active_media_node);
  if (node?.pipeline_id !== "short-drama" || node.cancel_requested || !node.episode_id ||
      journal.cancelled_episode_ids.includes(node.episode_id)) return undefined;
  return node;
}

/** The original root's explicit recovery control owns both paths. */
export class NativeSeriesEpisodeResume {
  private readonly scope = new AsyncLocalStorage<string>();

  constructor(private readonly host: NativeSeriesHost, private readonly journals: Pick<FileSeriesRunStore, "load">) {}

  active(root: CreationAdmissionV2) {
    return this.scope.getStore() === root.identity_digest;
  }

  private load(root: CreationAdmissionV2) {
    return this.journals.load(`series_run_${root.identity_digest.slice(0, 40)}`);
  }

  private async assertCurrent(root: CreationAdmissionV2, signal: AbortSignal) {
    await this.host.authorize(root, signal, "read");
    const entry = this.host.options.entry(), state = await entry.sessions.get(root.task_session_id);
    const operation = state?.operations.findLast(row => row.capability === "series-production");
    if (!state || state.session.phase !== "working" || state.session.pending_review ||
        productionDigest(state.document) !== productionDigest(root.document) ||
        operation?.id !== root.operation_id || !["dispatched", "running"].includes(operation.status) ||
        operation.cancel_requested_at) throw Error("series_episode_resume_root_changed");
    await assertCreationAdmissionNotCancelled(root, entry.journal);
    signal.throwIfAborted();
  }

  async run(root: CreationAdmissionV2, signal: AbortSignal, resume: () => Promise<void>) {
    const { checkpointRecovery, publicationRecovery, entry: getEntry, intents } = this.host.options;
    if ("kind" in root.request || root.request.pipeline_id !== "series-production" ||
        !seriesProductionInputSchema.parse(root.request.input).recovery || (!checkpointRecovery && !publicationRecovery)) return resume();
    await this.assertCurrent(root, signal);
    return this.scope.run(root.identity_digest, async () => {
      const node = reservedEpisode(root, await this.load(root));
      if (publicationRecovery && node && !node.checkpoint_recovery) {
        const entry = getEntry(), run = await entry.dependencies.tasks.loadRun(node.task_id);
        const childState = run?.status === "completed" ? await entry.sessions.get(node.task_session_id) : undefined;
        const childAdopted = childState?.operations.some(operation => operation.id === node.operation_id && operation.status === "succeeded") &&
          childState.receipts.some(receipt => receipt.operation_id === `adopt_${productionDigest(node.operation_id)}`);
        if ((run?.status === "failed" || run?.status === "completed" && !childAdopted) && await intents.load(node.task_id)) {
          const child = await entry.originalAdmission(node.task_id), ownership = entry.dependencies.ownership;
          if (!child || !ownership) throw Error("series_reserved_publication_recovery_required");
          await ownership.withSession(node.task_session_id, signal, active => ownership.withTask(node.task_id, active, async current => {
            if (!await publicationRecovery().recover(child, current)) throw Error("series_reserved_publication_recovery_required");
          }));
        }
      }
      signal.throwIfAborted();
      await resume();
    });
  }

  async assertPublicationReservation(child: CreationAdmissionV2, signal: AbortSignal) {
    const root = await this.host.authority.resolve(child, signal);
    if (!this.active(root)) return undefined;
    await this.assertCurrent(root, signal);
    const node = reservedEpisode(root, await this.load(root));
    if (!node || node.checkpoint_recovery || !["dispatched", "running", "unknown"].includes(node.status) ||
        node.id !== child.series_parent?.node_id || node.task_id !== child.task_id ||
        node.task_session_id !== child.task_session_id || node.operation_id !== child.operation_id ||
        productionDigest(node.plan) !== productionDigest(child.series_parent.plan)) return undefined;
    return await this.host.options.recovery?.().approved(root, signal) ? root : undefined;
  }

  async canResumeCheckpoint(root: CreationAdmissionV2, node: SeriesRunNodeV1, status: TaskRunV1["status"], signal: AbortSignal) {
    const recovery = this.host.options.checkpointRecovery?.();
    if (!recovery || !node.checkpoint_recovery || !this.active(root)) return false;
    const journal = await this.load(root);
    if (!journal || productionDigest(reservedEpisode(root, journal) ?? null) !== productionDigest(node)) return false;
    if (status === "failed") return node.status === "unknown" && recovery.matchesFailure(root, journal, node, signal);
    return ["running", "pending", "interrupted", "awaiting_review"].includes(status);
  }

  async reopenCheckpoint(root: CreationAdmissionV2, node: SeriesRunNodeV1, signal: AbortSignal) {
    const recovery = this.host.options.checkpointRecovery?.(), journal = await this.load(root);
    if (!recovery || !journal || !node.checkpoint_recovery || !this.active(root)) throw Error("series_checkpoint_recovery_required");
    await recovery.reopen(root, journal, node, signal);
  }
}
