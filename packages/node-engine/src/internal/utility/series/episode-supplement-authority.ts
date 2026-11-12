import { z } from "zod";
import { creationAdmissionAuthorization, creationAdmissionIdentity, type CreationAdmissionV2 } from "@onepix/agent-contracts";
import {
  canonicalCreationValue, checkCreationCommitAdmission, CreationOperationService, dramaVideoReceiptSchema,
  seriesProductionInputSchema, type CheckpointStore, type CreationStateV2, type SeriesDeliveryV1,
} from "@onepix/application";
import {
  artifactRefSchema, exactSourceRangeFits, pipelineCheckpointSchema, productionSnapshotSchema, resourceRefSchema, seriesRunJournalSchema,
  type PipelineCheckpointV1, type ResourceRef, type TaskEventRecordV1, type TaskRunV1,
} from "@onepix/domain";
import { providerFailureSchema, providerProfileIdSchema, videoGenerationRequestSchema } from "@onepix/model-ports";
import { seriesProductionOutputSchema, shortDramaContextSchema } from "@onepix/pipelines";
import { NativeProductionFiles, productionDigest } from "../short-drama/files.js";
import { NativeProductionStageStore } from "../short-drama/records.js";
import { NativeDramaVideoStore } from "../short-drama/video-owner.js";
import { authenticateDramaVideoGeneration } from "../short-drama/video-production.js";
import { assertCreationAdmissionNotCancelled } from "../task-session/creation-cancellation.js";
import { readCreationProducedProviderResult } from "../task-session/creation-provider-accounting.js";
import type { NativeSeriesHost } from "./host.js";

export interface SeriesEpisodeSupplementProof {
  readonly root: CreationAdmissionV2;
  readonly child: CreationAdmissionV2;
  readonly checkpoint: PipelineCheckpointV1;
  readonly snapshot: ResourceRef;
  readonly shotIds: readonly [string, string, string, string];
  readonly delivery: SeriesDeliveryV1;
  readonly deliveryReference: ResourceRef;
  readonly failureDigest: string;
  readonly identityDigest: string;
}

const same = (left: unknown, right: unknown) => canonicalCreationValue(left) === canonicalCreationValue(right);
const refuse = (): never => { throw Error("series_episode_supplement_original_proof"); };
const wanProvider = "aliyun-token-plan";
const wanModel = "wan3.0-video";
const digest = z.string().regex(/^[0-9a-f]{64}$/u);
const videoRequest = z.object({ key: z.string(), kind: z.literal("direct"), request: videoGenerationRequestSchema }).strict();
const videoResult = z.object({ artifact: artifactRefSchema, receipt: resourceRefSchema }).strict();
const quotaReceipt = z.object({
  schema_version: z.literal(1), kind: z.literal("creation-provider-submit-failure"), call_id: z.string(),
  provider_task_id: z.string(), provider_snapshot_digest: digest, request_digest: digest,
  rejection: providerFailureSchema.omit({ detail: true, retry_after_ms: true, output_diagnostic: true }).extend({
    schema_version: z.literal(1), kind: z.literal("dashscope-video-submit-rejection"),
    phase: z.literal("submit"), http_status: z.literal(429), failure_class: z.literal("quota"), code: z.literal("RATE_LIMITED"),
    provider_id: z.literal(wanProvider), model_id: z.literal(wanModel), profile_id: providerProfileIdSchema,
    retryable: z.literal(true), request_digest: digest, task_id: z.string(),
  }).strict(),
}).strict();

function matchesRun(admission: CreationAdmissionV2, run: TaskRunV1 | undefined): run is TaskRunV1 {
  return Boolean(run && !("kind" in admission.request) && run.task_id === admission.task_id &&
    run.pipeline_id === admission.request.pipeline_id && run.pipeline_version === admission.request.pipeline_version &&
    run.origin?.kind === "creation" && run.origin.task_session_id === admission.task_session_id && run.origin.operation_id === admission.operation_id);
}

