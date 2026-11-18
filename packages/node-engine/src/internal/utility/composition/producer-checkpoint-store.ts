import { producerCheckpointCaptureSchema, type CheckpointStore, type ProducerCheckpointCaptureStore, type PipelineCheckpointV1 } from "@onepix/application";
import { isCreationCompositionPipeline } from "@onepix/pipelines/creation-composition";
import { type TaskId } from "@onepix/domain";
import { DesktopCreationCompositionAuthority, compositionDigest } from "../media/creation-composition-authority.js";

export interface DesktopProducerCheckpointOptions {
  readonly checkpoints: CheckpointStore;
  readonly captures: ProducerCheckpointCaptureStore;
  readonly authority: DesktopCreationCompositionAuthority;
}
/** Captures only actual saved checkpoints of uniquely owned original generation tasks. */
export class DesktopProducerCheckpointStore implements CheckpointStore {
  readonly options: DesktopProducerCheckpointOptions;
  constructor(options: DesktopProducerCheckpointOptions) { this.options = options; }
  load(taskId: TaskId) { return this.options.checkpoints.load(taskId); }
  async save(checkpoint: PipelineCheckpointV1) {
    await this.options.checkpoints.save(checkpoint);
    const saved = await this.options.checkpoints.load(checkpoint.task_id);
    if (!saved || compositionDigest(saved) !== compositionDigest(checkpoint)) throw Error("producer_checkpoint_publication_mismatch");
    await this.capture(saved);
  }
  async remove(taskId: TaskId) {
    const saved = await this.options.checkpoints.load(taskId);
    if (saved) {
      if (isCreationCompositionPipeline(saved.pipeline_id, saved.pipeline_version) && saved.completed_stage === "finalize" && saved.next_stage === null) {
        // The runner finishes before the coordinator commits the project export, run and terminal event.
        const run = await this.options.authority.options.tasks.loadRun(taskId);
        if (run?.status !== "completed" && run?.status !== "cancelled") return;
      }
      await this.capture(saved);
      const current = await this.options.checkpoints.load(taskId);
      if (!current || compositionDigest(current) !== compositionDigest(saved)) throw Error("producer_checkpoint_changed_before_cleanup");
    }
    await this.options.checkpoints.remove(taskId);
  }
  private async capture(checkpoint: PipelineCheckpointV1) {
    if (!["standard", "asset-based", "short-drama"].includes(checkpoint.pipeline_id) || checkpoint.pipeline_version !== "1.0.0") return;
    const originalRun = await this.options.authority.options.tasks.loadRun(checkpoint.task_id);
    if (!originalRun || originalRun.origin?.kind === "standalone") return;
    if (!originalRun.origin) throw Error("producer_checkpoint_origin_missing");
    const signal = new AbortController().signal;
    const { parent, run } = await this.options.authority.resolveProducerOwner(originalRun.origin.operation_id, signal);
    const state = await this.options.authority.options.sessions.get(parent.task_session_id);
    if (state?.operations.find(value => value.id === parent.operation_id)?.provider_id !== "desktop_pipeline") throw Error("producer_checkpoint_runtime_owner_mismatch");
    if (checkpoint.completed_stage === null || checkpoint.context.inventory === undefined || Array.isArray(checkpoint.context.inventory) && checkpoint.context.inventory.length === 0) return;
    const inventory = this.options.authority.inventory(checkpoint, parent);
    const records = await this.options.authority.options.artifacts.list(parent.task_id);
    for (const item of inventory) {
      const record = records.find(value => value.path === item.path && value.size === item.size_bytes && value.kind === item.artifact.kind && value.sha256 === item.artifact.digest && value.task_id === parent.task_id);
      if (!record) throw Error("producer_checkpoint_artifact_mismatch");
    }
    // Capture records original committed inventory, not a fresh byte attestation.
    // Selected-source limits and actual bytes remain mandatory at child admission/materialization.
    // Revalidate cancellation and original identity after checking committed records.
    const current = await this.options.authority.resolveProducerOwner(parent.operation_id, signal);
    if (compositionDigest(current.parent) !== compositionDigest(parent) || current.run.created_at !== run.created_at) throw Error("producer_checkpoint_owner_changed");
    await this.options.captures.save(producerCheckpointCaptureSchema.parse({
      schema_version: 1,
      producer: { operation_id: parent.operation_id, task_id: parent.task_id, task_session_id: parent.task_session_id, scope: parent.scope === "global" ? { kind: "global" } : { kind: "project", project_id: parent.project_id }, admission_digest: compositionDigest(parent), identity_digest: parent.identity_digest, input_digest: parent.input_digest, run_created_at: run.created_at, pipeline_id: run.pipeline_id, pipeline_version: run.pipeline_version },
      checkpoint_digest: compositionDigest(checkpoint), checkpoint,
    }));
  }
}
