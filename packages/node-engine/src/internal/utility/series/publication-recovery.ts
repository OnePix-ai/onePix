import {z} from "zod";
import {creationAdmissionAuthorization,creationAdmissionIdentity,type CreationAdmissionV2} from "@onepix/agent-contracts";
import {checkCreationCommitAdmission,CreationOperationService,producerCheckpointCaptureSchema,
  type ArtifactStore,type DefaultTaskCoordinator} from "@onepix/application";
import type {TaskEventRecordV1,TaskRunV1} from "@onepix/domain";
import {shortDramaContextSchema,shortDramaPipelineInputSchema,type ShortDramaPipelineOutputV1} from "@onepix/pipelines";
import type {FileProducerCheckpointStore,ProjectOutputIntentRecordV1,ProjectOutputIntentStore,TaskResourceStore} from "@onepix/persistence";
import {canonicalNativeManifestSha256} from "../../native-fs-guard/protocol.js";
import type {DesktopPipelineRunCompositionPort} from "../composition/full-pipeline-port.js";
import type {ProjectOutputPublisher} from "../project-output-publisher.js";
import {assertDramaDeliveryPublication,dramaFinalRecordSchema} from "../short-drama/delivery.js";
import {NativeProductionFiles,productionBytesDigest,productionDigest} from "../short-drama/files.js";
import {NativeProductionStageStore} from "../short-drama/records.js";
import type {StandardArtifactManifestRegistry} from "../standard/media-service.js";
import {assertCreationAdmissionNotCancelled} from "../task-session/creation-cancellation.js";
import type {DesktopCreationEntry} from "../task-session/creation-entry.js";
import {readSeriesNativePublication} from "./native-publication.js";

interface Options {
  entry(): DesktopCreationEntry;
  assertReserved(admission: CreationAdmissionV2, signal: AbortSignal): Promise<CreationAdmissionV2 | undefined>;
  captures: Pick<FileProducerCheckpointStore, "getFinal">;
  artifacts: ArtifactStore;
  resources: TaskResourceStore;
  manifest: StandardArtifactManifestRegistry;
  composition(): Pick<DesktopPipelineRunCompositionPort, "readProjectReconciliationPublication">;
  intents: Pick<ProjectOutputIntentStore, "load">;
  publisher: Pick<ProjectOutputPublisher, "reconcileOriginal">;
  complete: DefaultTaskCoordinator["completeRetainedPublication"];
}

const same = (a: unknown, b: unknown) => productionDigest(a) === productionDigest(b);
const providerResult = z.object({schema_version:z.literal(1),kind:z.literal("creation-provider-result"),call_id:z.string(),
  request_digest:z.string(),provider_task_id:z.string(),provider_snapshot_digest:z.string(),output:z.json()}).strict();
const compositionOwner = z.object({owner_id:z.string().min(1).max(256)}).passthrough();
const fail = (): never => { throw Error("series_episode_publication_recovery_refused"); };

/** Reconciles one original local project publication. It has no runner or provider dispatch port. */
export class NativeSeriesPublicationRecovery {
  constructor(private readonly options: Options) {}