function originalOperation(admission: CreationAdmissionV2, state: CreationStateV2 | undefined) {
  const operation = state?.operations.find(row => row.id === admission.operation_id);
  if (!state || "kind" in admission.request || !operation?.dispatched_at || operation.cancel_requested_at ||
      operation.provider_id !== "desktop_pipeline" || operation.provider_receipt !== admission.task_id || operation.outcome?.provider_receipt !== admission.task_id ||
      operation.capability !== admission.request.pipeline_id || operation.input_digest !== admission.input_digest ||
      operation.input_revision !== admission.input_revision || operation.document_revision !== admission.document.revision ||
      !same(operation.resource_versions, admission.document.resource_bindings) || !same(operation.authorization, creationAdmissionAuthorization(admission)) ||
      state.session.task_session_id !== admission.task_session_id || state.session.scope !== admission.scope || state.session.project_id !== admission.project_id ||
      state.document.id !== admission.document.id || state.session.pending_review) return refuse();
  return { state, operation };
}

function quotaStop(taskId: string, rows: readonly TaskEventRecordV1[], original?: string) {
  const events = rows.filter(row => row.kind === "pipeline" && row.task_id === taskId);
  let completed: TaskEventRecordV1 | undefined, started: TaskEventRecordV1 | undefined;
  for (const row of events) {
    if (row.kind !== "pipeline") continue;
    const event = row.event;
    if (event.type === "stage.started" || event.type === "stage.completed") {
      if (event.type === "stage.completed" && event.stage === "prepare_production") { completed = row; started = undefined; }
      else if (event.type === "stage.started" && event.stage === "produce_assets") { started = row; }
      else { completed = undefined; started = undefined; }
    }
    if (event.type === "pipeline.failed" && completed && started &&
        completed.journal_sequence < started.journal_sequence && started.journal_sequence < row.journal_sequence &&
        event.error.code === "PROVIDER_RATE_LIMITED" && event.error.retryable === true) {
      const failureDigest = productionDigest({ completed, started, terminal: row });
      if (original ? failureDigest === original : row === events.at(-1)) return { failureDigest, error: event.error, sequence: row.journal_sequence };
    }
    if (event.type === "pipeline.resumed" || event.type === "pipeline.failed" || event.type === "pipeline.completed") {
      completed = undefined; started = undefined;
    }
  }
  return refuse();
}

function matchesStoppedAttempt(rows: readonly TaskEventRecordV1[], run: TaskRunV1, original: ReturnType<typeof quotaStop>) {
  const events = rows.flatMap(row => row.kind === "pipeline" && row.task_id === run.task_id ? [row] : []);
  const terminal = events.at(-1);
  if (terminal?.event.type !== "pipeline.failed" || !same(terminal.event.error, run.error)) return false;
  if (terminal.journal_sequence === original.sequence) return same(run.error, original.error);
  const recent = events.filter(row => row.journal_sequence > original.sequence);
  const resume = recent.findLast(row => row.event.type === "pipeline.resumed");
  if (resume?.event.type !== "pipeline.resumed" || resume.event.pipeline_id !== run.pipeline_id ||
      resume.event.pipeline_version !== run.pipeline_version) return false;
  const stage = recent.findLast(row => row.event.type === "stage.started" || row.event.type === "stage.completed");
  return stage?.event.type === "stage.started" && stage.event.stage === "produce_assets" &&
    stage.journal_sequence > resume.journal_sequence && stage.journal_sequence < terminal.journal_sequence;
}

/** Read-only original proof, plus the existing native operation reopen under the caller's separate grant. */
export class NativeSeriesEpisodeSupplementAuthority {
  constructor(private readonly options: { host: NativeSeriesHost; checkpoints: Pick<CheckpointStore, "load"> }) {}

  inspect(root: CreationAdmissionV2, signal: AbortSignal): Promise<SeriesEpisodeSupplementProof> {
    return this.prove(root, signal, "inspect");
  }

  async assertOriginal(proof: SeriesEpisodeSupplementProof, signal: AbortSignal): Promise<void> {
    if (!same(await this.prove(proof.root, signal, "original", proof), proof)) refuse();
  }

