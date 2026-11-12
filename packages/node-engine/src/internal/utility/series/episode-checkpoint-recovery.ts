import { z } from "zod";
import {
  canonicalCreationValue, checkCreationCommitAdmission, CreationOperationService, seriesProductionInputSchema,
  type CheckpointStore, type CreationStateV2, type SeriesRunStore,
} from "@onepix/application";
import { creationAdmissionAuthorization, type CreationAdmissionV2 } from "@onepix/agent-contracts";
import {
  artifactRefSchema, pipelineCheckpointSchema, productionSnapshotSchema, resourceRefSchema,
  type ResourceRef, type SeriesRunJournalV1, type SeriesRunNodeV1, type TaskEventRecordV1, type TaskRunV1,
} from "@onepix/domain";
import { shortDramaContextSchema } from "@onepix/pipelines";
import { NativeProductionFiles, productionDigest } from "../short-drama/files.js";
import { NativeProductionStageStore } from "../short-drama/records.js";
import type { NativeDramaEvidenceReaders } from "../short-drama/evidence-readers.js";
import { assertCreationAdmissionNotCancelled } from "../task-session/creation-cancellation.js";
import { readCreationProducedProviderResult } from "../task-session/creation-provider-accounting.js";
import type { NativeSeriesHost } from "./host.js";

interface Options {
  host: NativeSeriesHost;
  checkpoints: Pick<CheckpointStore, "load">;
  preparation: NativeDramaEvidenceReaders["preparation"];
  runs: Pick<SeriesRunStore, "load">;
}

const same = (a: unknown, b: unknown) => canonicalCreationValue(a) === canonicalCreationValue(b);
const generated = {
  schema_version: z.literal(1),
  operation_id: z.string(),
  request: z.record(z.string(), z.json()),
  request_digest: z.string(),
  execution: z.object({ kind: z.literal("generated") }).strict(),
};
const boardReceipt = z.object({
  ...generated, kind: z.literal("drama-storyboard-generation"), shot_id: z.string(),
  original: artifactRefSchema, output: artifactRefSchema,
});
const speechReceipt = z.object({
  ...generated, kind: z.literal("drama-speech-generation"), utterance_id: z.string(),
  source: artifactRefSchema, canonical: artifactRefSchema,
});
const mediaEvidence = z.object({
  storyboards: productionSnapshotSchema.shape.storyboards,
  dialogue: productionSnapshotSchema.shape.dialogue,
});

function failureDigest(run: TaskRunV1 | undefined, records: readonly TaskEventRecordV1[] | undefined) {
  if (run?.status !== "failed" || run.error?.code !== "WORKFLOW_FAILED" || run.error.retryable !== false) return undefined;
  const events = records?.flatMap(record => record.task_id === run.task_id && record.kind === "pipeline" ? [record.event] : []);
  const terminal = events?.at(-1);
  const stages = events?.filter(event => event.type === "stage.started" || event.type === "stage.completed");
  const completed = stages?.at(-2), started = stages?.at(-1);
  if (terminal?.type !== "pipeline.failed" || !same(terminal.error, run.error) ||
      completed?.type !== "stage.completed" || completed.stage !== "plan_storyboards" ||
      started?.type !== "stage.started" || started.stage !== "prepare_production" ||
      completed.sequence >= started.sequence || started.sequence >= terminal.sequence) return undefined;
  return productionDigest({ completed, started, terminal });
}

function originalOperation(admission: CreationAdmissionV2, state: CreationStateV2 | undefined) {
  if (!state || "kind" in admission.request) throw Error("series_checkpoint_recovery_operation");
  const operation = state.operations.find(row => row.id === admission.operation_id);
  const authorization = creationAdmissionAuthorization(admission);
  if (!operation?.dispatched_at || operation.cancel_requested_at || operation.provider_id !== "desktop_pipeline" ||
      operation.provider_receipt !== admission.task_id || operation.capability !== admission.request.pipeline_id ||
      operation.input_digest !== admission.input_digest || operation.input_revision !== admission.input_revision ||
      operation.document_revision !== admission.document.revision ||
      !same(operation.resource_versions, admission.document.resource_bindings) || !same(operation.authorization, authorization) ||
      !same(state.parent_allowance, authorization.parent_allowance) || !same(state.document, admission.document) ||
      state.session.task_session_id !== admission.task_session_id || state.session.scope !== admission.scope ||
      state.session.project_id !== admission.project_id || state.session.phase !== "working" || state.session.pending_review) {
    throw Error("series_checkpoint_recovery_operation");
  }
  return { state, operation };
}