  async recover(admission: CreationAdmissionV2, signal: AbortSignal): Promise<boolean> {
    signal.throwIfAborted();
    if (admission.source.kind !== "series_child" || !admission.series_parent || admission.scope !== "project" ||
        !admission.project_id || "kind" in admission.request || admission.request.pipeline_id !== "short-drama" ||
        !shortDramaPipelineInputSchema.parse(admission.request.input).dialogue_recovery) return false;
    const {task_id} = admission, entry = this.options.entry();
    const run = await entry.dependencies.tasks.loadRun(task_id);
    if (!run || (run.status !== "completed" && (run.status !== "failed" || run.error?.code !== "WORKFLOW_FAILED" || run.error.retryable))) return false;
    const intent = await this.options.intents.load(task_id);
    const root = await this.options.assertReserved(admission, signal);
    if (!intent || !root) return false;
    if (intent.task_id !== task_id || intent.output_owner_task_id !== task_id || intent.project_id !== admission.project_id) fail();
    const owner = entry.recoveryAdmission();
    if (!owner) return fail();
    await checkCreationCommitAdmission(owner);
    const initial = await this.current(admission, root, run, signal);
    const output = await this.finalOutput(admission, run, signal);
    const events = await entry.dependencies.events?.read(task_id);
    this.verifyCompletionHistory(run, output, events ?? []);
    await this.verifyLocalManifest(intent, signal);
    for (const call of initial.calls) {
      const result = providerResult.parse(await this.files(admission).readJson(call.result_ref!, signal));
      if (result.call_id !== call.id || result.provider_task_id !== task_id || result.request_digest !== call.request_digest ||
          result.provider_snapshot_digest !== call.provider_snapshot_digest) fail();
    }

    let state = initial.state;
    const verify = async () => {
      await checkCreationCommitAdmission(owner);
      const current = await this.current(admission, root, run, signal);
      if (!same(current.state, state) || !same(current.calls, initial.calls)) fail();
      await checkCreationCommitAdmission(owner);
    };
    await verify();
    await this.options.publisher.reconcileOriginal(intent, verify);
    await readSeriesNativePublication({task_id, artifacts:this.options.artifacts, intents:this.options.intents});
    await verify();

    if (initial.operation.status === "failed" || initial.operation.status === "unknown") {
      const service = new CreationOperationService({admission:owner, store:entry.sessions.store, clock:entry.dependencies.clock,
        authorization:{resolve:async()=>({scope:admission.scope,project_id:admission.project_id!,capabilities:["short-drama"],...creationAdmissionAuthorization(admission)})},
        port:{id:"desktop_pipeline",supports_idempotency_lookup:false,submit:async()=>fail(),lookup:async()=>({status:"unknown"})},
        verifyProviderPhase:async current=>{
          if (!entry.dependencies.productionPhase) return fail();
          return entry.dependencies.productionPhase.verify(admission,current,"recovery",signal);
        },
      });
      const opened = await service.beginNativePipelineRecovery({task_session_id:admission.task_session_id,operation_id:admission.operation_id,provider_task_id:task_id},verify);
      state = {...state,revision:state.revision+1,session:{...state.session,updated_at:opened.updated_at},
        operations:state.operations.map(operation=>operation.id===opened.id?opened:operation)};
      await verify();
    }
    if (run.status !== "completed" || initial.operation.status !== "succeeded") await this.options.complete(run, z.json().parse(output), verify);
    await checkCreationCommitAdmission(owner);
    const settled = await entry.controller.recover(admission.task_session_id,admission.operation_id,owner);
    if (settled.status !== "succeeded") fail();
    return true;
  }