  async reopen(proof: SeriesEpisodeSupplementProof, signal: AbortSignal): Promise<void> {
    const entry = this.options.host.options.entry(), admission = entry.recoveryAdmission();
    if (!admission || !entry.dependencies.productionPhase) return refuse();
    await checkCreationCommitAdmission(admission);
    const child = proof.child;
    const phase = (state: CreationStateV2) => entry.dependencies.productionPhase!.verify(child, state, "recovery", signal);
    const service = new CreationOperationService({ admission, store: entry.sessions.store, clock: entry.dependencies.clock,
      authorization: { resolve: async () => ({ scope: child.scope, project_id: child.project_id!, capabilities: ["short-drama"], ...creationAdmissionAuthorization(child) }) },
      port: { id: "desktop_pipeline", supports_idempotency_lookup: false, submit: async () => refuse(), lookup: async () => ({ status: "unknown" }) },
      verifyProviderPhase: phase,
    });
    await service.beginNativePipelineRecovery({ task_session_id: child.task_session_id, operation_id: child.operation_id, provider_task_id: child.task_id }, async state => {
      if (!same(await this.prove(proof.root, signal, "reopen", proof), proof) || !same(await entry.sessions.get(child.task_session_id), state)) refuse();
      await phase(state);
      signal.throwIfAborted();
    });
  }

