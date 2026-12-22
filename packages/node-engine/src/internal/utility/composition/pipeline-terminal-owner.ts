import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import { canonicalCreationValue, pipelineOriginalRunIdentitySchema, pipelineTerminalCaptureSchema, pipelineTerminalRecordSchema, type ArtifactStore, type DefaultTaskCoordinator, type CheckpointStore, type PipelineTerminalCapture, type PipelineTerminalCapturePort, type PipelineTerminalRecord, type TaskStore } from "@onepix/application";
import { artifactRefSchema, historyJsonValueSchema, type ArtifactRef } from "@onepix/domain";
import { FilePipelineTerminalStore, FileWorkspaceOwnerStore, TaskResourceStore, type TaskWorkspaceStore } from "@onepix/persistence";
import { verifyCreationMedia } from "../image-to-video/creation-media.js";
import type { MediaRecoveryProbePort } from "../media/recovery.js";
import { createImageToVideoDefinition, actionTransferContextSchema, actionTransferOutputSchema, digitalHumanContextSchema, digitalHumanOutputSchema, imageToVideoContextSchema, imageToVideoOutputSchema } from "@onepix/pipelines";
import { compositionDigest, verifiedCompositionBytes, type DesktopCreationCompositionAuthority } from "../media/creation-composition-authority.js";
const same = (a: unknown, b: unknown) => canonicalCreationValue(a) === canonicalCreationValue(b);
const specialized = new Set(["image-to-video", "action-transfer", "digital-human"]);
export interface DesktopPipelineTerminalOwnerOptions {
  readonly root: string; readonly tasksRoot: string;
  readonly tasks: Pick<TaskStore, "loadRun">; readonly workspaces: Pick<TaskWorkspaceStore, "load">;
  readonly checkpoints: CheckpointStore; readonly artifacts: ArtifactStore;
  readonly creationAuthority?: Pick<DesktopCreationCompositionAuthority, "resolveProducerOwner">;
}
/** Typed specialized output adapters retain their original pipeline contract. */
async function publication(capture: PipelineTerminalCapture, run: PipelineTerminalRecord["run"],
  options: DesktopPipelineTerminalOwnerOptions, signal: AbortSignal) {
  const id = capture.request.pipeline_id;
  if (capture.request.pipeline_version !== "1.0.0") throw Error("pipeline_terminal_unsupported_version");
  const context = id === "image-to-video" ? imageToVideoContextSchema.parse(capture.checkpoint.context) : id === "action-transfer" ? actionTransferContextSchema.parse(capture.checkpoint.context) : id === "digital-human" ? digitalHumanContextSchema.parse(capture.checkpoint.context) : undefined;
  const output = id === "image-to-video" ? imageToVideoOutputSchema.parse(capture.output) : id === "action-transfer" ? actionTransferOutputSchema.parse(capture.output) : id === "digital-human" ? digitalHumanOutputSchema.parse(capture.output) : undefined;
  if (!context || !output || !context.provider_snapshot || !same("final_video" in context ? context.final_video : context.video, output.final_video) || context.task_id !== capture.checkpoint.task_id || output.task_id !== context.task_id) throw Error("pipeline_terminal_original_output_mismatch");
  if (!same(context.input, capture.request.input)) {
    if (id !== "image-to-video" || run.origin.kind !== "creation") throw Error("pipeline_terminal_original_output_mismatch");
    const owner = await options.creationAuthority?.resolveProducerOwner(run.origin.operation_id,signal);
    if (!owner || owner.parent.task_id !== context.task_id || !same(owner.parent.request,capture.request) ||
        owner.parent.task_session_id !== run.origin.task_session_id) throw Error("pipeline_terminal_creation_authority_mismatch");
    await verifyCreationMedia(owner.parent,imageToVideoContextSchema.parse(context).input,{
      owners:new FileWorkspaceOwnerStore(options.root), resources:new TaskResourceStore(options.tasksRoot),
    },signal);
  }
  return output.final_video;
}
export class DesktopPipelineTerminalOwner implements PipelineTerminalCapturePort {
  readonly #store: FilePipelineTerminalStore;
  constructor(readonly options: DesktopPipelineTerminalOwnerOptions) { this.#store = new FilePipelineTerminalStore(options.root); }
  async #workspace(taskId: string) {
    const path = join(await realpath(this.options.tasksRoot), taskId);
    const [resolved, stat, workspace] = await Promise.all([realpath(path), lstat(path), this.options.workspaces.load(taskId)]);
    if (!workspace || !stat.isDirectory() || stat.isSymbolicLink() || resolved !== path) throw Error("pipeline_terminal_workspace_missing");
    return { workspace, root_digest: compositionDigest({ path: resolved, dev: stat.dev, ino: stat.ino }) };
  }
  async #creation(run: PipelineTerminalRecord["run"], request: PipelineTerminalCapture["request"], signal: AbortSignal) {
    if (run.origin.kind !== "creation") return undefined;
    const original = await this.options.creationAuthority?.resolveProducerOwner(run.origin.operation_id, signal);
    if (!original || original.parent.task_id !== run.task_id || original.run.created_at !== run.created_at || !same(original.parent.request, request)) throw Error("pipeline_terminal_creation_authority_mismatch");
    return { operation_id: original.parent.operation_id, admission_digest: compositionDigest(original.parent) };
  }
  async capture(value: PipelineTerminalCapture, signal: AbortSignal) {
    return this.#capture(value, signal);
  }

  /** Runs under the original session and task leases. No pipeline or provider
   * callback is available here, even if the checkpoint is invalid. */
  async recover(task: string, session: string, signal: AbortSignal,
    store: Pick<TaskStore,"loadMetadata">, probe: MediaRecoveryProbePort,
    coordinator: Pick<DefaultTaskCoordinator,"completeRetainedPublication">) {
    const run = await this.options.tasks.loadRun(task);
    if (run?.pipeline_id !== "image-to-video" || run.origin?.kind !== "creation" ||
        run.origin.task_session_id !== session || run.task_id !== task) throw Error("publication_owner_mismatch");
    if (run.status === "completed") return;
    const checkpoint = await this.options.checkpoints.load(task);
    if (run.status !== "failed" || run.error?.code !== "WORKFLOW_FAILED" ||
        checkpoint?.task_id !== task || checkpoint.completed_stage !== "finalize" || checkpoint.next_stage !== null ||
        checkpoint.original_request?.pipeline_id !== run.pipeline_id) throw Error("publication_checkpoint_missing");
    const request = checkpoint.original_request;
    const context = imageToVideoContextSchema.parse(checkpoint.context);
    if (same(context.input,request.input) || !context.provider_snapshot) throw Error("publication_copy_proof_missing");
    const definition = createImageToVideoDefinition({provider_snapshot:context.provider_snapshot});
    const output = await definition.buildResult(definition.contextSchema.parse(context));
    const metadata = await store.loadMetadata(task);
    if (metadata?.status !== "completed" || metadata.task_id !== task || !same(metadata.input,context.input) ||
        !metadata.result || typeof metadata.result!=="object" || !("final_video" in metadata.result) ||
        !same(metadata.result.final_video,context.final_video)) throw Error("publication_metadata_mismatch");
    await this.#capture(pipelineTerminalCaptureSchema.parse({schema_version:1,request,request_digest:checkpoint.request_sha256,checkpoint,output}),signal,probe);
    // The coordinator appends the missing completion event before updating the
    // run. If the process stops between the two writes, it verifies and reuses it.
    await coordinator.completeRetainedPublication(run,historyJsonValueSchema.parse(output),async()=>{
      signal.throwIfAborted();
      if (!same(checkpoint,await this.options.checkpoints.load(task))) throw Error("publication_state_changed");
    });
  }

  async #capture(value: PipelineTerminalCapture, signal: AbortSignal, recovery?: MediaRecoveryProbePort) {
    signal.throwIfAborted();
    if (!specialized.has(value.request.pipeline_id)) return;
    const capture = pipelineTerminalCaptureSchema.parse(value);
    const runValue = await this.options.tasks.loadRun(capture.checkpoint.task_id);
    if (!runValue || runValue.status !== (recovery ? "failed" : "running")) throw Error("pipeline_terminal_original_run_not_running");
    const run = pipelineOriginalRunIdentitySchema.parse({ task_id: runValue.task_id, created_at: runValue.created_at, pipeline_id: runValue.pipeline_id, pipeline_version: runValue.pipeline_version, origin: runValue.origin, provider_invocation_scope: runValue.provider_invocation_scope }), saved = await this.options.checkpoints.load(run.task_id);
    if (!saved || !same(saved, capture.checkpoint) || !saved.original_request || !same(saved.original_request, capture.request) || compositionDigest(capture.request) !== capture.request_digest) throw Error("pipeline_terminal_original_request_missing");
    const result = await publication(capture, run, this.options, signal), workspace = await this.#workspace(run.task_id), creation_proof = await this.#creation(run, capture.request, signal);
    const records = (await this.options.artifacts.list(run.task_id)).filter(record => record.path === result.path && record.sha256 === result.artifact.digest && record.size === result.size && record.kind === "video" && record.task_id === run.task_id);
    if (records.length !== 1) throw Error("pipeline_terminal_original_artifact_missing");
    const bytes = await verifiedCompositionBytes(this.options.artifacts, result.artifact, records[0]!, signal);
    if (recovery) {
      const measured = await recovery.probe(bytes,{task_id:run.task_id});
      if (!measured || !same(measured,result.probe)) throw Error("publication_probe_mismatch");
    }
    signal.throwIfAborted();
    await this.#store.admit(pipelineTerminalRecordSchema.parse({ schema_version: 1, id: `terminal_${compositionDigest(run)}`, run, workspace: workspace.workspace, workspace_root_digest: workspace.root_digest, capture, capture_digest: compositionDigest(capture), artifacts: records, ...(creation_proof ? { creation_proof } : {}) }));
  }
  async readCompleted(raw: ArtifactRef, signal: AbortSignal) {
    const artifact = artifactRefSchema.parse(raw), runValue = await this.options.tasks.loadRun(artifact.task_id);
    if (!runValue || runValue.status !== "completed" || !specialized.has(runValue.pipeline_id)) throw Error("pipeline_terminal_producer_not_completed");
    const run = pipelineOriginalRunIdentitySchema.parse({ task_id: runValue.task_id, created_at: runValue.created_at, pipeline_id: runValue.pipeline_id, pipeline_version: runValue.pipeline_version, origin: runValue.origin, provider_invocation_scope: runValue.provider_invocation_scope }), record = await this.#store.get(`terminal_${compositionDigest(run)}`);
    if (!record || !same(record.run, run)) throw Error("pipeline_terminal_original_capture_missing");
    const workspace = await this.#workspace(run.task_id), result = await publication(record.capture, run, this.options, signal);
    if (!same(record.workspace, workspace.workspace) || record.workspace_root_digest !== workspace.root_digest || !same(result.artifact, artifact) || !same(await this.#creation(run, record.capture.request, signal), record.creation_proof)) throw Error("pipeline_terminal_source_binding_mismatch");
    const actual = record.artifacts.find(item => item.path === result.path && item.sha256 === artifact.digest && item.size === result.size);
    if (!actual) throw Error("pipeline_terminal_original_artifact_missing");
    await verifiedCompositionBytes(this.options.artifacts, artifact, actual, signal);
    return { owner: record, publication: result, record: actual };
  }
}