function matchesRun(admission: CreationAdmissionV2, run: TaskRunV1 | undefined): run is TaskRunV1 {
  return Boolean(run && !("kind" in admission.request) && run.task_id === admission.task_id &&
    run.pipeline_id === admission.request.pipeline_id && run.pipeline_version === admission.request.pipeline_version &&
    run.origin?.kind === "creation" && run.origin.operation_id === admission.operation_id &&
    run.origin.task_session_id === admission.task_session_id);
}

/** Proves the stopped original child and reopens only its operation after the exclusive series claim. */
export class NativeSeriesEpisodeCheckpointRecovery {
  constructor(private readonly options: Options) {}

  private async checkJournal(root: CreationAdmissionV2, journal: SeriesRunJournalV1, node: SeriesRunNodeV1, claimed: boolean) {
    const expected = {
      task_id: root.task_id, operation_id: root.operation_id, identity_digest: root.identity_digest,
      admission_digest: productionDigest(root), provider_snapshot_digest: root.provider_snapshot?.digest,
      allowance_owner_id: creationAdmissionAuthorization(root).parent_allowance.owner_id,
    };
    if (journal.id !== `series_run_${root.identity_digest.slice(0, 40)}` ||
        !same(await this.options.runs.load(journal.id), journal) || !same(journal.root, expected) ||
        journal.project_id !== root.project_id || journal.cancelled || journal.cancelled_episode_ids.length ||
        !same(journal.nodes.find(row => row.id === node.id), node) || !same(node.plan, journal.plan) ||
        node.pipeline_id !== "short-drama" || !node.episode_id || node.cancel_requested ||
        node.result || node.late_result || node.review ||
        (claimed
          ? !node.checkpoint_recovery || journal.active_media_node !== node.id || node.status !== "unknown"
          : Boolean(node.checkpoint_recovery) || journal.active_media_node !== null || node.status !== "failed")) {
      throw Error("series_checkpoint_recovery_journal");
    }
  }

  private async child(root: CreationAdmissionV2, node: SeriesRunNodeV1, signal: AbortSignal) {
    const host = this.options.host, entry = host.options.entry();
    const child = await entry.originalAdmission(node.task_id);
    if (!child || child.task_id !== node.task_id || child.task_session_id !== node.task_session_id ||
        child.operation_id !== node.operation_id || child.document.id !== node.work_id ||
        child.source.kind !== "series_child" || child.series_parent?.node_id !== node.id ||
        !same(child.series_parent.plan, node.plan) || "kind" in child.request || child.request.pipeline_id !== "short-drama" ||
        !same(await host.authority.resolve(child, signal), root)) {
      throw Error("series_checkpoint_recovery_child");
    }
    return child;
  }