  private async prove(root: CreationAdmissionV2, signal: AbortSignal, mode: "inspect" | "reopen" | "original", saved?: SeriesEpisodeSupplementProof): Promise<SeriesEpisodeSupplementProof> {
    signal.throwIfAborted();
    const { host } = this.options, entry = host.options.entry(), deps = entry.dependencies;
    if (root.scope !== "project" || !root.project_id || root.document.work_kind !== "series" || root.series_parent || !root.provider_snapshot ||
        "kind" in root.request || root.request.pipeline_id !== "series-production" || root.input_digest !== productionDigest(root.request) ||
        root.identity_digest !== productionDigest(creationAdmissionIdentity(root))) return refuse();
    const input = seriesProductionInputSchema.parse(root.request.input);
    if (!input.recovery || input.requested_episode_ids.length !== 3) return refuse();
    await host.authorize(root, signal, "read");
    await assertCreationAdmissionNotCancelled(root, entry.journal);
    const [rootRun, rootRows, rootState, rootMetadata, project, intent] = await Promise.all([
      deps.tasks.loadRun(root.task_id), deps.events?.read(root.task_id), entry.sessions.get(root.task_session_id), deps.metadata.get(root.task_session_id),
      host.options.projects.get(root.project_id), host.options.intents.load(root.task_id),
    ]);
    const owner = originalOperation(root, rootState);
    const terminal = rootRows?.findLast(row => row.kind === "pipeline" && row.task_id === root.task_id);
    if (!matchesRun(root, rootRun) || rootRun.status !== "completed" || terminal?.kind !== "pipeline" || terminal.event.type !== "pipeline.completed" ||
        rootMetadata?.task_session_id !== root.task_session_id || rootMetadata.project_id !== root.project_id || rootMetadata.output_policy !== "project" ||
        rootMetadata.run_task_ids.length !== 4 || rootMetadata.run_task_ids[3] !== root.task_id ||
        owner.state.document.work_kind !== "series" || owner.operation.status !== "succeeded" || owner.operation.outcome?.status !== "succeeded" ||
        owner.state.operations.findLast(row => row.capability === "series-production")?.id !== root.operation_id ||
        !project || project.project_id !== root.project_id || intent?.state !== "committed" || intent.task_id !== root.task_id || intent.project_id !== root.project_id ||
        intent.expected_root_identity !== project.root_identity || intent.expected_project_revision !== project.revision) return refuse();
    const output = seriesProductionOutputSchema.parse(terminal.event.output), { delivery, delivery_reference: deliveryReference } = output;
    const [first, ...other] = delivery.episodes;
    if (output.task_id !== root.task_id || delivery.status !== "partial" || delivery.root_publication.status !== "published" ||
        !same(delivery.requested_episode_ids, input.requested_episode_ids) || !first || first.episode_id !== input.requested_episode_ids[0] ||
        first.status !== "failed" || first.output || other.length !== 2 || other.some(row => row.status !== "succeeded" || !row.output?.project_publication) ||
        !same(owner.state.document.series.delivery, deliveryReference) || !same(owner.operation.outcome.results, [deliveryReference])) return refuse();
    await host.verify(root, output, signal);
    const journal = seriesRunJournalSchema.parse(await host.json(delivery.journal, signal));
    const node = journal.nodes.find(row => row.id === first.node_id);
    if (journal.id !== `series_run_${root.identity_digest.slice(0, 40)}` || journal.project_id !== root.project_id || journal.cancelled ||
        journal.active_media_node !== null || journal.cancelled_episode_ids.length || !same(journal.root, {
          task_id: root.task_id, operation_id: root.operation_id, identity_digest: root.identity_digest, admission_digest: productionDigest(root),
          provider_snapshot_digest: root.provider_snapshot.digest, allowance_owner_id: creationAdmissionAuthorization(root).parent_allowance.owner_id,
        }) || !node || node.task_id !== first.task_id || node.episode_id !== first.episode_id || node.pipeline_id !== "short-drama" ||
        node.status !== "failed" || node.cancel_requested || node.result || node.late_result || node.review || !same(node.plan, journal.plan)) return refuse();
    const child = await entry.originalAdmission(node.task_id);
    if (!child || "kind" in child.request || child.request.pipeline_id !== "short-drama" || child.source.kind !== "series_child" ||
        child.task_id !== node.task_id || child.task_session_id !== node.task_session_id || child.operation_id !== node.operation_id || child.document.id !== node.work_id ||
        child.series_parent?.node_id !== node.id || !same(child.series_parent.plan, node.plan) || !same(child.provider_snapshot, root.provider_snapshot) ||
        !same(await host.authority.resolve(child, signal), root)) return refuse();
    await assertCreationAdmissionNotCancelled(child, entry.journal);
    const [childRun, childRows, childState, runMetadata, childMetadata, workspace, childDocument, currentCheckpoint] = await Promise.all([
      deps.tasks.loadRun(child.task_id), deps.events?.read(child.task_id), entry.sessions.get(child.task_session_id), deps.tasks.loadMetadata(child.task_id),
      deps.metadata.get(child.task_session_id), deps.workspaces.load(child.task_id), entry.sessions.store.getDocument(child.task_session_id, child.document.revision),
      mode === "original" ? undefined : this.options.checkpoints.load(child.task_id),
    ]);
    const stopped = originalOperation(child, childState), failure = quotaStop(child.task_id, childRows ?? [], saved?.failureDigest);
    if (!matchesRun(child, childRun) || !["failed", "interrupted", "running", "completed"].includes(childRun.status) ||
        runMetadata?.task_id !== child.task_id || runMetadata.created_at !== childRun.created_at || !same(runMetadata.input, child.request.input) ||
        childMetadata?.task_session_id !== child.task_session_id || childMetadata.project_id !== root.project_id || childMetadata.output_policy !== "project" ||
        !same(childMetadata.run_task_ids, [child.task_id]) || workspace?.task_id !== child.task_id || workspace.project_id !== root.project_id || workspace.output_policy !== "project" ||
        !same(childDocument, child.document) || stopped.operation.status === "cancelled" || stopped.operation.status === "prepared") return refuse();
    if (mode !== "original") {
      if (!currentCheckpoint || (saved && !same(currentCheckpoint, saved.checkpoint)) ||
          (mode === "inspect" ? childRun.status !== "failed" : childRun.status === "completed") ||
          (childRun.status === "failed" && !matchesStoppedAttempt(childRows ?? [], childRun, failure)) ||
          !["failed", "unknown", "running", "dispatched"].includes(stopped.operation.status) || stopped.state.session.phase !== "working") return refuse();
      const pin = await deps.savedSnapshots?.loadForTask(child.task_id);
      if (!pin || pin.snapshot_id !== child.provider_snapshot!.id || productionDigest(pin) !== child.provider_snapshot!.digest) return refuse();
    }
    const checkpoint = pipelineCheckpointSchema.parse(saved?.checkpoint ?? currentCheckpoint), context = shortDramaContextSchema.parse(checkpoint.context);
    const recipe = context.input, snapshot = context.snapshot;
    if (checkpoint.task_id !== child.task_id || checkpoint.pipeline_id !== child.request.pipeline_id || checkpoint.pipeline_version !== child.request.pipeline_version ||
        checkpoint.completed_stage !== "prepare_production" || checkpoint.next_stage !== "produce_assets" || checkpoint.request_sha256 !== child.input_digest ||
        !same(checkpoint.original_request, child.request) || !same(recipe, child.request.input) || Object.keys(checkpoint.external_task_refs).length ||
        context.task_id !== child.task_id || context.provider_snapshot?.provider_snapshot_id !== child.provider_snapshot!.id ||
        context.provider_snapshot.provider_snapshot_sha256 !== child.provider_snapshot!.id.slice("provider_snapshot_".length) ||
        !snapshot || !context.screenplay || !context.assets || !context.dialogue || !context.storyboards || !context.production_preparation ||
        context.videos || context.composition || context.output || context.verified || !recipe.dialogue_recovery || recipe.shots.length !== 5 ||
        recipe.video.dialogue_route !== "voiceover" || recipe.video.selection.provider_id !== wanProvider || recipe.video.selection.model_id !== wanModel) return refuse();
    const files = new NativeProductionFiles({ ...host.options, task_id: child.task_id, admit: async () => refuse() });
    const stages = new NativeProductionStageStore({ ...host.options, admission: child, originalAdmission: id => entry.originalAdmission(id) });
    if (!same(snapshot, await stages.readSnapshot("snapshot", signal))) return refuse();
    const frozen = productionSnapshotSchema.parse(await files.readJson(snapshot, signal));
    const shotIds = recipe.shots.map(row => row.shot_id);
    if (frozen.dialogue_mode !== "voiceover" || frozen.work.id !== child.document.id || !same(frozen.screenplay, context.screenplay) ||
        !same(frozen.performances.map(row => row.shot_id), shotIds) || !same(frozen.storyboards.map(row => row.shot_id), shotIds)) return refuse();
    const videoStore = new NativeDramaVideoStore({ task_id: child.task_id, artifacts: host.options.artifacts, admitRetention: async () => refuse() });
    const shots = frozen.performances.map(row => {
      const route = row.dialogue_cues.some(cue => frozen.dialogue.some(line => line.utterance_id === cue.utterance_id)) ? "voiceover" : "silent";
      const key = `drama_${productionDigest(["drama-video-v2", { schema_version: 2, task_id: child.task_id, operation_id: child.operation_id, snapshot, shot_id: row.shot_id, route }])}`;
      const base = productionDigest([key, "base"]);
      return { id: row.shot_id, route, key, requestKey: `drama_${base}`, correlation: `correlation_${base.slice(0, 26)}` };
    });
    const [firstShot, stoppedShot, ...unsent] = shots as [typeof shots[number], typeof shots[number], ...typeof shots];
    const childCalls = (owner.operation.provider_calls ?? []).filter(row => row.provider_task_id === child.task_id);
    const videoCalls = childCalls.filter(row => row.capability === "video");
    if (videoCalls.length !== 2 || videoCalls[0]?.status !== "succeeded" || videoCalls[1]?.status !== "failed" ||
        !videoCalls[0].result_ref || !videoCalls[1].result_ref ||
        new Set(childCalls.map(row => row.id)).size !== childCalls.length ||
        childCalls.some(row => row.result_ref?.task_id !== child.task_id || row.provider_snapshot_digest !== child.provider_snapshot!.digest ||
          row.capability !== "video" && (row.status !== "succeeded" || !["image", "speech"].includes(row.capability))) ||
        owner.state.operations.some(row => row.id !== owner.operation.id && row.provider_calls?.some(call => call.provider_task_id === child.task_id)) ||
        stopped.operation.provider_calls?.length && mode === "inspect") return refuse();
    const readRequest = async (shot: typeof firstShot, call: typeof videoCalls[number], index: number) => {
      const retained = videoRequest.parse(await videoStore.read(shot.requestKey, "request", signal)), request = retained.request;
      if (retained.key !== shot.requestKey || request.task_id !== child.task_id || request.correlation_id !== shot.correlation ||
          !same(request.selection, recipe.video.selection) || request.inputs.length !== 1 || request.inputs[0]?.kind !== "first_frame" ||
          request.width !== recipe.output.width || request.height !== recipe.output.height ||
          request.inputs[0].resource.digest !== frozen.storyboards[index]?.media.digest ||
          call.id !== `provider_${productionDigest({ task_id: child.task_id, capability: "video", correlation_id: shot.correlation }).slice(0, 48)}` ||
          call.request_digest !== productionDigest(request) || call.provider_snapshot_digest !== child.provider_snapshot!.digest || call.result_ref?.task_id !== child.task_id) return refuse();
      return request;
    };
    const [firstRequest, stoppedRequest] = await Promise.all([readRequest(firstShot, videoCalls[0], 0), readRequest(stoppedShot, videoCalls[1], 1)]);
    const firstResult = videoResult.parse(await videoStore.read(firstShot.requestKey, "raw-result", signal));
    const firstReceipt = dramaVideoReceiptSchema.parse(await videoStore.read(firstShot.key, "result", signal));
    if (firstReceipt.id !== firstShot.key || firstReceipt.operation_id !== child.operation_id || firstReceipt.task_id !== child.task_id ||
        firstReceipt.shot_id !== firstShot.id || firstReceipt.route !== firstShot.route || !same(firstReceipt.snapshot, snapshot) || firstReceipt.fallback ||
        !same(firstReceipt.storyboard, frozen.storyboards[0]?.media) || !same(firstReceipt.output, firstResult.artifact) || !exactSourceRangeFits(firstReceipt.timing, firstReceipt.range) ||
        firstReceipt.range.duration_frames !== recipe.shots[0]?.duration_frames || !same(firstReceipt.range.fps, recipe.output.fps) ||
        !same(firstReceipt.requests, [{ key: firstShot.requestKey, kind: "direct", request_digest: videoCalls[0].request_digest, receipt: firstResult.receipt }])) return refuse();
    await authenticateDramaVideoGeneration({ operation_id: child.operation_id, call_id: firstShot.requestKey, request: firstRequest,
      artifact: firstResult.artifact, execution: { kind: "generated" }, value: await files.readJson(firstResult.receipt, signal),
      authenticate: () => readCreationProducedProviderResult({ parent: child, accounting_owner: root, state: owner.state,
        request: firstRequest, capability: "video", artifact: firstResult.artifact, resources: host.options.resources }, signal),
    }, signal);
    if (mode === "original") await files.resolveRecord(firstResult.artifact, signal, 512 * 1024 * 1024);
    else await files.readArtifact(firstResult.artifact, signal, 512 * 1024 * 1024);
    const quota = quotaReceipt.parse(await files.readJson(videoCalls[1].result_ref, signal)), rejected = quota.rejection;
    if (quota.call_id !== videoCalls[1].id || quota.provider_task_id !== child.task_id || quota.provider_snapshot_digest !== child.provider_snapshot!.digest ||
        quota.request_digest !== videoCalls[1].request_digest || rejected.request_digest !== quota.request_digest || rejected.task_id !== child.task_id ||
        rejected.correlation_id !== stoppedRequest.correlation_id || rejected.profile_id !== stoppedRequest.selection.profile_id ||
        rejected.adapter.id !== wanProvider || rejected.adapter.version !== "1.0.0") return refuse();
    if (mode === "inspect") {
      const absent = await Promise.all([videoStore.read(stoppedShot.requestKey, "raw-result", signal), videoStore.read(stoppedShot.key, "result", signal),
        ...unsent.flatMap(shot => [videoStore.read(shot.requestKey, "request", signal), videoStore.read(shot.requestKey, "raw-result", signal), videoStore.read(shot.key, "result", signal)])]);
      if (absent.some(row => row !== undefined)) return refuse();
      if (!deps.productionPhase) return refuse();
      await deps.productionPhase.verify(child, stopped.state, "recovery", signal);
    }
    const [, second, third, fourth, fifth] = shotIds;
    if (!second || !third || !fourth || !fifth) return refuse();
    const body = { root, child, checkpoint, snapshot, shotIds: [second, third, fourth, fifth] as const, delivery, deliveryReference, failureDigest: failure.failureDigest };
    const identityDigest = productionDigest({ ...body, firstReceipt, videoCalls, rootTerminal: terminal, rootOperation: owner.operation });
    signal.throwIfAborted();
    return { ...body, identityDigest };
  }
}