  private async current(admission: CreationAdmissionV2, root: CreationAdmissionV2, run: TaskRunV1, signal: AbortSignal) {
    signal.throwIfAborted();
    const entry = this.options.entry(), parent = admission.series_parent!, taskId = admission.task_id;
    if ("kind" in admission.request || !admission.provider_snapshot || root.task_id===taskId || root.task_session_id===admission.task_session_id ||
        parent.task_id !== root.task_id || parent.operation_id !== root.operation_id ||
        parent.identity_digest !== root.identity_digest || root.project_id !== admission.project_id || root.scope !== admission.scope ||
        !same(root.provider_snapshot, admission.provider_snapshot) || !same(await this.options.assertReserved(admission,signal),root) ||
        !same(await entry.originalAdmission(taskId),admission) || admission.identity_digest !== productionDigest(creationAdmissionIdentity(admission)) ||
        admission.input_digest !== productionDigest(admission.request)) return fail();
    await assertCreationAdmissionNotCancelled(admission,entry.journal);
    const [savedRun,metadata,state,originalDocument,rootState] = await Promise.all([
      entry.dependencies.tasks.loadRun(taskId),entry.dependencies.tasks.loadMetadata(taskId),entry.sessions.get(admission.task_session_id),
      entry.sessions.store.getDocument(admission.task_session_id,admission.document.revision),entry.sessions.get(root.task_session_id),
    ]);
    const operation = state?.operations.find(row=>row.id===admission.operation_id), rootOperation = rootState?.operations.find(row=>row.id===root.operation_id);
    if (!same(savedRun,run) || run.task_id !== taskId || run.pipeline_id !== "short-drama" || run.pipeline_version !== admission.request.pipeline_version ||
        run.origin?.kind !== "creation" || run.origin.operation_id !== admission.operation_id || run.origin.task_session_id !== admission.task_session_id ||
        metadata?.created_at !== run.created_at || !same(metadata.input,admission.request.input) || !state || !same(originalDocument,admission.document) ||
        state.document.id !== admission.document.id || state.session.scope !== admission.scope || state.session.project_id !== admission.project_id ||
        state.session.pending_review || !operation || operation.provider_id !== "desktop_pipeline" || operation.provider_receipt !== taskId ||
        operation.input_digest !== admission.input_digest || operation.capability !== "short-drama" || !operation.dispatched_at || operation.cancel_requested_at ||
        !same(operation.authorization,creationAdmissionAuthorization(admission)) || operation.document_revision !== admission.document.revision ||
        !(run.status === "failed" ? ["failed","unknown","running","dispatched"] : ["running","dispatched","succeeded"]).includes(operation.status) ||
        !rootOperation || !["running","dispatched"].includes(rootOperation.status) || rootOperation.cancel_requested_at ||
        rootOperation.input_digest !== root.input_digest || !same(rootOperation.authorization,creationAdmissionAuthorization(root))) return fail();
    const calls = rootOperation.provider_calls?.filter(call=>call.provider_task_id===taskId) ?? [];
    if (!calls.some(call=>call.capability==="video") || new Set(calls.map(call=>call.id)).size !== calls.length ||
        calls.some(call=>call.status!=="succeeded" || call.result_ref?.task_id!==taskId || call.provider_snapshot_digest!==admission.provider_snapshot!.digest) ||
        rootState?.operations.some(row=>row.id!==rootOperation.id && row.provider_calls?.some(call=>call.provider_task_id===taskId)) ||
        state.operations.some(row=>row.provider_calls?.length)) return fail();
    signal.throwIfAborted();
    return {state,operation,calls};
  }

  private files(admission: CreationAdmissionV2) {
    return new NativeProductionFiles({...this.options,task_id:admission.task_id,admit:async()=>fail()});
  }