  private async prove(
    root: CreationAdmissionV2, journal: SeriesRunJournalV1, node: SeriesRunNodeV1, signal: AbortSignal,
    child: CreationAdmissionV2, claimed: boolean,
  ) {
    const { host } = this.options, entry = host.options.entry(), deps = entry.dependencies;
    signal.throwIfAborted();
    await checkCreationCommitAdmission(entry.recoveryAdmission());
    await host.authorize(root, signal, "dispatch");
    await this.checkJournal(root, journal, node, claimed);
    if ("kind" in root.request || "kind" in child.request) throw Error("series_checkpoint_recovery_scope");
    const input = seriesProductionInputSchema.parse(root.request.input);
    if (!input.recovery || input.requested_episode_ids[0] !== node.episode_id) throw Error("series_checkpoint_recovery_scope");
    const [rootState, childState, rootRun, childRun, checkpointRaw, events, childMetadata, sessionMetadata, workspace,
      rootSnapshot, childSnapshot, rootDocument, childDocument, siblingRuns] = await Promise.all([
      entry.sessions.get(root.task_session_id), entry.sessions.get(child.task_session_id),
      deps.tasks.loadRun(root.task_id), deps.tasks.loadRun(child.task_id), this.options.checkpoints.load(child.task_id),
      deps.events?.read(child.task_id), deps.tasks.loadMetadata(child.task_id), deps.metadata.get(child.task_session_id),
      deps.workspaces.load(child.task_id), deps.savedSnapshots?.loadForTask(root.task_id), deps.savedSnapshots?.loadForTask(child.task_id),
      entry.sessions.store.getDocument(root.task_session_id, root.document.revision),
      entry.sessions.store.getDocument(child.task_session_id, child.document.revision),
      Promise.all(journal.nodes.filter(row => row.id !== node.id).map(row => deps.tasks.loadRun(row.task_id))),
    ]);
    await assertCreationAdmissionNotCancelled(root, entry.journal);
    await assertCreationAdmissionNotCancelled(child, entry.journal);
    const owner = originalOperation(root, rootState), stopped = originalOperation(child, childState);
    const failure_digest = failureDigest(childRun, events);
    const snapshot = root.provider_snapshot;
    if (!matchesRun(root, rootRun) || rootRun.status !== "running" ||
        !["running", "dispatched"].includes(owner.operation.status) ||
        owner.state.operations.findLast(row => row.capability === "series-production")?.id !== root.operation_id ||
        !matchesRun(child, childRun) || !failure_digest || stopped.operation.provider_calls?.length ||
        !(stopped.operation.status === "failed" && stopped.operation.outcome?.status === "failed" &&
          stopped.operation.outcome.provider_receipt === child.task_id &&
          stopped.operation.outcome.error?.code === childRun.error?.code && stopped.operation.outcome.error?.retryable === false ||
          claimed && stopped.operation.status === "running" && stopped.operation.outcome?.status === "running") ||
        childMetadata?.task_id !== child.task_id || childMetadata.created_at !== childRun.created_at ||
        !same(childMetadata.input, child.request.input) || !sessionMetadata?.run_task_ids.includes(child.task_id) ||
        sessionMetadata.output_policy !== child.scope || sessionMetadata.project_id !== child.project_id ||
        workspace?.task_id !== child.task_id || workspace.output_policy !== child.scope || workspace.project_id !== child.project_id ||
        !same(rootDocument, root.document) || !same(childDocument, child.document) ||
        !snapshot || !same(snapshot, child.provider_snapshot) || rootSnapshot?.snapshot_id !== snapshot.id ||
        productionDigest(rootSnapshot) !== snapshot.digest || !same(rootSnapshot, childSnapshot) ||
        siblingRuns.some(run => run && ["running", "pending", "awaiting_review"].includes(run.status)) ||
        owner.operation.provider_calls?.some(call => !["succeeded", "failed"].includes(call.status) || !call.result_ref)) {
      throw Error("series_checkpoint_recovery_original");
    }

    const checkpoint = pipelineCheckpointSchema.parse(checkpointRaw), context = shortDramaContextSchema.parse(checkpoint.context);
    const recipe = context.input, recovery = recipe.dialogue_recovery;
    const snapshotTrace = { provider_snapshot_id: snapshot.id, provider_snapshot_sha256: snapshot.id.slice("provider_snapshot_".length) };
    if (checkpoint.task_id !== child.task_id || checkpoint.pipeline_id !== child.request.pipeline_id ||
        checkpoint.pipeline_version !== child.request.pipeline_version || checkpoint.request_sha256 !== child.input_digest ||
        !same(checkpoint.original_request, child.request) || !same(context.input, child.request.input) ||
        context.task_id !== child.task_id || !same(context.provider_snapshot, snapshotTrace) ||
        checkpoint.completed_stage !== "plan_storyboards" || checkpoint.next_stage !== "prepare_production" ||
        Object.keys(checkpoint.external_task_refs).length || !context.screenplay || !context.assets || !context.dialogue || !context.storyboards ||
        context.videos || context.composition || context.output || context.verified || context.production_plan || context.production_preparation ||
        !recovery || recipe.shots.length !== 5 || recovery.decisions.filter(row => row.kind === "subtitle_only").length !== 1) {
      throw Error("series_checkpoint_recovery_checkpoint");
    }
    const originalAdmission = (taskId: string) => entry.originalAdmission(taskId);
    const files = new NativeProductionFiles({ ...host.options, task_id: child.task_id, admit: async () => { throw Error("series_checkpoint_recovery_readonly"); } });
    const stages = new NativeProductionStageStore({ ...host.options, admission: child, originalAdmission });
    const retained = resourceRefSchema.parse(await stages.read("snapshot", signal));
    if (context.snapshot && !same(context.snapshot, retained)) throw Error("series_checkpoint_recovery_checkpoint");
    await this.options.preparation.read(checkpoint, signal);
    const media = mediaEvidence.parse(await files.readJson(retained, signal));
    if (!same(media.storyboards.map(row => row.shot_id), recipe.shots.map(row => row.shot_id)) ||
        !same(media.dialogue.map(row => row.utterance_id), recovery.decisions.filter(row => row.kind !== "subtitle_only").map(row => row.utterance_id))) {
      throw Error("series_checkpoint_recovery_media");
    }
    const calls = owner.operation.provider_calls?.filter(call => call.provider_task_id === child.task_id) ?? [];
    if (calls.some(call => call.status !== "succeeded" || !["image", "speech"].includes(call.capability)) ||
        owner.state.operations.some(operation => operation.id !== owner.operation.id &&
          operation.provider_calls?.some(call => call.provider_task_id === child.task_id))) {
      throw Error("series_checkpoint_recovery_calls");
    }
    const proved: { call_id: string; result_ref: ResourceRef }[] = [];
    const originalResult = async (capability: "image" | "speech", request: unknown, artifact: z.infer<typeof artifactRefSchema>) => {
      const result = await readCreationProducedProviderResult({
        parent: child, accounting_owner: root, state: owner.state, capability, request, artifact, resources: host.options.resources,
      }, signal);
      await files.readArtifact(artifact, signal);
      return { call_id: result.call_id, result_ref: result.result_ref };
    };
    for (const board of media.storyboards) {
      const receipt = boardReceipt.parse(await files.readJson(board.generation_receipt, signal));
      if (receipt.operation_id !== child.operation_id || receipt.shot_id !== board.shot_id ||
          receipt.request_digest !== productionDigest(receipt.request) || !same(receipt.output, board.media)) {
        throw Error("series_checkpoint_recovery_media");
      }
      proved.push(await originalResult("image", receipt.request, receipt.original));
    }
    for (const binding of media.dialogue) {
      if (recovery.decisions.find(row => row.utterance_id === binding.utterance_id)?.kind === "reuse") continue;
      const receipt = speechReceipt.parse(await files.readJson(binding.generation_receipt, signal));
      if (receipt.operation_id !== child.operation_id || receipt.utterance_id !== binding.utterance_id ||
          receipt.request_digest !== productionDigest(receipt.request) || !same(receipt.canonical, binding.canonical_audio)) {
        throw Error("series_checkpoint_recovery_media");
      }
      proved.push(await originalResult("speech", receipt.request, receipt.source));
    }
    if (proved.length !== calls.length || new Set(proved.map(row => row.call_id)).size !== calls.length ||
        !calls.every(call => proved.some(row => row.call_id === call.id && same(row.result_ref, call.result_ref)))) {
      throw Error("series_checkpoint_recovery_calls");
    }
    await host.authorize(root, signal, "dispatch");
    await assertCreationAdmissionNotCancelled(root, entry.journal);
    await assertCreationAdmissionNotCancelled(child, entry.journal);
    await this.checkJournal(root, journal, node, claimed);
    if (!same(await entry.sessions.get(root.task_session_id), owner.state) ||
        !same(await entry.sessions.get(child.task_session_id), stopped.state) ||
        !same(await this.options.checkpoints.load(child.task_id), checkpoint) ||
        !same(await deps.tasks.loadRun(child.task_id), childRun) ||
        failureDigest(childRun, await deps.events?.read(child.task_id)) !== failure_digest) {
      throw Error("series_checkpoint_recovery_changed");
    }
    signal.throwIfAborted();
    return { checkpoint_digest: productionDigest({ checkpoint, snapshot: retained, calls: proved }), failure_digest };
  }

  async inspect(root: CreationAdmissionV2, journal: SeriesRunJournalV1, node: SeriesRunNodeV1, signal: AbortSignal) {
    return this.prove(root, journal, node, signal, await this.child(root, node, signal), false);
  }

  async matchesFailure(root: CreationAdmissionV2, journal: SeriesRunJournalV1, node: SeriesRunNodeV1, signal: AbortSignal) {
    if (!node.checkpoint_recovery) return false;
    signal.throwIfAborted();
    await this.checkJournal(root, journal, node, true);
    const deps = this.options.host.options.entry().dependencies;
    const [run, records] = await Promise.all([deps.tasks.loadRun(node.task_id), deps.events?.read(node.task_id)]);
    signal.throwIfAborted();
    return failureDigest(run, records) === node.checkpoint_recovery.failure_digest;
  }

  async reopen(root: CreationAdmissionV2, journal: SeriesRunJournalV1, node: SeriesRunNodeV1, signal: AbortSignal) {
    await this.checkJournal(root, journal, node, true);
    const entry = this.options.host.options.entry(), child = await this.child(root, node, signal);
    const service = new CreationOperationService({
      admission: entry.recoveryAdmission(), store: entry.sessions.store, clock: entry.dependencies.clock,
      port: {
        id: "desktop_pipeline", supports_idempotency_lookup: false,
        submit: async () => { throw Error("series_checkpoint_recovery_submit_forbidden"); },
        lookup: async () => ({ status: "unknown" }),
      },
      authorization: {
        resolve: async () => ({ scope: child.scope, project_id: child.project_id!, capabilities: ["short-drama"], ...creationAdmissionAuthorization(child) }),
      },
    });
    await service.beginNativePipelineRecovery({
      task_session_id: child.task_session_id, operation_id: child.operation_id, provider_task_id: child.task_id,
    }, async state => {
      if (!same(await entry.sessions.get(child.task_session_id), state) ||
          !same(await this.prove(root, journal, node, signal, child, true), node.checkpoint_recovery)) {
        throw Error("series_checkpoint_recovery_changed");
      }
    });
    return child;
  }
}