  private async finalOutput(admission: CreationAdmissionV2, run: TaskRunV1, signal: AbortSignal) {
    const options = this.options, taskId = admission.task_id, entry = options.entry();
    const capture = producerCheckpointCaptureSchema.parse(await options.captures.getFinal(taskId));
    const {producer,checkpoint} = capture, context = shortDramaContextSchema.parse(checkpoint.context);
    if (capture.checkpoint_digest !== productionDigest(checkpoint) || producer.task_id !== taskId || producer.pipeline_id !== "short-drama" ||
        producer.pipeline_version !== run.pipeline_version || producer.operation_id !== admission.operation_id || producer.task_session_id !== admission.task_session_id ||
        producer.run_created_at !== run.created_at || producer.admission_digest !== productionDigest(admission) || producer.identity_digest !== admission.identity_digest ||
        producer.input_digest !== admission.input_digest || !same(producer.scope,{kind:"project",project_id:admission.project_id}) ||
        checkpoint.completed_stage !== "finalize" || checkpoint.next_stage !== null || Object.keys(checkpoint.external_task_refs).length ||
        !same(checkpoint.original_request,admission.request) || "kind" in admission.request || !same(checkpoint.context.input,admission.request.input) ||
        !admission.provider_snapshot || !same(context.provider_snapshot,{provider_snapshot_id:admission.provider_snapshot.id,
          provider_snapshot_sha256:admission.provider_snapshot.id.slice("provider_snapshot_".length)}) || !context.verified) return fail();
    const stages = new NativeProductionStageStore({...options,admission,originalAdmission:id=>entry.originalAdmission(id)});
    const final = dramaFinalRecordSchema.parse(await stages.read("final",signal)), {output} = final;
    if (!same(context.output,output) || !same(context.composition,final.composition) || !same(context.snapshot,output.snapshot) ||
        !same(context.inventory,output.inventory)) return fail();
    const files = this.files(admission), original = compositionOwner.parse(await files.readJson(final.composition,signal));
    const {publication} = await options.composition().readProjectReconciliationPublication(admission,run,original.owner_id,signal);
    assertDramaDeliveryPublication(output,publication);
    const verifyRow = (operation: "final" | "thumbnail", media: typeof publication.video | typeof publication.thumbnail, receipt: typeof output.publication) => {
      const rows = output.inventory.filter(row=>row.operation===operation);
      if (rows.length!==1 || !same(rows[0]!.artifact,media.artifact) || rows[0]!.path!==media.record.path ||
          rows[0]!.size_bytes!==media.record.size || !same(rows[0]!.generation_receipt,receipt)) fail();
    };
    verifyRow("final",publication.video,publication.receipt_ref);
    verifyRow("thumbnail",publication.thumbnail,publication.thumbnail.receipt_ref);
    await files.readJson(output.assessment,signal);
    return output;
  }

  private verifyCompletionHistory(run: TaskRunV1, output: ShortDramaPipelineOutputV1, events: readonly TaskEventRecordV1[]) {
    const original = events.filter(row=>row.task_id===run.task_id), pipeline = original.filter(row=>row.kind==="pipeline");
    const last = pipeline.at(-1), completed = last?.event.type==="pipeline.completed" ? last : undefined;
    const failure = completed ? pipeline.at(-2) : last;
    const finalized = failure && original.findLast(row=>row.journal_sequence<failure.journal_sequence&&row.kind==="pipeline");
    if (failure?.event.type!=="pipeline.failed" || failure.event.error.code!=="WORKFLOW_FAILED" || failure.event.error.retryable ||
        run.status==="failed" && !same(run.error,failure.event.error) || run.status==="completed" && !completed ||
        completed && (completed.event.type!=="pipeline.completed" || !same(completed.event.output,output)) ||
        finalized?.kind!=="pipeline" || finalized.event.type!=="stage.completed" || finalized.event.stage!=="finalize" ||
        !original.some(row=>row.kind==="trace" && row.event.name==="pipeline.completed" && row.event.attributes?.task_id===run.task_id &&
          row.journal_sequence>finalized.journal_sequence && row.journal_sequence<failure.journal_sequence)) fail();
  }

  private async verifyLocalManifest(intent: ProjectOutputIntentRecordV1, signal: AbortSignal) {
    const {artifacts} = this.options, taskId = intent.task_id;
    const rows = [...await artifacts.list(taskId)].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
    if (rows.length!==intent.artifact_count || rows.some(row=>row.task_id!==taskId) || rows.reduce((n,row)=>n+row.size,0)!==intent.total_bytes ||
        canonicalNativeManifestSha256(rows.map((row,index)=>({index,relative_path:row.path,byte_count:row.size,sha256:row.sha256})))!==intent.manifest_sha256) fail();
    for (const row of rows) {
      signal.throwIfAborted();
      const bytes = artifacts.getVerified ? await artifacts.getVerified(row) : await artifacts.get(taskId,row.path);
      if (!bytes || bytes.length!==row.size || productionBytesDigest(bytes)!==row.sha256) fail();
    }
  }
}
