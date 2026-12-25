import { frameCutInputSchema, frameCutPlan } from "@onepix/application";
import { creationCompositionInputSchema, frameCutOutputSchema } from "@onepix/pipelines/creation-composition";
import { directVideoOutput } from "./direct-video-output.js";
import {currentCreationIntent} from "./creation-intent.js";
import {cancelledLocalComposition} from "./cancelled-pipeline-recovery.js";
import {terminalArkImageSelection} from "./creation-terminal-image-failure.js";
import {isProvenStandardRateLimit,isTerminalDashScopeVideoFailure} from "./creation-terminal-video-failure.js";
import {readTerminalSeriesScriptFailure, seriesScriptConfigurationFailure} from "./creation-terminal-series-script-failure.js";
import {capabilitySelectionSchema,shortDramaPipelineInputSchema} from "@onepix/application";
import {creationRuntimeFailureDiagnostic,type CreationRuntimeFailureDiagnostic,type CreationRuntimeDirectFailureFacts} from "./creation-runtime-diagnostic.js";
import {requiresCreationContinuityAnalysis} from "./creation-continuity-analysis-readiness.js";
import { matchesRetainedAudioDelta } from "./creation-live-stage.js";
import { isStoppedCompositionRun } from "../composition/pipeline.js";
import {safeVideoProviderRejection} from "../provider/dashscope-video-failure.js";
import { requireVideoCreationDocument } from "@onepix/domain";
import type {NativeExecutionOwnership} from "../../../execution-ownership.js";
import { canAdvanceCreationStage, creationAuthorizationSchema, type CreationAuthorizationV1 } from "@onepix/domain";
import {assertCreationBatchChildRequest} from "./creation-batch-proof.js";
import {assertCreationAdmissionNotCancelled} from "./creation-cancellation.js";
import { ONE_CLICK_PROVIDER_CALL_LIMIT } from "./creation-one-click-budget.js";
import { creationAdmissionIdentity, creationAdmissionAuthorization, creationJournalEventSchema } from "@onepix/agent-contracts";
import { FileWorkspaceOwnerStore } from "@onepix/persistence";
import { creationStyleBindings, creationStyleBindingsFromIntent, rebindCreationStyles, requireResolvedCreationSelections, type CreationResourceBoundary, type CreationResolvedResources } from "./creation-resources.js";
import { creationAppliedResourceProof } from "@onepix/agent-contracts";
import type { DesktopCompletedCompositionPublication } from "../composition/completed-publication.js";
import { creationCompositionOutputSchema, isCreationCompositionPipeline } from "@onepix/pipelines/creation-composition";
import {createShortDramaDefinition,shortDramaContextSchema,standardContextSchema} from "@onepix/pipelines";
import {legacyOpenAiImageMultipartFailure,verifyCreationProviderLocalUnsent,verifyCreationProviderRetryableRejection,type CreationLocalUnsentResolver} from "./creation-provider-local-unsent.js";
import { canonicalJson } from "@onepix/agent-planning";
import { adoptCompletedMedia, completedCreationArtifacts, adoptCompletedVideo, completedCreationVideo, completedCreationTranscription } from "./creation-output.js";
import { createHash } from "node:crypto";
import { CreationController } from "@onepix/agent-execution";
import { approvedTaskId } from "./creation-plan-entry.js";
import { checkCreationCommitAdmission, assertCreationProposal, canonicalCreationValue, standardInputSchema, CreationOperationService, CreationSessionError, CreationSessionService, type TaskSessionStore, type TaskStore, type ArtifactStore, type EventJournalPort, type CheckpointStore } from "@onepix/application";
import { FileCreationPlanningStore, FileCreationInitializationStore, FileCreationAdmissionStore, FileCreationJournalStore, FileCreationSessionStore, type TaskWorkspaceStore } from "@onepix/persistence";
import { creationDocumentSchema, pipelineRequestSchema, taskSessionIdSchema, taskSessionSchema, resourceRefSchema, resourceRevisionRefSchema, type ResourceRevisionRef, type ResourceRef, type ArtifactRef, type ProviderInvocationScope, type TaskId, type TaskSessionId, type PipelineRequestV1, type TaskWorkspaceRecordV1, type TaskSessionV1 } from "@onepix/domain";
import { defaultCreationLocalToolPolicy, creationPlanInputSchema, matchesCreationAdmissionJournal, type CreationPlanningAttemptV2, type CreationAdmissionV2, type CreationInitializationV2, type CreationIntentGrantV2, type CreationPlanInput } from "@onepix/agent-contracts";
import type { ProviderConfigSnapshot } from "@onepix/model-ports";
import type {TaskSessionDetailViewV1} from "@onepix/contracts";
import type { captureCreationAnalysisProviderSnapshot } from "./creation-analysis-authority.js";
import type { DefaultTaskCoordinator } from "@onepix/application";
import type { OwnedTaskCoordinator } from "../../../owned-task-coordinator.js";
const originalDigest = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const hash = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
type CreationCallOwner = CreationInitializationV2 | CreationIntentGrantV2 | CreationAdmissionV2;
export interface DesktopCreationEntryDependencies {
  withSeriesIteration?<T>(id:TaskSessionId,signal:AbortSignal,run:(active:AbortSignal)=>Promise<T>):Promise<T>;
  withSeriesEpisodeIteration?<T>(parentId:TaskSessionId,seriesId:string,nodeId:string,signal:AbortSignal,run:(active:AbortSignal)=>Promise<T>):Promise<T>;
  seriesIterationBaselines?: Pick<import("../series/iteration-baseline.js").NativeSeriesIterationBaseline, "read">;
  recordFailure?:(record:CreationRuntimeFailureDiagnostic)=>void;
  fileReferences?:{materialize(sessionId:string,reference:import("@onepix/domain").TaskAgentFileReference,signal:AbortSignal):Promise<import("@onepix/agent-contracts").CreationFileContext>};
  ownership?:Pick<NativeExecutionOwnership,"withTask"|"withSession"|"withTaskControl"|"withSessionControl"|"untilAccepted"|"retain"|"admission">;
  root: string;
  cancelledResearchLookup?:import("./cancelled-research-recovery.js").CancelledResearchLookup;
  seriesRecovery?: Pick<import("../series/recovery-owner.js").NativeSeriesRecovery, "prepare">;
  series?:{authorizeRead?(root:CreationAdmissionV2,signal:AbortSignal):Promise<void>;canReusePriorScripts?(root:CreationAdmissionV2,signal:AbortSignal):Promise<boolean>;resumeSupplement?(root:CreationAdmissionV2,signal:AbortSignal):Promise<boolean>;resumeEpisodes?(root:CreationAdmissionV2,signal:AbortSignal,resume:()=>Promise<void>):Promise<void>;resumeRoot?(root:CreationAdmissionV2,signal:AbortSignal):Promise<void>;prepare(rootTaskId:string,plan:ResourceRef,nodeId:string,signal:AbortSignal):Promise<{root:CreationAdmissionV2;series_id:string;input:import("@onepix/agent-contracts").CreationDirectInput;policy:import("@onepix/domain").ExecutionPolicyV1;initialize(signal:AbortSignal):Promise<void>}>;verify(admission:CreationAdmissionV2,signal:AbortSignal):Promise<CreationAdmissionV2>};
  analysis?: {
    source?(taskSessionId:string,artifact:import("@onepix/domain").ArtifactRef,signal:AbortSignal):Promise<import("@onepix/application").CreationProductionAnalysisSource|undefined>;
    verifySource?(admission:CreationAdmissionV2,source:import("@onepix/application").CreationProductionAnalysisSource,signal:AbortSignal,mode:"current"|"historical"):Promise<{source:import("@onepix/application").CreationProductionAnalysisSource;bytes:Uint8Array;mediaType:string}>;
    verify(admission:CreationAdmissionV2,output:unknown):Promise<import("@onepix/application").CreationAssetAnalysisEvidence>};
  seriesAssessments?:Pick<import("../series/assessments.js").NativeSeriesAssessments,"record"|"current">;
  assessments?:Pick<import("../short-drama/assessments.js").NativeProductionAssessments,"record"|"current">;
  productionView?:{read(id:string,signal:AbortSignal):Promise<import("@onepix/contracts").ProductionWorkViewV1|undefined>;verifyPreview(id:string,revision:number,artifact:ArtifactRef,signal:AbortSignal):Promise<boolean>};
  production?:{singleAcceptance?(admission:CreationAdmissionV2,signal:AbortSignal):Promise<void>;verifySeries?(admission:CreationAdmissionV2,output:unknown,signal:AbortSignal):Promise<import("@onepix/domain").CreationDocumentV2>;verifyDrama?(admission:CreationAdmissionV2,output:unknown,signal:AbortSignal):Promise<unknown>;verifyAsset(admission:CreationAdmissionV2,output:unknown,signal:AbortSignal):Promise<import("@onepix/domain").CreationDocumentV2>};
  analysisSnapshot?: (
    options: Parameters<typeof captureCreationAnalysisProviderSnapshot>[1],
  ) => Promise<ReturnType<typeof captureCreationAnalysisProviderSnapshot> | undefined>;
  sourceTasksRoot?: string;
  clock: {
    now(): Date;
  };
  metadata: TaskSessionStore;
  workspaces: Pick<TaskWorkspaceStore, "load"> & Partial<Pick<TaskWorkspaceStore, "create">>;
  tasks: Pick<TaskStore, "loadRun" | "loadMetadata"> & Partial<Pick<import("@onepix/persistence").FsTaskStore,"isUnstartedApprovedWorkspace">>;
  artifacts: Pick<ArtifactStore, "list" | "get">;
  approved?: {
    submit(admission: CreationAdmissionV2): Promise<unknown>;
    lookup(admission: CreationAdmissionV2): Promise<unknown>;
    cancel(admission: CreationAdmissionV2): Promise<unknown>;
    isPreparingApproval?(taskSessionId: string): boolean;
    verifyResume?(admission: CreationAdmissionV2): Promise<void>;
    replayUnsubmitted?(admission: CreationAdmissionV2, signal: AbortSignal): Promise<boolean>;
    revalidateUnstarted?(admission: CreationAdmissionV2,signal:AbortSignal): Promise<void>;
    resume?(admission: CreationAdmissionV2): Promise<void>;
  };
  events?: Pick<EventJournalPort, "read">;
  checkpoints?: Pick<CheckpointStore, "load">;
  composition?: Pick<DesktopCompletedCompositionPublication, "verify">;
  finalizedComposition?: {
    verify: DesktopCompletedCompositionPublication["verifyStoppedPublication"];
    replay(checkpoint: import("@onepix/domain").PipelineCheckpointV1): Promise<void>;
  };
  productionPhase?: {verifyVoice?(admission:CreationAdmissionV2,state:import("@onepix/application").CreationStateV2,input:Parameters<import("../task-resource-usage.js").TaskProviderAccounting["run"]>[0],signal:AbortSignal):Promise<void>;verify(admission:CreationAdmissionV2,state:import("@onepix/application").CreationStateV2,mode:"live"|"terminal"|"recovery",signal:AbortSignal):Promise<import("@onepix/application").ProductionPlan>};
  providerRecovery?: {resumeOwner(admission:CreationAdmissionV2,signal:AbortSignal):Promise<void>};
  recoverVideoPublication?:(taskId:TaskId,sessionId:string,signal:AbortSignal)=>Promise<void>;
  localProductionRecovery?: {resumeOwner(admission:CreationAdmissionV2,signal:AbortSignal):Promise<void>;isLocalOnly(admission:CreationAdmissionV2,signal:AbortSignal):Promise<boolean>};
  producerStageResume?: (sessionId:import("@onepix/domain").TaskSessionId,state:import("@onepix/application").CreationStateV2,signal:AbortSignal)=>Promise<void>;
  phaseResume?: (sessionId:import("@onepix/domain").TaskSessionId,state:import("@onepix/application").CreationStateV2,signal:AbortSignal)=>Promise<void>;
  phaseFeedbackReconcile?: (sessionId:import("@onepix/domain").TaskSessionId,signal:AbortSignal)=>Promise<boolean>;
  phasePreview?: (sessionId:import("@onepix/domain").TaskSessionId,revision:number,artifact:ArtifactRef,signal:AbortSignal)=>Promise<boolean>;
  quality?:Pick<import("../composition/creation-quality.js").DesktopCreationQuality,"completed"|"current">&Partial<Pick<import("../composition/creation-quality.js").DesktopCreationQuality,"analysisSource"|"verifyAnalysisSource"|"publishAnalysis">>;
  completedWork?: (taskId:TaskId, signal:AbortSignal)=>Promise<import("@onepix/domain").CreationDocumentV2>;
  compositionPreparation?: import("../composition/preparation.js").DesktopCompositionPreparation;
  productionRequests?: Pick<import("../short-drama/request-owner.js").NativeProductionRequestOwner, "legacyImageEditRequest"> &
    Partial<Pick<import("../short-drama/request-owner.js").NativeProductionRequestOwner, "imageRequestForRecovery"|"pendingAssetImage">>;
  inputs?: {
    verify(ref: ResourceRef): Promise<void>;
    resolve?: CreationLocalUnsentResolver;
    retain?(taskId: TaskId, value: unknown): Promise<ResourceRef>;
  };
  resources?: {
    readonly signal?:AbortSignal;
    specialistMethod?(access:import("@onepix/application").ResourceAccessContext,signal:AbortSignal,options:{id:string;selections:import("@onepix/domain").TaskSourceSelections;stage:import("@onepix/domain").CreationStage}):Promise<import("@onepix/agent-contracts").CreationAppliedResourceV1|undefined>;
    managedDirectory?(task:TaskSessionV1,signal:AbortSignal,request?:Omit<import("../resources/creation-resource-discovery.js").CreationManagedDiscoveryOptions,"assets"|"assetScopes"|"selections">):Promise<import("@onepix/agent-contracts").CreationManagedResourceDirectory>;
    directory?(scope:import("@onepix/domain").ResourceScope,signal:AbortSignal):Promise<import("@onepix/domain").ResourceCatalogPage>;
    validateBindings?(metadata:TaskSessionV1,from:import("@onepix/domain").CreationDocumentV2,proposed:import("@onepix/domain").CreationDocumentV2,signal:AbortSignal):Promise<void>;
    observe?(metadata:TaskSessionV1,signal?:AbortSignal,requestedStyle?:ResourceRevisionRef,document?:import("@onepix/domain").CreationDocumentV2):Promise<import("@onepix/agent-contracts").CreationResourceSelectionIntent>;
    recheck?(metadata:TaskSessionV1,boundary:CreationResourceBoundary):Promise<void>;
    resolve(metadata: TaskSessionV1, boundary?: CreationResourceBoundary): Promise<CreationResolvedResources>;
  };
  kernel: Pick<DefaultTaskCoordinator, "startWithAcceptance" | "cancel"> & Partial<Pick<OwnedTaskCoordinator, "resume" | "interruptAbandoned">>;
  savedSnapshots?: {
    loadForTask(id: TaskId): Promise<ProviderConfigSnapshot | undefined>;
  };
  snapshots: {
    retainForTasks(ids: readonly TaskId[], scope?: ProviderInvocationScope, options?: {
      recoverySnapshot?: unknown;
    }): Promise<{
      snapshot?: ProviderConfigSnapshot;
      activate(): Promise<void>;
      release(options?: {
        preserveSnapshots?: boolean;
      }): Promise<void>;
    }>;
  };
}
/** Desktop owner of the existing direct facade; the raw coordinator remains an internal kernel port. */
export class DesktopCreationEntry {
  readonly sessions: CreationSessionService;
  readonly admissions: FileCreationAdmissionStore;
  readonly controller: CreationController;
  readonly journal: FileCreationJournalStore;
  readonly initializations: FileCreationInitializationStore;
  readonly planning: FileCreationPlanningStore;
  readonly #batchPins = new WeakMap<object, {
    tasks: ReadonlySet<TaskId>;
    snapshot: ProviderConfigSnapshot | undefined;
    scope: ProviderInvocationScope;
    batchId?: TaskId;
    budgetContext?:{task_session_id:string;creation_authorization?:CreationAuthorizationV1};
  }>();
  readonly #dispatchScopes = new Map<TaskId, ProviderInvocationScope>();
  readonly #ownedPins = new Set<TaskId>();
  readonly #cancelled = new Set<TaskId>();
  readonly #approvedPins = new Map<TaskId, Awaited<ReturnType<DesktopCreationEntryDependencies["snapshots"]["retainForTasks"]>>>();
  readonly #completion = new Map<TaskId, Promise<void>>();
  readonly dependencies: DesktopCreationEntryDependencies;
  constructor(dependencies: DesktopCreationEntryDependencies) {
    this.dependencies = dependencies;
    const d = dependencies;
    this.sessions = new CreationSessionService({
      store: new FileCreationSessionStore(d.root, d.ownership ? () => d.ownership!.admission() : undefined),
      clock: d.clock
    });
    this.admissions = new FileCreationAdmissionStore(d.root);
    this.journal = new FileCreationJournalStore(d.root);
    this.initializations = new FileCreationInitializationStore(d.root);
    this.planning = new FileCreationPlanningStore(d.root);
    this.controller = new CreationController({
      sessions: this.sessions,
      admissions: this.admissions,
      journal: this.journal,
      initializations: this.initializations,
      clock: d.clock,
      preparation:{prepare:async admission=>{
        if(await this.cancelled(admission))throw Error("creation_cancelled_before_preparation");
        const signal=d.resources?.signal??new AbortController().signal;
        if(admission.series_parent){if(!d.series)throw Error("series_child_native_authority_required");const root=await d.series.verify(admission,signal),metadata=await d.metadata.get(root.task_session_id);if(!metadata)throw Error("series_root_metadata_missing");const check=async()=>{await d.series!.verify(admission,signal);await d.resources?.recheck?.(metadata,{admissionOperationId:root.operation_id,signal});};await check();return check;}
        const metadata=await d.metadata.get(admission.task_session_id),state=await this.sessions.get(admission.task_session_id);
        if(!metadata||!state)throw Error("creation_preparation_original_missing");
        const resolved=await d.resources?.resolve(metadata,{purpose:"selection",original:state.session,stage:state.session.current_stage,boundResources:admission.document.resource_bindings,...(admission.document.style_selection?{boundStyleSelection:admission.document.style_selection}:{}),admissionOperationId:admission.operation_id,signal});
        const admittedStyles=admission.document.resource_bindings.filter(binding=>binding.ref.kind==="style");
        if(originalDigest(creationStyleBindings(resolved?.pages??[],resolved?.stylePins,resolved?.styleRoot))!==originalDigest(admittedStyles))throw Error("creation_preparation_binding_mismatch");
        const check=async()=>{signal.throwIfAborted();if(await this.cancelled(admission))throw Error("creation_cancelled_before_dispatch");await d.resources?.recheck?.(metadata,{admissionOperationId:admission.operation_id,signal});signal.throwIfAborted();if(await this.cancelled(admission))throw Error("creation_cancelled_before_dispatch");};
        await check();return check;
      }},
      adoption: {
        requiresContinuityAnalysis:async(admission,document)=>{
          if(!this.controller.dependencies.runners||!d.analysis||!d.quality?.analysisSource||!d.quality.publishAnalysis)return false;
          if(await this.isLocalProductionRecovery(admission))return false;
          if((await d.metadata.get(admission.task_session_id))?.kind!=="agent")return false;
          const cursor=(await this.journal.readHead(admission.task_session_id))?.continuation;
          if(!cursor||cursor.active_request||cursor.active_compaction||cursor.unknown_compaction||cursor.phase_feedback||cursor.conversation||cursor.model_call_limit!==null&&cursor.model_call_limit-cursor.model_calls<3||cursor.tool_call_limit!==null&&cursor.tool_call_limit-cursor.tool_calls<1)return false;
          if(cursor.execution_time&&cursor.execution_time.policy.max_active_ms!==null&&cursor.execution_time.charged_ms>=cursor.execution_time.policy.max_active_ms)return false;
          if(admission.source.kind==="stage"?(cursor.status!=="active"||cursor.continuation_id!==admission.source.continuation_id):(cursor.status!=="yielded"||cursor.active_action||cursor.active_decision))return false;
          const state=await this.sessions.get(admission.task_session_id);
          if(!state||!requiresCreationContinuityAnalysis(admission,document,state))return false;
          try{
            const output=await this.completedVideo(admission);
            if(!output||output.ref.task_id!==admission.task_id||!document.artifacts.some(item=>typeof item.content!=="string"&&originalDigest(item.content)===originalDigest(output.ref)))return false;
            const record=(await d.artifacts.list(admission.task_id)).find(item=>item.task_id===output.ref.task_id&&item.kind===output.ref.kind&&item.sha256===output.ref.digest);
            return record!==undefined&&record.size<=admission.analysis_scope!.limits.max_source_bytes;
          }catch{return false;}
        },
        published:async admission=>{
          if (this.isFrameCut(admission)) return;
          if (!("kind" in admission.request) && admission.request.pipeline_id === "short-drama" &&
              shortDramaPipelineInputSchema.parse(admission.request.input).retained_export) return;
          await d.quality?.completed(admission,d.resources?.signal??new AbortController().signal);
        },
        isFinalOutput: async admission => (await this.completedComposition(admission))?.variant.purpose === "export",
        verifyPhase: async (admission, operation, state) => {
          if (!d.productionPhase || operation.id !== admission.operation_id) throw Error("creation_terminal_phase_authority_unavailable");
          return d.productionPhase.verify(admission, state, "terminal", d.resources?.signal ?? new AbortController().signal);
        },
        resolve: async (admission, _operation, phase) => {
          if (!("kind" in admission.request) && admission.request.pipeline_id === "asset.analysis") {if(!await this.completedAnalysis(admission))throw Error("creation_analysis_output_unavailable");return undefined;}
          if (!("kind" in admission.request) && admission.request.pipeline_id === "audio-transcription") {
            if (!(await this.completedTranscription(admission))) throw Error("creation_transcription_output_unavailable");
            return undefined;
          }
          if (!("kind" in admission.request) && admission.request.pipeline_id === "series-production") {const completed=await this.completedSeries(admission);if(!completed)throw Error("series_final_output_unavailable");return completed.document;}
          if (!("kind" in admission.request) && admission.request.pipeline_id === "asset-preparation") {const completed=await this.completedAsset(admission);if(!completed)throw Error("creation_asset_output_unavailable");return completed.document;}
          const output = await this.completedVideo(admission);
          if (!output) throw Error("creation_final_output_unavailable");
          if (output.stage_preview) return undefined;
          let original = admission.document;
          if (phase) {
            if (!d.completedWork) throw Error("creation_completed_phase_work_unavailable");
            const completed = await d.completedWork(admission.task_id, d.resources?.signal ?? new AbortController().signal);
            assertCreationProposal(phase.document, completed);
            // The kernel's completed work already owns the next revision. Adding the
            // authenticated final artifact adopts that same revision in this CAS.
            original = {...completed, revision: phase.work.revision};
          }
          const document = adoptCompletedVideo(requireVideoCreationDocument(original), output.ref, output.probe);
          return admission.source.kind === "stage" ? adoptCompletedMedia(document, await this.completedArtifacts(admission) ?? []) : document;
        }
      },
      kernel: {
        id: "desktop_pipeline",
        submit: async admission => {
          if (await this.cancelled(admission)) return {
            status: "cancelled"
          };
          if (admission.source.kind === "approved_plan") {
            if (!d.approved) throw Error("approved_execution_owner_unavailable");
            return d.approved.submit(admission);
          }
          if (await d.tasks.loadRun(admission.task_id)) return this.lookup(admission);
          if ("kind" in admission.request) throw Error("approved_batch_owner_unavailable");
          await this.ensureOriginalPin(admission, admission.source.kind === "stage" ? "agent-interactive" : "direct");
          if (await this.cancelled(admission)) return {
            status: "cancelled"
          };
          const operation = d.kernel.startWithAcceptance(admission.task_id, admission.request, {
            provider_invocation_scope: this.#dispatchScopes.get(admission.task_id) ?? (admission.source.kind === "stage" ? "agent-interactive" : "direct"),
            origin: { kind: "creation", operation_id: admission.operation_id, task_session_id: admission.task_session_id }
          });
          this.#completion.set(admission.task_id, operation.completion);
          void operation.completion.catch(() => undefined).then(async () => {
            if (this.#approvedPins.has(admission.task_id)) {
              await this.#approvedPins.get(admission.task_id)!.release({
                preserveSnapshots: true
              });
              this.#approvedPins.delete(admission.task_id);
            }
          }).catch(() => undefined);
          await operation.accepted;
          if(admission.request.pipeline_id==="asset.analysis"){
            // The terminal observer needs the same continuation queue as this submit.
            // Read an already persisted result without waiting for that observer.
            const run=await d.tasks.loadRun(admission.task_id);
            if(run&&["completed","failed","cancelled","interrupted"].includes(run.status))return this.lookup(admission);
          }
          return {
            status: "running",
            provider_receipt: admission.task_id
          };
        },
        lookup: async admission => !this.isLocal(admission) && admission.source.kind === "approved_plan" && d.approved ? d.approved.lookup(admission) : this.lookup(admission),
        cancel: async admission => {
          if (admission.source.kind === "approved_plan" && d.approved) return d.approved.cancel(admission);
          await d.kernel.cancel(admission.task_id);
          return this.lookup(admission);
        }
      }
    });
  }
  private async ensureOriginalPin(admission: CreationAdmissionV2, scope: ProviderInvocationScope) {
    if (this.isLocal(admission)) return;
    if (this.#ownedPins.has(admission.task_id) || this.#approvedPins.has(admission.task_id)) return;
    const snapshot = await this.dependencies.savedSnapshots?.loadForTask(admission.task_id);
    if (!snapshot || !admission.provider_snapshot || snapshot.snapshot_id !== admission.provider_snapshot.id || originalDigest(snapshot) !== admission.provider_snapshot.digest) throw Error("creation_original_provider_snapshot_unavailable");
    const retained = await this.dependencies.snapshots.retainForTasks([admission.task_id], scope, {
      recoverySnapshot: snapshot
    });
    try {
      await retained.activate();
      this.#approvedPins.set(admission.task_id, retained);
    } catch (error) {
      await retained.release({
        preserveSnapshots: true
      });
      throw error;
    }
  }
  recoveryAdmission(){return this.dependencies.ownership?.admission();}
  /** A typed journal event retains the first submission across every preparation
   * window. Reusing its task identity cannot acquire a later cancellation grant. */
  private async directSubmission(task_session_id: import("@onepix/domain").TaskSessionId, task_id: TaskId, request: PipelineRequestV1) {
    const event_id=`direct_submission_${hash(task_id)}`,request_digest=hash(request);
    let previous:import("@onepix/agent-contracts").CreationJournalEventV2|undefined;
    await this.journal.visit(task_session_id,event=>{if(event.event_id===event_id)previous=event;});
    if(previous){
      if(previous.payload.type!=="direct.submission"||previous.payload.task_id!==task_id||previous.payload.request_digest!==request_digest)throw Error("admission_identity_conflict");
      return previous.sequence+1;
    }
    const state=await this.sessions.get(task_session_id),head=await this.journal.readHead(task_session_id);
    const published=await this.journal.append(creationJournalEventSchema.parse({schema_version:2,task_session_id,event_id,sequence:head?.event_count??0,timestamp:this.dependencies.clock.now().toISOString(),document_revision:state?.document.revision??0,stage:state?.session.current_stage??"brief",payload:{type:"direct.submission",task_id,request_digest}}),head?.revision??null);
    return published.event.sequence+1;
  }
  private async checkDirectSubmission(task_session_id: import("@onepix/domain").TaskSessionId, intent_journal_revision: number | null) {
    try { await assertCreationAdmissionNotCancelled({task_session_id,source:{kind:"direct"},intent_journal_revision},this.journal); }
    catch (error) { if (error instanceof Error && error.message === "creation_original_cancelled") throw Error("creation_cancelled_before_preparation"); throw error; }
  }
  private isLocal(admission: CreationAdmissionV2) { return !("kind" in admission.request) && isCreationCompositionPipeline(admission.request.pipeline_id, admission.request.pipeline_version); }
  private isFrameCut(admission: CreationAdmissionV2) {
    return this.isLocal(admission) && admission.source.kind==="direct" &&
      !("kind" in admission.request) && frameCutInputSchema.safeParse(admission.request.input).success;
  }
  private async cancelled(admission: CreationAdmissionV2) {
    if (this.#cancelled.has(admission.task_id)) return true;
    if (admission.source.kind === "direct" && !admission.batch_parent) {
      try { await assertCreationAdmissionNotCancelled(admission, this.journal); }
      catch (error) { if (error instanceof Error && error.message === "creation_original_cancelled") return true; throw error; }
    }
    const event_id = `control_${hash(`cancel_${hash(admission.task_id).slice(0, 40)}`)}`;
    let cancelled = false;
    await this.journal.visit(admission.task_session_id, event => {
      if (event.event_id === event_id && event.payload.type === "control.notice") cancelled = true;
    });
    return cancelled;
  }
  async originalAdmission(taskId: TaskId) {
    const run = await this.dependencies.tasks.loadRun(taskId);
    if (run) {
      if (run.origin?.kind !== "creation") return undefined;
      const admission = await this.admissions.get(run.origin.operation_id);
      if (!admission || admission.task_id !== taskId || admission.task_session_id !== run.origin.task_session_id) throw Error("creation_original_origin_mismatch");
      return admission;
    }
    // A stage has an immutable task association even before the first run exists.
    // No mutable cursor, latest session, or paginated metadata search owns it.
    const stage = await this.admissions.getForTask(taskId);
    if (stage) return stage;
    for (const operationId of [`direct_${hash(taskId).slice(0,40)}`, `plan_${hash(taskId).slice(0,40)}`]) {
      const admission = await this.admissions.get(operationId);
      if (admission && admission.source.kind !== "stage") {
        if (admission.task_id !== taskId) throw Error("creation_original_origin_mismatch");
        return admission;
      }
    }
    return undefined;
  }
  async lookup(admission: CreationAdmissionV2) {
    if(admission.identity_digest!==originalDigest(creationAdmissionIdentity(admission))||admission.input_digest!==originalDigest(admission.request))throw Error("creation_original_admission_mismatch");
    const state=await this.sessions.get(admission.task_session_id),operation=state?.operations.find(item=>item.id===admission.operation_id);
    if(operation&&(operation.provider_id!=="desktop_pipeline"||operation.input_digest!==admission.input_digest||hash(operation.authorization)!==hash(creationAdmissionAuthorization(admission))||admission.source.kind==="stage"&&operation.admission_digest!==admission.identity_digest))throw Error("creation_original_operation_mismatch");
    const run = await this.dependencies.tasks.loadRun(admission.task_id);
    if (run && (run.origin?.kind !== "creation" || run.origin.operation_id !== admission.operation_id || run.origin.task_session_id !== admission.task_session_id)) throw Error("creation_original_origin_mismatch");
    if (admission.source.kind === "approved_plan" && admission.task_id === run?.task_id && run.pipeline_id === "standard" &&
        run.status === "failed" && run.error?.code === "PROVIDER_RATE_LIMITED" && run.error.retryable &&
        operation?.status === "failed" && operation.provider_receipt === run.task_id && operation.outcome?.status === "failed" &&
        operation.outcome.provider_receipt === run.task_id && operation.outcome.error?.code === run.error.code && operation.outcome.error.retryable) {
      return operation.outcome;
    }
    if (state && run?.error?.code === "PROVIDER_RATE_LIMITED" &&
        await isProvenStandardRateLimit(this.dependencies, admission, state, run, new AbortController().signal)) {
      return {status:"failed", provider_receipt:admission.task_id, error:{code:run.error.code,retryable:true}};
    }
    if (run?.status === "failed" && run.error && this.isLocal(admission) && operation?.status === "cancelled") {
      const stopped = await cancelledLocalComposition(this, admission.task_session_id);
      if (stopped?.admission.identity_digest === admission.identity_digest && originalDigest(stopped.run) === originalDigest(run)) {
        return {status:"failed", provider_receipt:admission.task_id, error:{code:run.error.code,retryable:run.error.retryable}};
      }
    }
    // A retryable kernel failure retains the original operation for explicit
    // recovery. The failed TaskRun remains visible; it is not a terminal refusal.
    if (!run || run.status === "interrupted" || run.status === "failed" && (this.isLocal(admission) || run.error?.retryable === true)) return {
      status: "unknown",
      provider_receipt: admission.task_id
    };
    const provider_rejection=run.status==="failed"&&run.error?safeVideoProviderRejection(run.error):undefined;
    if (run.status !== "completed") return {
      status: run.status === "pending" || run.status === "awaiting_review" ? "running" : run.status,
      provider_receipt: admission.task_id,
      ...(run.status === "failed" && run.error ? {error:{code:run.error.code,retryable:run.error.retryable,...(provider_rejection?{provider_rejection}:{})}} : {})
    };
    if (await this.completedAnalysis(admission)||await this.completedTranscription(admission)) return {
      status: "succeeded",
      provider_receipt: admission.task_id,
      artifacts: []
    };
    const asset=await this.completedAsset(admission);if(asset)return{status:"succeeded",provider_receipt:admission.task_id,artifacts:asset.previews};
    const series=await this.completedSeries(admission);if(series){if(series.document.work_kind!=="series"||!series.document.series.delivery||hash(series.document.series.delivery)!==hash(series.output.delivery_reference))throw Error("series_terminal_work_mismatch");return{status:"succeeded",provider_receipt:admission.task_id,artifacts:[],results:[series.output.delivery_reference]};}
    const output = await this.completedVideo(admission);
    if (!output) return {
      status: "unknown",
      provider_receipt: admission.task_id
    };
    return {
      status: "succeeded",
      provider_receipt: admission.task_id,
      ...(output.stage_preview ? { artifacts: [output.ref], stage_preview: true } : {
        artifacts: admission.source.kind === "stage" ? await this.completedArtifacts(admission) ?? [output.ref] : [output.ref],
      }),
    };
  }
  async completedSeries(admission:CreationAdmissionV2){
    if("kind"in admission.request||admission.request.pipeline_id!=="series-production")return undefined;const run=await this.dependencies.tasks.loadRun(admission.task_id);if(run?.status!=="completed"||run.origin?.kind!=="creation"||run.origin.operation_id!==admission.operation_id||run.origin.task_session_id!==admission.task_session_id)return undefined;
    const event=(await this.dependencies.events?.read(admission.task_id))?.findLast(event=>event.kind==="pipeline"&&event.event.type==="pipeline.completed");if(event?.kind!=="pipeline"||event.event.type!=="pipeline.completed"||!this.dependencies.production?.verifySeries)throw Error("series_terminal_authority_missing");const {seriesProductionOutputSchema}=await import("@onepix/pipelines"),output=seriesProductionOutputSchema.parse(event.event.output),document=await this.dependencies.production.verifySeries(admission,output,new AbortController().signal);if(document.work_kind!=="series"||document.id!==admission.document.id)throw Error("series_terminal_work_mismatch");return{document,output};
  }
  private async completedAsset(admission:CreationAdmissionV2){
    if("kind"in admission.request||admission.request.pipeline_id!=="asset-preparation")return undefined;
    const run=await this.dependencies.tasks.loadRun(admission.task_id);if(run?.status!=="completed"||run.origin?.kind!=="creation"||run.origin.operation_id!==admission.operation_id||run.origin.task_session_id!==admission.task_session_id)return undefined;
    const events=await this.dependencies.events?.read(admission.task_id),terminal=events?.findLast(event=>event.kind==="pipeline"&&event.event.type==="pipeline.completed");if(terminal?.kind!=="pipeline"||terminal.event.type!=="pipeline.completed"||!this.dependencies.production)throw Error("creation_asset_terminal_authority_missing");
    const {assetPreparationPipelineOutputSchema}=await import("@onepix/pipelines/composition-sources"),output=assetPreparationPipelineOutputSchema.parse(terminal.event.output),document=await this.dependencies.production.verifyAsset(admission,output,new AbortController().signal);if(document.work_kind!=="asset_preparation"||document.id!==admission.document.id)throw Error("creation_asset_terminal_work_mismatch");return {document,previews:output.previews};
  }
  async completedAnalysis(admission:CreationAdmissionV2){
    if("kind" in admission.request||admission.request.pipeline_id!=="asset.analysis"||!this.dependencies.analysis)return undefined;
    const run=await this.dependencies.tasks.loadRun(admission.task_id);if(run?.status!=="completed"||run.origin?.kind!=="creation"||run.origin.operation_id!==admission.operation_id||run.origin.task_session_id!==admission.task_session_id)return undefined;
    const events=await this.dependencies.events?.read(admission.task_id),terminal=events?.findLast(event=>event.kind==="pipeline"&&event.event.type==="pipeline.completed");
    if(terminal?.kind!=="pipeline"||terminal.event.type!=="pipeline.completed")return undefined;
    return this.dependencies.analysis.verify(admission,terminal.event.output);
  }
  private async completedTranscription(admission: CreationAdmissionV2) {
    if ("kind" in admission.request || admission.request.pipeline_id !== "audio-transcription" || !this.dependencies.inputs) return undefined;
    const events = await this.dependencies.events?.read(admission.task_id);
    const terminal = events?.findLast(event => event.kind === "pipeline" && event.event.type === "pipeline.completed");
    if (terminal?.kind !== "pipeline" || terminal.event.type !== "pipeline.completed") return undefined;
    const output = completedCreationTranscription(admission.task_id, admission.request.input, terminal.event.output);
    if (!output) return undefined;
    try {
      await this.dependencies.inputs.verify(output.audio);
    } catch {
      return undefined;
    }
    return output;
  }
  async verifyOriginalFinalArtifact(ref: ArtifactRef): Promise<boolean> {
    const admission = await this.originalAdmission(ref.task_id);
    if (!admission) return false;
    const refs = await this.completedArtifacts(admission);
    return refs?.some(value=>hash(value)===hash(ref)) ?? false;
  }
  async originalFinalArtifactLocation(ref: ArtifactRef) {
    const admission = await this.originalAdmission(ref.task_id);
    if (!admission || "kind" in admission.request) return undefined;
    const run = await this.dependencies.tasks.loadRun(ref.task_id);
    if (run?.status !== "completed" || run.origin?.kind !== "creation" ||
        run.origin.operation_id !== admission.operation_id || run.origin.task_session_id !== admission.task_session_id ||
        run.pipeline_id !== admission.request.pipeline_id || run.pipeline_version !== admission.request.pipeline_version) return undefined;
    const terminal = (await this.dependencies.events?.read(ref.task_id))?.findLast(
      event => event.kind === "pipeline" && event.event.type === "pipeline.completed",
    );
    if (terminal?.kind !== "pipeline" || terminal.event.type !== "pipeline.completed") return undefined;
    const output = completedCreationVideo(run.pipeline_id, terminal.event.output);
    return output && hash(output.ref) === hash(ref) ? output.location : undefined;
  }
  private async completedArtifacts(admission: CreationAdmissionV2) {
    if("kind" in admission.request)return undefined;
    if(admission.request.pipeline_id==="asset-preparation")return(await this.completedAsset(admission))?.previews;
    if(this.isLocal(admission)){const output=await this.completedVideo(admission);return output&&!output.stage_preview?[output.ref]:undefined;}
    const run=await this.dependencies.tasks.loadRun(admission.task_id);
    if(run?.status!=="completed"||run.origin?.kind!=="creation"||run.origin.operation_id!==admission.operation_id||run.origin.task_session_id!==admission.task_session_id)return undefined;
    const events=await this.dependencies.events?.read(admission.task_id),terminal=events?.findLast(event=>event.kind==="pipeline"&&event.event.type==="pipeline.completed");
    if(terminal?.kind!=="pipeline"||terminal.event.type!=="pipeline.completed")return undefined;
    const refs=completedCreationArtifacts(admission.request.pipeline_id,terminal.event.output);
    if(!refs)return undefined;
    const records=await this.dependencies.artifacts.list(admission.task_id);
    for(const ref of refs){const record=records.find(item=>item.task_id===ref.task_id&&item.kind===ref.kind&&item.sha256===ref.digest);if(!record||ref.task_id!==admission.task_id)return undefined;const bytes=await this.dependencies.artifacts.get(admission.task_id,record.path);if(!bytes||bytes.byteLength!==record.size||createHash("sha256").update(bytes).digest("hex")!==ref.digest)return undefined;}
    return refs;
  }
  private async completedComposition(admission: CreationAdmissionV2) {
    if (!this.isLocal(admission) || !this.dependencies.composition) return undefined;
    const events = await this.dependencies.events?.read(admission.task_id);
    const completed = events?.findLast(event => event.kind === "pipeline" && event.event.type === "pipeline.completed");
    if (completed?.kind !== "pipeline" || completed.event.type !== "pipeline.completed") return undefined;
    const parsed = creationCompositionOutputSchema.safeParse(completed.event.output);
    if (!parsed.success || parsed.data.task_id !== admission.task_id) return undefined;
    const verified = creationCompositionOutputSchema.parse(await this.dependencies.composition.verify(admission, parsed.data, new AbortController().signal));
    if (hash(verified) !== hash(parsed.data)) throw Error("creation_completed_publication_differs");
    return verified;
  }
  private async completedVideo(admission: CreationAdmissionV2) {
    if ("kind" in admission.request) return undefined;
    if (this.isLocal(admission) && !this.isFrameCut(admission)) {
      const verified = await this.completedComposition(admission);
      return verified ? completedCreationVideo(admission.request.pipeline_id, verified) : undefined;
    }
    const events = await this.dependencies.events?.read(admission.task_id);
    const completed = events?.findLast(event => event.kind === "pipeline" && event.event.type === "pipeline.completed");
    if (completed?.kind !== "pipeline" || completed.event.type !== "pipeline.completed") return undefined;
    if(admission.request.pipeline_id==="short-drama"){if(!this.dependencies.production?.verifyDrama)throw Error("creation_drama_delivery_authority_missing");await this.dependencies.production.verifyDrama(admission,completed.event.output,new AbortController().signal);}
    if(this.isLocal(admission)){
      const cuts=frameCutOutputSchema.safeParse(completed.event.output);
      if(!cuts.success||cuts.data.input_digest!==admission.input_digest||cuts.data.task_id!==admission.task_id||
        !frameCutInputSchema.safeParse(admission.request.input).success)return undefined;
    }
    const output = completedCreationVideo(admission.request.pipeline_id, completed.event.output);
    if (!output || output.ref.task_id !== admission.task_id) return undefined;
    const record = (await this.dependencies.artifacts.list(admission.task_id)).find(value => value.sha256 === output.ref.digest && value.kind === output.ref.kind);
    if (!record || !(await this.dependencies.artifacts.get(admission.task_id, record.path))) return undefined;
    return output;
  }
  private async prepareSessionBinding(taskId: TaskId, workspace: TaskWorkspaceRecordV1, binding?: string) {
    const id = taskSessionIdSchema.parse(binding ?? `task_session_${hash(taskId).slice(0, 26)}`);
    let current = await this.dependencies.metadata.get(id);
    if (binding && !current) throw Error("creation_session_binding_missing");
    if (current) requireResolvedCreationSelections(current);
    if (current && (current.project_id !== workspace.project_id || current.output_policy !== workspace.output_policy)) throw Error("creation_session_scope_mismatch");
    if (!current) {
      const now = this.dependencies.clock.now().toISOString();
      const created = taskSessionSchema.parse({
        schema_version: 1,
        task_session_id: id,
        kind: "manual",
        phase: "draft",
        revision: 0,
        created_at: now,
        updated_at: now,
        display_title: workspace.display_title,
        output_policy: workspace.output_policy,
        ...(workspace.project_id ? {
          project_id: workspace.project_id
        } : {}),
        agent_session_ids: [],
        run_task_ids: []
      });
      await this.dependencies.metadata.save(created, null);
      current = await this.dependencies.metadata.get(id);
    }
    if (!current) throw Error("creation_session_binding_missing");
    return current;
  }
  async bind(taskId: TaskId, workspace: TaskWorkspaceRecordV1, binding?: string) {
    const current = await this.prepareSessionBinding(taskId, workspace, binding);
    if (!current.run_task_ids.includes(taskId)) {
      const next = taskSessionSchema.parse({
        ...current,
        phase: "running",
        run_task_ids: [...current.run_task_ids, taskId],
        revision: current.revision + 1,
        updated_at: this.dependencies.clock.now().toISOString()
      });
      if (!(await this.dependencies.metadata.save(next, current.revision))) throw Error("creation_session_binding_conflict");
    }
    return current.task_session_id;
  }
  async readSeriesIteration(state: import("@onepix/application").CreationStateV2, signal = new AbortController().signal, nodeId?: string) {
    const owner = this.dependencies.seriesIterationBaselines;
    if (state.document.work_kind !== "series" || !owner) return undefined;
    const task = await this.dependencies.metadata.get(state.session.task_session_id);
    if (!task) return undefined;
    const baselines = await owner.read(task,state,signal,nodeId);
    return {baselines,digest:originalDigest(baselines.map(({episode_id,task_id,work})=>({episode_id,task_id,work})))};
  }
  async planningOriginCurrent(attempt: CreationPlanningAttemptV2): Promise<boolean> {
    const state = await this.sessions.get(attempt.task_session_id);
    if (!state || state.revision !== attempt.aggregate_revision+(state.model_calls?.length??0)-(attempt.model_call_count??0) ||
        state.session.scope !== attempt.scope || state.session.project_id !== attempt.project_id ||
        state.session.resource_catalog_revision !== attempt.resource_catalog_revision || hash(state.document) !== hash(attempt.document)) return false;
    if (this.dependencies.seriesIterationBaselines && attempt.series_iteration_digest === undefined &&
        attempt.document.work_kind === "series" && attempt.document.series.delivery &&
        state.session.execution_policy.mode === "plan_review" && state.session.execution_policy.approved_plan_revision === null) return false;
    if (attempt.series_iteration_digest !== undefined && (await this.readSeriesIteration(state))?.digest !== attempt.series_iteration_digest) return false;
    return this.planningJournalCurrent(attempt.task_session_id,attempt.journal_revision);
  }
  async planningJournalCurrent(id:TaskSessionId,revision:number|null):Promise<boolean>{
    const head=await this.journal.readHead(id);
    if((head?.revision??null)===revision)return true;
    if(!head||head.revision<(revision??0))return false;
    // Diagnostic conversation has no production authority and leaves the
    // original plan valid while its document and normal intent stay current.
    let observed=0,executionChanged=false;
    await this.journal.visit(id,event=>{
      observed++;
      if(event.sequence>=(revision??0)&&event.payload.type!=="recovery.chat.message"&&event.payload.type!=="recovery.chat.reply")executionChanged=true;
    });
    return !executionChanged&&observed===head.event_count;
  }
  async prepareApproved(input: {
    task_id: TaskId;
    operation_id: string;
    request: CreationPlanInput["request"];
    task_session_id?: string;
    budget: CreationPlanInput["budget"];
    estimated_cost: CreationPlanInput["estimated_cost"];
    analysis_scope?:CreationPlanInput["analysis_scope"];
  }): Promise<CreationPlanInput> {
    const previous = await this.admissions.get(input.operation_id);
    if (previous) {
      if (previous.source.kind !== "approved_plan" || previous.task_id !== input.task_id || input.task_session_id !== undefined && previous.task_session_id !== input.task_session_id ||
          hash(previous.request) !== hash(input.request) || hash(previous.budget) !== hash(input.budget) || hash(previous.analysis_scope??null)!==hash(input.analysis_scope??null) || hash(previous.estimated_cost) !== hash(input.estimated_cost)) throw Error("admission_identity_conflict");
      const { schema_version: _schema, source: _source, input_digest: _input, identity_digest: _identity, admitted_at: _at, intent_journal_revision: _journal, ...original } = previous;
      return creationPlanInputSchema.parse(original);
    }
    const workspace = await this.dependencies.workspaces.load(input.task_id);
    if (!workspace) throw Error("creation_workspace_missing");
    const {task_session_id: id} = await this.prepareSessionBinding(input.task_id, workspace, input.task_session_id);
    let state = await this.sessions.get(id);
    if (!state) {
      const document = creationDocumentSchema.parse({
        schema_version: 2, work_kind: "video",
        id: `work_${hash(id).slice(0, 26)}`,
        revision: 0,
        brief: {
          title: workspace.display_title,
          objective: workspace.display_title,
          language: "zh-CN",
          output: {
            schema_version: 1,
            width: 1080,
            height: 1920,
            fps: {
              numerator: 30,
              denominator: 1
            },
            duration_frames: 1,
            duration_tolerance_frames: 0
          }
        },
        shots: [],
        artifacts: [],
        timeline: {
          clips: []
        },
        audio_tracks: [],
        resource_bindings: []
      });
      await this.sessions.create({
        task_session_id: id,
        scope: workspace.project_id ? "project" : "global",
        ...(workspace.project_id ? {
          project_id: workspace.project_id
        } : {}),
        document,
        execution_policy: {
          schema_version: 1,
          mode: "plan_review",
          approved_plan_revision: null
        },
        resource_catalog_revision: 0
      });
      state = await this.sessions.get(id);
    }
    if (!state) throw Error("creation_session_missing");
    const metadata = await this.dependencies.metadata.get(id);
    if (!metadata) throw Error("creation_session_binding_missing");
    const observed=await this.observeOriginal(metadata,input.request,state.document);
    const resolved = observed?undefined:await this.dependencies.resources?.resolve(metadata, { purpose:"selection",original: state.session, stage: state.session.current_stage });
    const resources = resolved?.pages ?? [];
    const initialStyles=observed?this.observedStyles(observed):creationStyleBindings(resources,resolved?.stylePins,resolved?.styleRoot);
    if(state.document.revision===0&&state.document.resource_bindings.length===0&&initialStyles.length){
      await this.sessions.reviseDocument({task_session_id:id,expected_revision:state.revision,operation_id:`style_bind_${hash(id).slice(0,40)}`,document:{...state.document,revision:1,resource_bindings:initialStyles}});
      state=(await this.sessions.get(id))!;
    }
    const root=await this.initializations.get(id)??(state.operations[0]?await this.admissions.get(state.operations[0].id):undefined);
    const parentAllowance=state.parent_allowance??(root?{schema_version:1 as const,owner_id:root.identity_digest,version:0,...root.budget}:undefined);
    // Batch children already have a separate retained snapshot under their container owner.
    let retained = this.#approvedPins.get(input.task_id);
    if (!("kind" in input.request) && !isCreationCompositionPipeline(input.request.pipeline_id, input.request.pipeline_version) && !retained) {
      retained = await this.dependencies.snapshots.retainForTasks([input.task_id], "agent-interactive");
      try {
        await retained.activate();
        this.#approvedPins.set(input.task_id, retained);
      } catch (error) {
        await retained.release();
        throw error;
      }
    }
    const models = Object.entries(retained?.snapshot?.defaults ?? {}).flatMap(([capability, selection]) => selection ? [{
      capability,
      profile_id: selection.profile_id,
      model_id: selection.model_id,
      digest: hash({
        snapshot_id: retained!.snapshot!.snapshot_id,
        selection
      })
    }] : []);
    return {
      ...(retained?.snapshot ? {
        provider_snapshot: {
          id: retained.snapshot.snapshot_id,
          digest: originalDigest(retained.snapshot)
        }
      } : {}),
      operation_id: input.operation_id,
      ...(parentAllowance?{parent_allowance:parentAllowance}:{}),
      ...(input.analysis_scope?{analysis_scope:input.analysis_scope}:{}),
      ...await this.localToolPolicy(id),
      task_id: input.task_id,
      task_session_id: id,
      scope: workspace.project_id ? "project" : "global",
      ...(workspace.project_id ? {
        project_id: workspace.project_id
      } : {}),
      document: state.document,
      input_revision: state.document.revision,
      resource_catalog_revision: state.session.resource_catalog_revision,
      ...(observed?{resource_selection_intent:observed}:{}),
      resources: resources.map(creationAppliedResourceProof),
      models,
      budget: input.budget,
      estimated_cost: input.estimated_cost,
      request: input.request
    };
  }
  private observedStyles(intent:import("@onepix/agent-contracts").CreationResourceSelectionIntent){
    return creationStyleBindingsFromIntent(intent);
  }
  private observeOriginal(metadata:TaskSessionV1,request:CreationPlanInput["request"],document?:import("@onepix/domain").CreationDocumentV2){
    const authoring=request.input.authoring,selected=authoring&&typeof authoring==="object"&&!Array.isArray(authoring)?authoring.style:undefined;
    const style=selected?resourceRevisionRefSchema.parse(selected):document?.resource_bindings.find(binding=>binding.ref.kind==="style"&&!binding.target_shot_id)?.ref;
    return this.dependencies.resources?.observe?.(metadata,this.dependencies.resources.signal,style,document);
  }
  private async localToolPolicy(id: string) {
    const original = await this.initializations.get(id);
    const owner = await new FileWorkspaceOwnerStore(this.dependencies.root).get(id);
    if (owner && (!original || owner.original_sha256 !== original.identity_digest || owner.session_id !== id || owner.scope.kind !== original.scope || (owner.scope.kind === "project" ? owner.scope.project_id : undefined) !== original.project_id)) throw Error("workspace_output_owner_mismatch");
    const intent=await currentCreationIntent(this,id);
    return { local_tool_policy: intent?.grant.local_tool_policy??(original ? original.local_tool_policy : defaultCreationLocalToolPolicy),
      ...(owner ? { workspace_output_owner: { schema_version: 1 as const, task_session_id: owner.session_id, task_id: owner.task_id, original_sha256: owner.original_sha256 } } : {}) };
  }
  async releaseUnusedApprovalPin(taskId: TaskId) {
    const retained = this.#approvedPins.get(taskId);
    if (!retained || this.#completion.has(taskId)) return;
    this.#approvedPins.delete(taskId);
    const admission = await this.admissions.get(`plan_${hash(taskId).slice(0, 40)}`);
    await retained.release({
      preserveSnapshots: admission !== undefined
    });
  }
  startApprovedKernel(taskId: TaskId, request: PipelineRequestV1, options: {
    provider_invocation_scope: "agent-interactive";
  }) {
    const accepted = this.startApprovedKernelOwned(taskId, request, options);
    return {
      accepted: accepted.then(operation => operation.accepted),
      completion: accepted.then(operation => operation.completion)
    };
  }
  private async startApprovedKernelOwned(taskId: TaskId, request: PipelineRequestV1, options: {
    provider_invocation_scope: "agent-interactive";
  }) {
    const admission = await this.admissions.get(`plan_${hash(taskId).slice(0, 40)}`);
    if (!admission || admission.source.kind !== "approved_plan" || hash(admission.request) !== hash(request)) throw Error("approved_kernel_admission_missing");
    const state = await this.sessions.get(admission.task_session_id);
    if (state?.operations.find(op => op.id === admission.operation_id)?.status !== "dispatched") throw Error("approved_kernel_operation_missing");
    if (await this.dependencies.tasks.loadRun(taskId)) throw Error("approved_kernel_already_started");
    await this.ensureOriginalPin(admission, "agent-interactive");
    if (await this.cancelled(admission)) throw Error("creation_cancelled_before_dispatch");
    const operation = this.dependencies.kernel.startWithAcceptance(taskId, request, { ...options, origin: { kind: "creation", operation_id: admission.operation_id, task_session_id: admission.task_session_id } });
    const reconcile = async () => {
      const recovery = this.recoveryAdmission();
      try {
        await operation.completion.catch(error => {if(error && typeof error === "object" && "code" in error && ["TASK_INTERRUPTED","EXECUTION_OWNER_EXPIRED"].includes(String(error.code))) throw error;});
        await checkCreationCommitAdmission(recovery);
        await this.controller.recover(admission.task_session_id, admission.operation_id, recovery);
      } finally {
        await this.#approvedPins.get(taskId)?.release({preserveSnapshots: true});
        this.#approvedPins.delete(taskId);
      }
    };
    const owner=this.dependencies.ownership;
    const completion=owner?owner.withTask(taskId,new AbortController().signal,reconcile):reconcile();
    this.#completion.set(taskId,completion);
    owner?.retain(completion);
    void completion.finally(()=>{if(this.#completion.get(taskId)===completion)this.#completion.delete(taskId);}).catch(()=>undefined);
    return {accepted:operation.accepted,completion};
  }
  /** An explicit approval replay may finish a local dispatch which never entered the Standard kernel. */
  async resumeUnstartedApprovedStandard(
    original: CreationAdmissionV2, signal: AbortSignal, revalidateApproval: () => Promise<void>,
  ): Promise<boolean> {
    const { tasks, ownership, approved, savedSnapshots } = this.dependencies;
    const { source, task_id: taskId, task_session_id: sessionId, operation_id } = original;
    const isPristine = tasks.isUnstartedApprovedWorkspace?.bind(tasks);
    if (!ownership || !approved || !isPristine || source.kind !== "approved_plan" ||
        "kind" in original.request || original.request.pipeline_id !== "standard") return false;
    return ownership.withSession(sessionId, signal, active => ownership.withTask(taskId, active, async owned => {
      if (await tasks.loadRun(taskId) || !await isPristine(taskId)) return false;
      const state = await this.sessions.get(sessionId);
      const operation = state?.operations.find(row => row.id === operation_id);
      if (!state || !operation || !["unknown", "dispatched"].includes(operation.status)) return false;
      const approval = `approve_${originalDigest(operation_id)}`;
      const verify = async (revision: number, expected: typeof operation) => {
        owned.throwIfAborted();
        await revalidateApproval();
        const current = await this.sessions.get(sessionId);
        const currentOperation = current?.operations.find(row => row.id === operation_id);
        if (!current || !currentOperation || current.revision !== revision || originalDigest(currentOperation) !== originalDigest(expected)) {
          throw Error("creation_original_operation_mismatch");
        }
        const admitted = await this.originalAdmission(taskId);
        if (!admitted || originalDigest(admitted) !== originalDigest(original) ||
            original.identity_digest !== originalDigest(creationAdmissionIdentity(original)) || original.input_digest !== originalDigest(original.request) ||
            originalDigest(original.document) !== originalDigest(current.document) || approvedTaskId(source.bundle.bundle_digest) !== taskId ||
            operation_id !== `plan_${hash(taskId).slice(0, 40)}`) throw Error("creation_original_admission_mismatch");
        const metadata = await this.dependencies.metadata.get(sessionId), workspace = await this.dependencies.workspaces.load(taskId);
        if (metadata?.current_agent_session_id !== source.bundle.agent_session_id || !metadata.run_task_ids.includes(taskId) ||
            metadata.project_id !== original.project_id || workspace?.task_id !== taskId || workspace.project_id !== original.project_id ||
            workspace.output_policy !== metadata.output_policy || current.session.scope !== original.scope || current.session.project_id !== original.project_id) {
          throw Error("creation_unstarted_workspace_changed");
        }
        const policy = current.session.execution_policy, receipt = current.receipts.find(row => row.operation_id === approval);
        if (policy.mode !== "plan_review" || policy.approved_plan_revision !== source.plan_revision || !receipt ||
            receipt.document_revision !== original.document.revision || receipt.command_identity !== originalDigest({
              kind:"set_policy", task_session_id:sessionId, operation_id:approval, execution_policy:policy,
            }) || expected.input_digest !== original.input_digest || expected.input_revision !== original.input_revision ||
            expected.document_revision !== original.document.revision || originalDigest(expected.resource_versions) !== originalDigest(original.document.resource_bindings) ||
            originalDigest(expected.authorization) !== originalDigest(creationAdmissionAuthorization(original))) throw Error("creation_unstarted_approval_changed");
        const snapshot = await savedSnapshots?.loadForTask(taskId);
        if (!snapshot || !original.provider_snapshot || snapshot.snapshot_id !== original.provider_snapshot.id ||
            originalDigest(snapshot) !== original.provider_snapshot.digest) throw Error("creation_original_provider_snapshot_unavailable");
        if (!await matchesCreationAdmissionJournal(this.journal, original, await this.journal.readHead(sessionId)) ||
            await this.cancelled(original) || await tasks.loadRun(taskId) || !await isPristine(taskId)) throw Error("creation_original_run_not_resumable");
        owned.throwIfAborted();
      };
      const service = new CreationOperationService({
        store:this.sessions.store, clock:this.dependencies.clock, admission:this.recoveryAdmission(),
        authorization:{resolve:async () => ({scope:original.scope, ...(original.project_id ? {project_id:original.project_id} : {}),
          capabilities:["standard"], ...creationAdmissionAuthorization(original)})},
        port:{id:"desktop_pipeline", supports_idempotency_lookup:false, submit:async () => { throw Error("creation_provider_outer_submit_forbidden"); },
          lookup:async () => ({status:"unknown"})},
      });
      const reclaimed = await service.reclaimUnstartedApprovedStandard({task_session_id:sessionId, operation_id, expected_revision:state.revision,
        provider_task_id:taskId}, () => verify(state.revision, operation));
      const revision = state.revision + (operation.status === "unknown" ? 1 : 0);
      await verify(revision, reclaimed);
      try {
        await approved.submit(original);
      } finally {
        await this.controller.recover(sessionId, operation_id, this.recoveryAdmission());
      }
      return true;
    }));
  }
  async resumeApprovedKernel(original: CreationAdmissionV2, revalidateApproval:()=>Promise<void>): Promise<void> {
    const admission=await this.originalAdmission(original.task_id);
    if(!admission||admission.source.kind!=="approved_plan"||hash(admission)!==hash(original)||!pipelineRequestSchema.safeParse(admission.request).success)throw Error("creation_approved_recovery_binding_mismatch");
    await this.ensureOriginalPin(admission,"agent-interactive");
    try {
      const current=await this.originalAdmission(admission.task_id),state=await this.sessions.get(admission.task_session_id),operation=state?.operations.find(value=>value.id===admission.operation_id);
      if(!current||hash(current)!==hash(admission)||!operation?.dispatched_at||!["dispatched","running"].includes(operation.status)||operation.cancel_requested_at||await this.cancelled(admission))throw Error("creation_original_operation_not_resumable");
      const run=await this.dependencies.tasks.loadRun(admission.task_id);
      if(!run||!["running","pending","failed","interrupted"].includes(run.status))throw Error("creation_original_run_not_resumable");
      await revalidateApproval();
      await checkCreationCommitAdmission(this.recoveryAdmission());
      if(!this.dependencies.kernel.resume)throw Error("creation_original_resume_unavailable");
      await this.dependencies.kernel.resume(admission.task_id);
    } finally {
      await this.#approvedPins.get(admission.task_id)?.release({preserveSnapshots:true});
      this.#approvedPins.delete(admission.task_id);
    }
  }
  /** Replay a retained approval that did not create a pipeline operation. */
  async resumeUnsubmittedApproved(taskSessionId: string, taskId: TaskId, signal: AbortSignal, accepted?: () => Promise<void>): Promise<boolean> {
    const { tasks, ownership, approved } = this.dependencies;
    const replay = approved?.replayUnsubmitted?.bind(approved);
    const isPristine = tasks.isUnstartedApprovedWorkspace?.bind(tasks);
    if (!ownership || !replay || !isPristine) return false;
    return ownership.withSession(taskSessionId, signal, active => ownership.withTask(taskId, active, async owned => {
      const admission = await this.originalAdmission(taskId);
      if (admission?.source.kind !== "approved_plan" || admission.task_session_id !== taskSessionId ||
          "kind" in admission.request || admission.series_parent || await tasks.loadRun(taskId) ||
          !await isPristine(taskId)) return false;
      const state = await this.sessions.get(taskSessionId);
      if (!state || state.operations.some(row => row.id === admission.operation_id || ["prepared", "dispatched", "running", "unknown"].includes(row.status)) ||
          state.session.scope !== admission.scope || state.session.project_id !== admission.project_id ||
          originalDigest(state.document) !== originalDigest(admission.document) || await this.cancelled(admission)) return false;
      const metadata = await this.dependencies.metadata.get(taskSessionId);
      const workspace = await this.dependencies.workspaces.load(taskId);
      if (metadata?.run_task_ids.at(-1) !== taskId || workspace?.task_id !== taskId ||
          metadata.project_id !== admission.project_id || workspace.project_id !== admission.project_id ||
          workspace.output_policy !== metadata.output_policy ||
          (metadata.current_agent_session_id !== admission.source.bundle.agent_session_id &&
            (admission.source.planning_origin !== "standalone" || metadata.current_agent_session_id !== undefined))) return false;
      owned.throwIfAborted();
      const resumed = await replay(admission, owned);
      if (resumed) await accepted?.();
      return resumed;
    }));
  }

  /** Read the exact stopped asset image outcome without reclaiming or retrying its call. */
  async stoppedAssetImageOutcome(state:import("@onepix/application").CreationStateV2,taskId:TaskId,signal:AbortSignal):Promise<TaskSessionDetailViewV1["creation_image_outcome"]> {
    signal.throwIfAborted();
    const { tasks, checkpoints, events, productionRequests } = this.dependencies;
    const operation = state.operations.at(-1);
    if (!operation || operation.provider_id !== "desktop_pipeline" || operation.capability !== "short-drama" || operation.provider_receipt !== taskId ||
        !operation.dispatched_at || operation.cancel_requested_at || !["failed", "unknown"].includes(operation.status) ||
        operation.outcome?.status !== operation.status || !checkpoints || !events) return undefined;
    const calls = operation.provider_calls ?? [];
    const unresolved = calls.filter(call => call.status === "dispatched" || call.status === "unknown");
    const call = unresolved[0];
    if (unresolved.length !== 1 || call?.capability !== "image" || calls.some(other => other.provider_task_id !== taskId ||
        other.provider_snapshot_digest !== call.provider_snapshot_digest || other !== call && (other.status !== "succeeded" || other.result_ref?.task_id !== taskId))) return undefined;
    const run = await tasks.loadRun(taskId);
    if (!run?.error || run.task_id !== taskId || run.pipeline_id !== "short-drama" || run.status !== "failed" || run.origin?.kind !== "creation" ||
        run.origin.task_session_id !== state.session.task_session_id || run.origin.operation_id !== operation.id ||
        operation.outcome.status === "failed" && operation.outcome.error?.code !== run.error.code) return undefined;
    const [original, checkpoint] = await Promise.all([this.admissions.get(operation.id), checkpoints.load(taskId)]);
    if (!original || original.task_id !== taskId || original.task_session_id !== state.session.task_session_id || original.source.kind !== "approved_plan" ||
        original.scope !== state.session.scope || original.project_id !== state.session.project_id || original.document.id !== state.document.id ||
        original.identity_digest !== originalDigest(creationAdmissionIdentity(original)) || original.input_digest !== originalDigest(original.request) ||
        original.input_digest !== operation.input_digest || original.provider_snapshot?.digest !== call.provider_snapshot_digest ||
        "kind" in original.request || original.request.pipeline_id !== run.pipeline_id || original.request.pipeline_version !== run.pipeline_version ||
        checkpoint?.task_id !== taskId || checkpoint.pipeline_id !== run.pipeline_id || checkpoint.pipeline_version !== run.pipeline_version ||
        checkpoint.completed_stage !== "resolve_screenplay" || checkpoint.next_stage !== "prepare_assets" || Object.keys(checkpoint.external_task_refs).length ||
        checkpoint.request_sha256 !== original.input_digest || hash(checkpoint.original_request) !== hash(original.request) || await this.cancelled(original)) return undefined;
    const input = shortDramaPipelineInputSchema.safeParse(original.request.input);
    if (input.data?.asset_preparation.image?.selection.provider_id !== "openai-image") return undefined;
    const records = (await events.read(taskId)).flatMap(record => record.kind === "pipeline" && record.task_id === taskId ? [record.event] : []);
    const terminal = records.at(-1), stage = records.findLast(event => event.type === "stage.started" || event.type === "stage.completed");
    if (terminal?.type !== "pipeline.failed" || hash(terminal.error) !== hash(run.error) || stage?.type !== "stage.started" || stage.stage !== "prepare_assets") return undefined;
    const asset = await productionRequests?.pendingAssetImage?.(original, call, signal).catch(() => {
      // When old or damaged evidence cannot identify the asset, keep the original outcome visible.
      signal.throwIfAborted();
      return undefined;
    });
    signal.throwIfAborted();
    return {schema_version:1,code:"IMAGE_RESULT_UNCONFIRMED",task_id:taskId,...(asset?{asset}:{})};
  }

  async retainedAudioSetupFailure(state: import("@onepix/application").CreationStateV2, taskId: TaskId, signal: AbortSignal) {
    const { session, document } = state;
    const operation = state.operations.at(-1);
    const { tasks, checkpoints, events, approved, artifacts, metadata } = this.dependencies;
    if (document.work_kind !== "video" || session.phase !== "working" || session.current_stage !== "final" || session.pending_review ||
        session.execution_policy.mode !== "plan_review" || session.execution_policy.approved_plan_revision === null ||
        operation?.capability !== "short-drama" || operation.stage !== "final" || operation.document_revision !== document.revision ||
        operation.provider_id !== "desktop_pipeline" || operation.provider_receipt !== taskId || !operation.dispatched_at ||
        operation.cancel_requested_at || operation.late_outcome || operation.provider_calls?.length ||
        operation.observed_cost_microunits !== undefined || operation.outcome?.actual_cost_microunits !== undefined ||
        !["failed", "running", "unknown"].includes(operation.status) || operation.outcome?.status !== operation.status ||
        operation.outcome.provider_receipt !== taskId || !checkpoints || !events || !approved?.verifyResume) return undefined;
    signal.throwIfAborted();
    const taskSessionId = session.task_session_id;
    const [run, original, checkpoint, currentMetadata] = await Promise.all([
      tasks.loadRun(taskId), this.admissions.get(operation.id), checkpoints.load(taskId), metadata.get(taskSessionId),
    ]);
    if (currentMetadata?.project_id !== session.project_id || currentMetadata?.run_task_ids.at(-1) !== taskId || currentMetadata.current_planning_operation_id ||
        run?.task_id !== taskId || run.pipeline_id !== "short-drama" || run.status !== "failed" ||
        run.error?.code !== "WORKFLOW_FAILED" || run.error.retryable || run.provider_invocation_scope !== "agent-interactive" ||
        run.origin?.kind !== "creation" || run.origin.task_session_id !== taskSessionId || run.origin.operation_id !== operation.id ||
        operation.outcome.status === "failed" && (operation.outcome.error?.code !== run.error.code || operation.outcome.error.retryable) ||
        !original || original.source.kind !== "approved_plan" || original.series_parent || original.batch_parent || original.batch_budget_owner ||
        original.task_id !== taskId || original.operation_id !== operation.id || original.task_session_id !== taskSessionId ||
        original.scope !== session.scope || original.project_id !== session.project_id || original.input_revision !== operation.input_revision ||
        currentMetadata.current_agent_session_id !== original.source.bundle.agent_session_id ||
        original.source.plan_revision !== session.execution_policy.approved_plan_revision || hash(original.document) !== hash(document) ||
        original.identity_digest !== originalDigest(creationAdmissionIdentity(original)) || original.input_digest !== originalDigest(original.request) ||
        original.input_digest !== operation.input_digest || operation.admission_digest && operation.admission_digest !== original.identity_digest ||
        hash(operation.authorization) !== hash(creationAdmissionAuthorization(original)) || !original.provider_snapshot ||
        "kind" in original.request || original.request.pipeline_id !== run.pipeline_id || original.request.pipeline_version !== run.pipeline_version ||
        checkpoint?.task_id !== taskId || checkpoint.pipeline_id !== run.pipeline_id || checkpoint.pipeline_version !== run.pipeline_version ||
        checkpoint.completed_stage !== null || checkpoint.next_stage !== "setup_environment" || Object.keys(checkpoint.external_task_refs).length ||
        !checkpoint.original_request || checkpoint.request_sha256 !== original.input_digest || hash(checkpoint.original_request) !== hash(original.request) ||
        state.operations.slice(0, -1).some(row => row.provider_receipt === taskId || row.provider_calls?.some(call => call.provider_task_id === taskId))) return undefined;

    const input = shortDramaPipelineInputSchema.safeParse(original.request.input);
    const context = shortDramaContextSchema.safeParse(checkpoint.context);
    if (!input.success || !context.success || input.data.retained_export || input.data.screenplay.kind !== "inline" ||
        hash(input.data.work) !== hash({ id: document.id, revision: document.revision, digest: originalDigest(document) })) return undefined;
    const providerId = original.provider_snapshot.id;
    const initial = await createShortDramaDefinition({provider_snapshot:{provider_snapshot_id:providerId,provider_snapshot_sha256:providerId.slice("provider_snapshot_".length)}})
      .createContext(input.data, {taskId} as never);
    if (hash(context.data) !== hash(initial) || await this.cancelled(original)) return undefined;

    const journal = await events.read(taskId);
    if (journal.some(row => row.task_id !== taskId || row.kind === "trace" && !(
      ["pipeline.started", "pipeline.resumed", "pipeline.failed"].includes(row.event.name) ||
      row.event.name === "stage.attempt.started" && row.event.attributes.stage === "setup_environment"))) return undefined;
    const attempts = journal.flatMap(row => row.kind === "pipeline" ? [row.event] : []);
    if (!attempts.length || attempts.length % 3 !== 0 || attempts.some((event, index) => {
      if (index % 3 === 0) return event.type !== (index === 0 ? "pipeline.started" : "pipeline.resumed") ||
        event.pipeline_id !== run.pipeline_id || event.pipeline_version !== run.pipeline_version;
      if (index % 3 === 1) return event.type !== "stage.started" || event.stage !== "setup_environment";
      return event.type !== "pipeline.failed" || hash(event.error) !== hash(run.error);
    }) || (await artifacts.list(taskId)).length) return undefined;

    const producer = state.operations.slice(0, -1).findLast(row => row.status === "succeeded" && row.provider_id === "desktop_pipeline" &&
      row.outcome?.status === "succeeded" && !row.outcome.stage_preview && row.outcome.artifacts.some(ref => ref.kind === "video") &&
      state.receipts.some(receipt => receipt.operation_id === `adopt_${hash(row.id)}` && receipt.phase === "completed" && receipt.current_stage === "final"));
    const previousTask = producer?.provider_receipt;
    if (!producer || !previousTask || !currentMetadata.run_task_ids.includes(previousTask) || producer.cancel_requested_at ||
        producer.outcome?.status !== "succeeded" || producer.outcome.provider_receipt !== previousTask || producer.late_outcome ||
        producer.provider_calls?.some(call => call.status === "unknown" || call.status === "dispatched")) return undefined;
    const adoption = state.receipts.find(row => row.operation_id === `adopt_${hash(producer.id)}`)!;
    if (adoption.document_revision <= producer.document_revision || adoption.document_revision >= document.revision) return undefined;
    const [priorRun, base] = await Promise.all([tasks.loadRun(previousTask), this.sessions.store.getDocument(taskSessionId, adoption.document_revision)]);
    if (priorRun?.task_id !== previousTask || priorRun.status !== "completed" || priorRun.origin?.kind !== "creation" ||
        priorRun.origin.task_session_id !== taskSessionId || priorRun.origin.operation_id !== producer.id ||
        base?.work_kind !== "video" || base.id !== document.id || !producer.outcome.artifacts.some(ref => ref.kind === "video" && ref.task_id === previousTask &&
          base.artifacts.some(item => item.kind === "video" && item.digest === ref.digest && hash(item.content) === hash(ref))) ||
        !matchesRetainedAudioDelta(base, document)) return undefined;
    try { await approved.verifyResume(original); }
    catch (error) {
      if (error instanceof Error && error.message === "creation_approved_recovery_binding_mismatch") return undefined;
      throw error;
    }
    signal.throwIfAborted();
    return { document_revision: base.revision, document_digest: originalDigest(base), operation_id: operation.id };
  }

  async reconcileRetainedAudioSetupFailure(state: import("@onepix/application").CreationStateV2, taskId: TaskId,
    proof: NonNullable<Awaited<ReturnType<DesktopCreationEntry["retainedAudioSetupFailure"]>>>, signal: AbortSignal) {
    const taskSessionId = state.session.task_session_id;
    const owner = this.recoveryAdmission();
    const activeSignal = owner ? AbortSignal.any([signal, owner.signal]) : signal;
    return this.controller.reconcileSubmitted(taskSessionId, proof.operation_id, {
      signal: activeSignal,
      verify: async () => {
        activeSignal.throwIfAborted();
        await owner?.verify();
        const current = await this.sessions.get(taskSessionId);
        const observed = current?.revision === state.revision ? await this.retainedAudioSetupFailure(current, taskId, activeSignal) : undefined;
        if (!observed || hash(observed) !== hash(proof))
          throw Object.assign(Error("creation_retained_audio_setup_changed"), {code:"REVISION_CONFLICT"});
      },
      ...(owner?.assertActive ? {assertActive:owner.assertActive} : {}),
    });
  }

  /** Resume a pristine setup or prepared checkpoint under its original approval. */
  async resumePreparedPipeline(taskSessionId: string, taskId: TaskId, signal: AbortSignal, accepted: () => Promise<void>): Promise<boolean> {
    const { checkpoints, approved, tasks, inputs, productionPhase } = this.dependencies;
    if (!checkpoints || !approved?.resume) return false;
    const run = await tasks.loadRun(taskId);
    if (seriesScriptConfigurationFailure(run)) return this.resumeRetainedSeriesScripts(taskSessionId, taskId, signal, accepted);
    if (!inputs) return false;
    if (run?.status !== "failed" || !["standard","short-drama"].includes(run.pipeline_id) ||
        run.origin?.kind !== "creation" || run.origin.task_session_id !== taskSessionId) return false;
    const original = await this.originalAdmission(taskId);
    const checkpoint = await checkpoints.load(taskId);
    const standardPreparation = run.pipeline_id === "standard" && checkpoint?.completed_stage === "initialize_storyboard" && checkpoint.next_stage === "prepare_production";
    const beforeSetup = checkpoint?.completed_stage === null && checkpoint.next_stage === "setup_environment";
    const imageStage = run.pipeline_id === "short-drama" && run.error?.code === "CONFIG_MISSING" && !run.error.retryable &&
      ["Vision provider configuration or request is invalid (phase: connect)",
       "Vision provider configuration or request is invalid (phase: configure)"].includes(run.error.message)
      ? checkpoint?.completed_stage === "resolve_screenplay" && checkpoint.next_stage === "prepare_assets" ? "prepare_assets"
        : checkpoint?.completed_stage === "synthesize_dialogue" && checkpoint.next_stage === "plan_storyboards" ? "plan_storyboards" : undefined
      : undefined;
    const legacyImage = imageStage && run.error?.message === "Vision provider configuration or request is invalid (phase: connect)";
    const beforeDialogue = checkpoint?.completed_stage === "prepare_assets" && checkpoint.next_stage === "synthesize_dialogue";
    const beforeProduction = checkpoint?.completed_stage === "plan_storyboards" && checkpoint.next_stage === "prepare_production";
    const beforeVideo = checkpoint?.completed_stage === "prepare_production" && checkpoint.next_stage === "produce_assets";
    const standardProduction = run.pipeline_id === "standard" && beforeVideo;
    if (run.pipeline_id === "standard" && !standardPreparation && !standardProduction) return false;
    const expectedErrors = standardProduction ? ["WORKFLOW_FAILED", "PROVIDER_RATE_LIMITED"] : [imageStage ? "CONFIG_MISSING" : beforeDialogue ? "PROVIDER_REJECTED" : "WORKFLOW_FAILED"];
    if (!original || original.source.kind !== "approved_plan" || original.series_parent || !checkpoint?.original_request ||
        !standardPreparation && !beforeSetup && !imageStage && !beforeDialogue && !beforeProduction && !beforeVideo || Object.keys(checkpoint.external_task_refs).length ||
        !expectedErrors.includes(run.error?.code ?? "") ||
        checkpoint.request_sha256 !== original.input_digest || hash(checkpoint.original_request) !== hash(original.request)) return false;
    let state = await this.sessions.get(taskSessionId);
    let operation = state?.operations.at(-1);
    const calls = operation?.provider_calls;
    // The original run can still be stopped when the host exits after accepting recovery.
    const interruptedImageHandoff = Boolean(imageStage && !legacyImage && operation?.status === "running" &&
      operation.outcome?.status === "running" && operation.outcome.provider_receipt === taskId);
    if (!state || !operation || operation.id !== original.operation_id || operation.status !== "failed" && !interruptedImageHandoff ||
        (beforeVideo ? !productionPhase || !state.production_phase?.production : hash(state.document) !== hash(original.document))) return false;
    if (beforeSetup && (state.session.execution_policy.mode !== "plan_review" ||
        state.session.execution_policy.approved_plan_revision !== original.source.plan_revision ||
        await this.retainedAudioSetupFailure(state, taskId, signal))) return false;
    const unresolved=imageStage?calls?.filter(call=>call.status!=="succeeded"):undefined;
    const refusedImageCall=unresolved?.[0];
    if (imageStage) {
      if (!refusedImageCall || unresolved?.length!==1 || legacyImage&&imageStage==="prepare_assets"&&calls?.length!==1 ||
          refusedImageCall.capability!=="image" || refusedImageCall.provider_task_id!==taskId ||
          refusedImageCall.provider_snapshot_digest !== original.provider_snapshot?.digest || refusedImageCall.actual_cost_microunits !== undefined ||
          !(legacyImage && refusedImageCall.status === "unknown" && !refusedImageCall.result_ref ||
            refusedImageCall.status === "failed" && refusedImageCall.result_ref?.task_id === taskId) ||
          calls?.some(call=>call!==refusedImageCall&&(!["image","speech"].includes(call.capability)||call.provider_task_id!==taskId||
            call.provider_snapshot_digest!==original.provider_snapshot?.digest||call.result_ref?.task_id!==taskId))) return false;
    } else if (standardPreparation || beforeSetup) {
      if (calls?.length) return false;
    } else {
      const recoverableCalls = calls?.length && calls.every(call => {
        if (call.provider_task_id !== taskId || call.provider_snapshot_digest !== original.provider_snapshot?.digest || call.result_ref?.task_id !== taskId) return false;
        if (standardProduction) return call.status === "succeeded" || call.capability === "video" && call.status === "failed";
        return ["image", "speech"].includes(call.capability) && (call.status === "succeeded" || beforeDialogue && call.capability === "speech" && call.status === "failed");
      });
      if (!recoverableCalls) return false;
    }
    if(beforeDialogue&&(!inputs.resolve||!calls?.some(call=>call.capability==="speech"&&call.status==="failed")))return false;
    const textOnlyPreflight = run.error?.code === "WORKFLOW_FAILED" && !!calls?.length &&
      calls.every(call => call.capability === "text" && call.status === "succeeded");
    if (standardProduction && ((!textOnlyPreflight && (!inputs.resolve || !calls?.some(call => call.status === "failed"))) || !state.production_phase?.checkpoint ||
        hash(state.production_phase.checkpoint) !== hash(checkpoint))) return false;
    let verifyPreparation: (() => Promise<void>) | undefined;
    let legacyImageRejection: ReturnType<typeof legacyOpenAiImageMultipartFailure> | undefined;
    if (standardPreparation || standardProduction || beforeSetup || imageStage || beforeDialogue) {
      if (!approved.verifyResume || !original.provider_snapshot || "kind" in original.request || original.request.pipeline_id !== run.pipeline_id ||
          run.task_id !== taskId || run.origin.operation_id !== operation.id || original.task_id !== taskId || original.task_session_id !== taskSessionId ||
          checkpoint.task_id !== taskId || checkpoint.pipeline_id !== run.pipeline_id || checkpoint.pipeline_version !== run.pipeline_version ||
          run.pipeline_version !== original.request.pipeline_version ||
          !interruptedImageHandoff && (operation.outcome?.status !== "failed" || operation.outcome.error?.code !== run.error?.code) ||
          state.operations.some(row => row.id !== original.operation_id && (["dispatched", "running", "unknown"].includes(row.status) ||
            row.provider_calls?.some(call => call.provider_task_id === taskId)))) return false;
      const reference = original.provider_snapshot;
      let verifyCheckpoint: ((snapshot: ProviderConfigSnapshot) => Promise<void>) | undefined;
      if (run.pipeline_id === "standard") {
        const context = standardContextSchema.safeParse(checkpoint.context);
        if (!context.success) return false;
        const data = context.data;
        if (!data.storyboard || data.task_id !== taskId || data.provider_snapshot?.provider_snapshot_id !== reference.id ||
            hash(data.input) !== hash(original.request.input) || Boolean(data.production_preparation) !== standardProduction || data.composition ||
            data.inventory.length || data.final_video || data.final_probe) return false;
        const events = this.dependencies.events;
        if (!events) return false;
        verifyCheckpoint = async snapshot => {
          const records = (await events.read(taskId)).filter(record => record.task_id === taskId && record.kind === "pipeline");
          const end = records.at(-1);
          const stage = records.findLast(record => record.kind === "pipeline" && (record.event.type === "stage.started" || record.event.type === "stage.completed"));
          if (end?.kind !== "pipeline" || end.event.type !== "pipeline.failed" || hash(end.event.error) !== hash(run.error) ||
              stage?.kind !== "pipeline" || stage.event.type !== "stage.started" || stage.event.stage !== checkpoint.next_stage ||
              standardPreparation && records.some(record => record.kind === "pipeline" && record.event.type === "stage.started" && record.event.stage === "produce_assets"))
            throw Error("creation_original_run_not_resumable");
          if (standardProduction) {
            for (const call of calls!) {
              if (call.status === "failed") await verifyCreationProviderRetryableRejection({call,snapshot,resolve:inputs.resolve!}, signal, () => this.dependencies.clock.now().getTime());
              else await inputs.verify(call.result_ref!);
            }
          }
        };
      } else {
        const context = shortDramaContextSchema.safeParse(checkpoint.context);
        if (!context.success) return false;
        const drama=shortDramaPipelineInputSchema.parse(original.request.input);
        const initial = await createShortDramaDefinition({provider_snapshot:{provider_snapshot_id:reference.id,provider_snapshot_sha256:reference.id.slice("provider_snapshot_".length)}})
          .createContext(drama, {taskId} as never);
        if(beforeSetup){if(hash(context.data)!==hash(initial))return false;}
        else if(imageStage && refusedImageCall){
          const storyboard=imageStage==="plan_storyboards";
          const reason=storyboard?"legacy-openai-image-multipart-overflow":"legacy-openai-image-multipart-line-feed";
          const {prepared_style:_style,prepared_recipes:_recipes,screenplay,assets,dialogue,...remaining}=context.data;
          const events=this.dependencies.events,requests=this.dependencies.productionRequests;
          if(!screenplay||(storyboard?!assets||!dialogue:assets||dialogue)||hash({...remaining,screenplay:null,assets:null,dialogue:null})!==hash(initial)||
              !events||!requests||!inputs.resolve||legacyImage&&!inputs.retain||!legacyImage&&!requests.imageRequestForRecovery)return false;
          const selected=(storyboard?drama.storyboard:drama.asset_preparation.image)?.selection;
          if(selected?.provider_id !== "openai-image")return false;
          verifyCheckpoint=async snapshot=>{
            const records=(await events.read(taskId)).filter(record=>record.task_id===taskId&&record.kind==="pipeline");
            const end=records.at(-1),stage=records.findLast(record=>record.kind==="pipeline"&&(record.event.type==="stage.started"||record.event.type==="stage.completed"));
            const start=records[0],stageEvents=records.filter(record=>record.kind==="pipeline"&&
              (record.event.type==="stage.started"||record.event.type==="stage.completed")&&record.event.stage===imageStage);
            if(start?.kind!=="pipeline"||start.event.type!=="pipeline.started"||start.event.pipeline_id!==run.pipeline_id||start.event.pipeline_version!==run.pipeline_version||
                legacyImage&&(!storyboard&&records.some(record=>record.kind==="pipeline"&&record.event.type==="pipeline.resumed")||stageEvents.length!==1)||
                end?.kind!=="pipeline"||end.event.type!=="pipeline.failed"||hash(end.event.error)!==hash(run.error)||stage?.kind!=="pipeline"||stage.event.type!=="stage.started"||stage.event.stage!==imageStage)throw Error("creation_original_run_not_resumable");
            const nodeKind=storyboard?"storyboard":"asset-view";
            const request=legacyImage ? await requests.legacyImageEditRequest(original,refusedImageCall,signal,nodeKind)
              : await requests.imageRequestForRecovery!(original,refusedImageCall,signal,nodeKind);
            if(hash(request.selection)!==hash(selected))throw Error("creation_provider_selection_invalid");
            if(legacyImage)legacyImageRejection=legacyOpenAiImageMultipartFailure(refusedImageCall,snapshot,request,reason);
            if(refusedImageCall.status==="failed")await verifyCreationProviderLocalUnsent({call:refusedImageCall,snapshot,request,resolve:inputs.resolve!,...(legacyImage?{expectedLegacyReason:reason}:{expectedOpenAiImage:true})},signal);
            await inputs.verify(screenplay);
            if(assets)await inputs.verify(assets);
            if(dialogue)await inputs.verify(dialogue);
            for(const call of calls??[])if(call!==refusedImageCall)await inputs.verify(call.result_ref!);
            for(const input of request.inputs)await inputs.verify(resourceRefSchema.parse(input.resource));
          };
        }
        else{
          const {prepared_style:_style,prepared_recipes:_recipes,...remaining}=context.data;
          if(!remaining.screenplay||!remaining.assets||hash({...remaining,screenplay:null,assets:null})!==hash(initial))return false;
          verifyCheckpoint = async snapshot => {
            for(const call of calls??[])if(call.status==="failed")await verifyCreationProviderLocalUnsent({call,snapshot,resolve:inputs.resolve!},signal);else await inputs.verify(call.result_ref!);
            await inputs.verify(remaining.screenplay!);await inputs.verify(remaining.assets!);
          };
        }
      }
      const loadSnapshot = async () => {
        const snapshot = await this.dependencies.savedSnapshots?.loadForTask(taskId);
        if (!snapshot || snapshot.snapshot_id !== reference.id || originalDigest(snapshot) !== reference.digest) throw Error("creation_original_snapshot_unavailable");
        return snapshot;
      };
      verifyPreparation = async () => {
        const snapshot = await loadSnapshot();
        await verifyCheckpoint?.(snapshot);
        await approved.verifyResume!(original);
        signal.throwIfAborted();
      };
      await verifyPreparation();
    }
    const capability=operation.capability;
    const service = new CreationOperationService({ admission: this.recoveryAdmission(), store: this.sessions.store, clock: this.dependencies.clock,
      ...(beforeVideo && productionPhase ? { verifyProviderPhase: (state: import("@onepix/application").CreationStateV2) => productionPhase.verify(original, state, "recovery", signal) } : {}),
      authorization: { resolve: async () => ({ scope: original.scope, ...(original.project_id ? { project_id: original.project_id } : {}),
        capabilities: [capability], ...creationAdmissionAuthorization(original) }) },
      port: { id: "desktop_pipeline", supports_idempotency_lookup: false, submit: async () => { throw Error("creation_provider_outer_submit_forbidden"); }, lookup: async () => ({ status: "unknown" }) },
    });
    if(refusedImageCall?.status==="unknown"){
      if(!legacyImageRejection||!inputs.retain||await this.cancelled(original)||
          (await this.sessions.get(taskSessionId))?.revision!==state.revision||hash(await tasks.loadRun(taskId))!==hash(run)||hash(await checkpoints.load(taskId))!==hash(checkpoint))return false;
      const result_ref=await inputs.retain(taskId,legacyImageRejection);
      await service.settleProviderCall({task_session_id:taskSessionId,operation_id:operation.id,call_id:refusedImageCall.id,request_digest:refusedImageCall.request_digest,status:"failed",result_ref});
      state=await this.sessions.get(taskSessionId);
      operation=state?.operations.at(-1);
      if(!state||operation?.id!==original.operation_id)return false;
    }
    const stoppedRevision=state.revision;
    const stoppedOperation=operation;
    await service.beginNativePipelineRecovery({ task_session_id: taskSessionId, operation_id: operation.id, provider_task_id: taskId }, async (current, owned) => {
      signal.throwIfAborted();
      if (current.revision !== stoppedRevision || originalDigest(owned) !== originalDigest(stoppedOperation) || hash(await tasks.loadRun(taskId)) !== hash(run) ||
          hash(await checkpoints.load(taskId)) !== hash(checkpoint) || await this.cancelled(original)) throw Error("creation_original_run_not_resumable");
      if (verifyPreparation) {
        if (hash(await this.originalAdmission(taskId)) !== hash(original)) throw Error("creation_original_run_not_resumable");
        await verifyPreparation();
      }
      if(!imageStage && !beforeDialogue && !standardProduction)for (const call of calls ?? []) await inputs.verify(call.result_ref!);
      signal.throwIfAborted();
    });
    await accepted();
    if(verifyPreparation)await verifyPreparation();
    await approved.resume(original);
    await this.controller.recover(taskSessionId, operation.id, this.recoveryAdmission());
    return true;
  }

  private async resumeRetainedSeriesScripts(taskSessionId: string, taskId: TaskId, signal: AbortSignal, accepted: () => Promise<void>): Promise<boolean> {
    const { approved, ownership, series, tasks } = this.dependencies;
    if (!approved?.resume || !approved.verifyResume || !series?.canReusePriorScripts || !series.resumeRoot) return false;
    const { resume, verifyResume } = approved, { canReusePriorScripts, resumeRoot } = series;
    const continueFromCheckpoint = async (active: AbortSignal) => {
      const run = await tasks.loadRun(taskId);
      if (!run || run.origin?.kind !== "creation" || run.origin.task_session_id !== taskSessionId || !seriesScriptConfigurationFailure(run)) return false;
      const original = await this.originalAdmission(taskId);
      const state = await this.sessions.get(taskSessionId);
      if (!original || !state) return false;
      const stopped = await readTerminalSeriesScriptFailure(this.dependencies, original, state, run, active);
      if (!stopped || !await canReusePriorScripts(original, active)) return false;
      await verifyResume(original);
      if (stopped.call.status === "unknown" && !await this.reconcileTerminalProviderFailure(taskSessionId, taskId, active)) return false;
      if (await this.cancelled(original) || originalDigest(await tasks.loadRun(taskId)) !== originalDigest(run) ||
          originalDigest(await this.dependencies.checkpoints?.load(taskId)) !== originalDigest(stopped.checkpoint)) return false;
      active.throwIfAborted();
      await resumeRoot(original, active);
      try {
        await accepted();
        await resume(original);
      } finally {
        await this.controller.recover(taskSessionId, original.operation_id, this.recoveryAdmission());
      }
      return true;
    };
    return ownership ? ownership.withTask(taskId, signal, continueFromCheckpoint) : continueFromCheckpoint(signal);
  }
  /** Native-only derivation; callers cannot submit a model-authored child admission or replacement allowance. */
  async startSeriesChild(rootTaskId:string,plan:ResourceRef,nodeId:string,signal:AbortSignal,recoveringCheckpoint=false):Promise<void>{
    const d = this.dependencies, series = d.series;
    if (!series) throw Error("series_child_native_authority_required");
    const prepared = await series.prepare(rootTaskId,plan,nodeId,signal);
    const {input,root,policy,series_id} = prepared;
    const snapshot = await d.savedSnapshots?.loadForTask(root.task_id);
    if(!snapshot||!root.provider_snapshot||snapshot.snapshot_id!==root.provider_snapshot.id||originalDigest(snapshot)!==root.provider_snapshot.digest)throw Error("series_root_snapshot_unavailable");
    const operate = async (active: AbortSignal) => {
      await prepared.initialize(active);
      const retained = await d.snapshots.retainForTasks([input.task_id],"direct",{recoverySnapshot:snapshot});
      try {
        await retained.activate();
        this.#ownedPins.add(input.task_id);
        const run = await d.tasks.loadRun(input.task_id), previous = await this.originalAdmission(input.task_id);
        const resumable = run && previous && (["interrupted","failed","awaiting_review"].includes(run.status) ||
          recoveringCheckpoint && ["pending","running"].includes(run.status));
        if (recoveringCheckpoint && !resumable) throw Error("series_checkpoint_recovery_original_run_required");
        if (resumable) {
          await series.verify(previous,active);
          await this.resume(input.task_id,input.task_session_id);
        } else {
          await this.controller.startDirect(input,this.recoveryAdmission(),undefined,policy);
        }
        await this.#completion.get(input.task_id);
        await this.controller.recover(input.task_session_id,input.operation_id,this.recoveryAdmission());
      } finally {
        this.#ownedPins.delete(input.task_id);
        await retained.release({preserveSnapshots:true});
      }
    };
    const owner = d.ownership;
    const runTask = (active: AbortSignal) => owner ? owner.withTask(input.task_id,active,operate) : operate(active);
    // A new child has no session or admission from which to resolve its episode.
    // Use the already authenticated parent plan before creating that child.
    // Checkpoint recovery takes these leases before reopening the original run.
    if (!recoveringCheckpoint && input.request.pipeline_id === "short-drama" && d.withSeriesEpisodeIteration) {
      return d.withSeriesEpisodeIteration(root.task_session_id,series_id,nodeId,signal,active =>
        owner ? owner.withSession(input.task_session_id,active,runTask) : runTask(active));
    }
    return runTask(signal);
  }
  private async startSeriesRecovery(
    recovery: NonNullable<Awaited<ReturnType<NonNullable<DesktopCreationEntryDependencies["seriesRecovery"]>["prepare"]>>>,
    signal: AbortSignal,
  ): Promise<void> {
    const d = this.dependencies;
    const { input, provider } = recovery;
    const start = async () => {
      await recovery.assertCurrent();
      const run = await d.tasks.loadRun(input.task_id);
      if (run) {
        const admitted = await this.originalAdmission(input.task_id);
        if (!admitted || admitted.operation_id !== input.operation_id || admitted.task_session_id !== input.task_session_id ||
            originalDigest(admitted.request) !== originalDigest(input.request)) throw Error("series_recovery_successor_conflict");
        if (run.status === "pending" || run.status === "running" || run.status === "interrupted" ||
            (run.status === "failed" && run.error?.retryable)) {
          await this.resumeOwned(input.task_id, input.task_session_id);
        } else if (run.status === "completed") {
          await this.controller.recover(input.task_session_id, input.operation_id, this.recoveryAdmission());
        }
        return;
      }
      let workspace = await d.workspaces.load(input.task_id);
      if (!workspace) {
        if (!d.workspaces.create || !input.project_id) throw Error("series_recovery_workspace_unavailable");
        const now = d.clock.now().toISOString();
        workspace = {
          schema_version: 1, task_id: input.task_id, display_title: input.document.brief.title,
          output_policy: "project", project_id: input.project_id, created_at: now, updated_at: now,
        };
        await d.workspaces.create(workspace);
      }
      if (workspace.task_id !== input.task_id || workspace.project_id !== input.project_id ||
          workspace.output_policy !== "project") throw Error("series_recovery_workspace_conflict");
      await this.bind(input.task_id, workspace, input.task_session_id);
      const retained = await d.snapshots.retainForTasks([input.task_id], "direct", { recoverySnapshot: provider });
      try {
        await retained.activate();
        this.#ownedPins.add(input.task_id);
        await recovery.assertCurrent();
        await this.controller.startDirect(input, this.recoveryAdmission());
        await this.#completion.get(input.task_id);
        await this.controller.recover(input.task_session_id, input.operation_id, this.recoveryAdmission());
      } finally {
        this.#ownedPins.delete(input.task_id);
        await retained.release({ preserveSnapshots: true });
      }
    };
    if (d.ownership) await d.ownership.withTask(input.task_id, signal, start);
    else await start();
  }
  async originalCallAllowance(original: CreationCallOwner) {
    if ("source" in original) return creationAdmissionAuthorization(original).parent_allowance;
    const owner = "original_owner" in original ? original.original_owner : undefined;
    if (owner?.source === "admission") {
      // A series child owns its admission and uses the parent series' allowance.
      const admission = await this.admissions.get(owner.operation_id);
      if (!admission || admission.identity_digest !== owner.identity_digest ||
          admission.task_session_id !== original.task_session_id || admission.scope !== original.scope ||
          admission.project_id !== original.project_id || admission.document.id !== original.document.id) {
        throw new CreationSessionError("AUTHORIZATION_DENIED");
      }
      return creationAdmissionAuthorization(admission).parent_allowance;
    }
    return {schema_version:1 as const, owner_id:owner?.identity_digest ?? original.identity_digest, version:0, ...original.budget};
  }
  private callAccountingService(taskSessionId: string, original: CreationCallOwner, budget = original.budget): CreationOperationService {
    return new CreationOperationService({
      store:this.sessions.store, clock:this.dependencies.clock,
      authorization:{resolve:async()=>{
        const state = await this.sessions.get(taskSessionId);
        if (!state || state.session.scope !== original.scope || state.session.project_id !== original.project_id) {
          throw new CreationSessionError("AUTHORIZATION_DENIED");
        }
        const originalAllowance = await this.originalCallAllowance(original);
        return {
          scope:original.scope, ...(original.project_id ? {project_id:original.project_id} : {}), capabilities:[],
          input_revision:state.document.revision,
          approved_plan_revision:state.session.execution_policy.mode === "plan_review" ? state.session.execution_policy.approved_plan_revision : null,
          parent_allowance:state.parent_allowance ?? originalAllowance, allowance_owner_digest:originalAllowance.owner_id,
          ...("original_owner" in original ? {grant_digest:original.identity_digest} : {}), ...budget,
        };
      }},
      port:{id:"desktop_pipeline",supports_idempotency_lookup:false,submit:async()=>{throw Error("creation_model_accounting_transport_forbidden");},lookup:async()=>({status:"unknown"})},
    });
  }
  async checkModelCapacity(original:CreationCallOwner,count:number):Promise<void>{
    await this.callAccountingService(original.task_session_id,original).checkModelCapacity(original.task_session_id,count);
  }
  async reserveModelCall(input:Parameters<CreationOperationService["reserveModelCall"]>[0], original: CreationCallOwner, budget=original.budget):Promise<void>{
    if(input.task_session_id!==original.task_session_id)throw Error("creation_model_budget_owner_mismatch");
    await this.callAccountingService(input.task_session_id,original,budget).reserveModelCall(input);
  }
  async reconcileTerminalProviderFailure(taskSessionId: string, taskId: TaskId, signal: AbortSignal): Promise<boolean> {
    const { events, savedSnapshots, tasks } = this.dependencies;
    if (!events) return false;
    const run = await tasks.loadRun(taskId);
    if (run?.task_id !== taskId || run.origin?.kind !== "creation" || run.origin.task_session_id !== taskSessionId ||
        run.status !== "failed") return false;
    if (seriesScriptConfigurationFailure(run)) {
      const original = await this.originalAdmission(taskId), state = await this.sessions.get(taskSessionId);
      if (!original || !state) return false;
      const evidence = await readTerminalSeriesScriptFailure(this.dependencies, original, state, run, signal);
      if (!evidence || evidence.call.status !== "unknown") return false;
      if (await this.cancelled(original) || (await this.sessions.get(taskSessionId))?.revision !== state.revision ||
          originalDigest(await tasks.loadRun(taskId)) !== originalDigest(run)) return false;
      signal.throwIfAborted();
      await checkCreationCommitAdmission(this.recoveryAdmission());
      // Keep the charge unknown and leave no receipt that could authorize replay of this call.
      await this.callAccountingService(taskSessionId, original).settleProviderCall({ task_session_id: taskSessionId,
        operation_id: evidence.operation.id, call_id: evidence.call.id, request_digest: evidence.call.request_digest, status: "failed" });
      return true;
    }
    if (!["asset-preparation", "short-drama", "standard"].includes(run.pipeline_id)) return false;
    const isImage = run.pipeline_id !== "standard";
    const operationId = run.origin.operation_id;
    const original = await this.originalAdmission(taskId);
    const state = await this.sessions.get(taskSessionId);
    const operation = state?.operations.find(row => row.id === operationId);
    if (original?.task_session_id === taskSessionId && original.task_id === taskId && original.operation_id === operationId &&
        run.error?.code === "PROVIDER_RATE_LIMITED" && operation?.status === "unknown" &&
        operation.outcome?.status === "unknown" && operation.provider_receipt === taskId) {
      const owner = this.recoveryAdmission();
      const admission = {signal:owner ? AbortSignal.any([signal,owner.signal]) : signal,
        verify:async()=>{signal.throwIfAborted();await owner?.verify();signal.throwIfAborted();}, ...(owner?.assertActive ? {assertActive:owner.assertActive} : {})};
      const observed = await this.controller.reconcileSubmitted(original.task_session_id,operationId,admission);
      return observed.status === "failed";
    }
    if (!original || "kind" in original.request || original.task_session_id !== taskSessionId || original.operation_id !== operationId ||
        original.request.pipeline_id !== run.pipeline_id || original.request.pipeline_version !== run.pipeline_version ||
        original.series_parent || original.batch_parent ||
        original.input_digest !== originalDigest(original.request) || original.identity_digest !== originalDigest(creationAdmissionIdentity(original)) ||
        operation?.status !== "failed" || operation.outcome?.status !== "failed" || operation.outcome.error?.code !== "PROVIDER_REJECTED" ||
        operation.provider_receipt !== taskId || operation.input_digest !== original.input_digest || operation.cancel_requested_at) return false;
    const pending = operation.provider_calls?.filter(row => row.status === "unknown" || row.status === "dispatched");
    const call = pending?.[0];
    if (pending?.length !== 1 || call?.status !== "unknown" || call.capability !== (isImage ? "image" : "video") || call.provider_task_id !== taskId ||
        call.provider_snapshot_digest !== original.provider_snapshot?.digest || call.result_ref) return false;
    if (isImage) {
      const snapshot = await savedSnapshots?.loadForTask(taskId);
      if (!snapshot || snapshot.snapshot_id !== original.provider_snapshot?.id || originalDigest(snapshot) !== call.provider_snapshot_digest) return false;
      const selection = terminalArkImageSelection(run, await events.read(taskId), original.request.input);
      if (!selection || !snapshot.profiles.some(profile => profile.profile_id === selection.profile_id &&
          profile.provider_id === selection.provider_id && profile.adapter.id === selection.provider_id)) return false;
    } else {
      const visual = original.request.input.visual;
      const rejection = run.error && safeVideoProviderRejection(run.error);
      if (!visual || typeof visual !== "object" || Array.isArray(visual) || "mode" in visual || "workflow_id" in visual ||
          state?.session.scope !== original.scope || state.session.project_id !== original.project_id ||
          !operation.dispatched_at || operation.provider_id !== "desktop_pipeline" ||
          hash(operation.authorization) !== hash(creationAdmissionAuthorization(original)) ||
          !rejection || !operation.outcome.error.provider_rejection ||
          hash(operation.outcome.error.provider_rejection) !== hash(rejection)) return false;
      const selection = capabilitySelectionSchema.safeParse({ provider_id: visual.provider_id, profile_id: visual.profile_id, model_id: visual.model_id });
      // Settling an observed refusal uses the original admission and receipt;
      // the old runtime snapshot is needed only for executing provider calls.
      if (!selection.success || !isTerminalDashScopeVideoFailure(run, await events.read(taskId), selection.data)) return false;
    }
    signal.throwIfAborted();
    await checkCreationCommitAdmission(this.recoveryAdmission());
    await this.callAccountingService(taskSessionId, original).settleProviderCall({ task_session_id: taskSessionId,
      operation_id: operation.id, call_id: call.id, request_digest: call.request_digest, status: "failed" });
    return true;
  }
  async reserveToolCall(input:Parameters<CreationOperationService["reserveToolCall"]>[0], original: CreationCallOwner):Promise<void>{
    if(input.task_session_id!==original.task_session_id)throw Error("creation_tool_budget_owner_mismatch");
    await this.callAccountingService(input.task_session_id,original).reserveToolCall(input);
  }
  prepareBatchChildren(taskIds: readonly TaskId[], snapshot: ProviderConfigSnapshot | undefined, scope: ProviderInvocationScope, batchId?: TaskId,budgetContext?:{task_session_id:string;creation_authorization?:CreationAuthorizationV1}): object {
    const grant = Object.freeze({});
    this.#batchPins.set(grant, {
      ...(budgetContext?{budgetContext:structuredClone(budgetContext)}:{}),
      tasks: new Set(taskIds),
      snapshot: structuredClone(snapshot),
      scope,
      ...(batchId ? {
        batchId
      } : {})
    });
    return grant;
  }
  async startBatchChild(taskId: TaskId, request: PipelineRequestV1, grant: object): Promise<void> {
    const pin = this.#batchPins.get(grant);
    if (!pin?.tasks.has(taskId)) throw Error("batch_pin_not_owned");
    let batch_parent: CreationPlanInput["batch_parent"];
    let batch_budget_owner:CreationPlanInput["batch_budget_owner"];
    if(pin.scope==="direct"&&pin.budgetContext){
      const original=await this.initializations.get(pin.budgetContext.task_session_id);
      if(!original||original.kind!=="manual"||original.manual_draft?.kind!=="batch"||!pin.batchId)throw Error("batch_budget_owner_missing");
      batch_budget_owner={task_session_id:original.task_session_id,identity_digest:original.identity_digest,batch_id:pin.batchId};
    }
    if (pin.scope === "agent-interactive") {
      if (!pin.batchId) throw Error("approved_batch_parent_missing");
      const parent = await this.admissions.get(`plan_${hash(pin.batchId).slice(0, 40)}`);
      const child_index = [...pin.tasks].indexOf(taskId);
      if (!parent || parent.source.kind !== "approved_plan" || !("kind" in parent.request) || parent.task_id !== pin.batchId) throw Error("approved_batch_parent_missing");
      const expected = `task_${createHash("sha256").update(`${parent.source.bundle.bundle_digest}:child-${child_index}`).digest("hex").slice(0, 26)}`;
      if (expected !== taskId) throw Error("approved_batch_child_identity_mismatch");
      assertCreationBatchChildRequest(parent.request,child_index,request);
      batch_parent = {
        operation_id: parent.operation_id,
        task_id: parent.task_id,
        bundle_digest: parent.source.bundle.bundle_digest,
        child_index
      };
    }
    const operation = async () => {
      this.#dispatchScopes.set(taskId, pin.scope);
      try {
        await this.startOwned(taskId, request, undefined, {
          ...pin,
          ...(batch_parent ? { batch_parent } : {}),
          ...(batch_budget_owner?{batch_budget_owner}:{})
        },undefined,pin.budgetContext?.creation_authorization);
      } finally {
        this.#dispatchScopes.delete(taskId);
      }
    };
    const owner = this.dependencies.ownership;
    if (!owner) return operation();
    const session = taskSessionIdSchema.parse(`task_session_${hash(taskId).slice(0, 26)}`);
    return owner.withSession(session, new AbortController().signal,
      signal => owner.withTask(taskId, signal, operation));
  }
  async cancel(taskId:TaskId):Promise<void>{
    const owner=this.dependencies.ownership;if(!owner)return this.cancelOwned(taskId);
    const admission=await this.originalAdmission(taskId);if(!admission)throw Error("creation_original_operation_unavailable");
    return owner.withSessionControl(admission.task_session_id,new AbortController().signal,signal=>owner.withTaskControl(taskId,signal,()=>this.cancelOwned(taskId)));
  }
  private async cancelOwned(taskId: TaskId): Promise<void> {
    this.#cancelled.add(taskId);
    const admission = await this.originalAdmission(taskId);
    if (!admission) throw Error("creation_original_operation_unavailable");
    await this.controller.cancel({
      task_session_id: admission.task_session_id,
      operation_id: `cancel_${hash(taskId).slice(0, 40)}`
    });
  }
  async resume(taskId:TaskId,expectedSessionId?:string,publication?:{publicationOnly:string;signal:AbortSignal}):Promise<void>{
    const signal = publication?.signal ?? new AbortController().signal;
    signal.throwIfAborted();
    const owner=this.dependencies.ownership;if(!owner)return this.resumeOwned(taskId,expectedSessionId,signal,publication?.publicationOnly);
    const admission=await this.originalAdmission(taskId);if(!admission)throw Error("creation_original_operation_unavailable");
    const resume = (active:AbortSignal)=>owner.withTask(taskId,active,owned=>this.resumeOwned(taskId,expectedSessionId,owned,publication?.publicationOnly));
    return this.dependencies.withSeriesIteration
      ? this.dependencies.withSeriesIteration(admission.task_session_id,signal,resume)
      : owner.withSession(admission.task_session_id,signal,resume);
  }
  async resumeStoppedComposition(taskSessionId: string, taskId: TaskId, signal: AbortSignal, accepted: () => Promise<void>): Promise<boolean> {
    const resume = async (active: AbortSignal) => {
      const run = await this.dependencies.tasks.loadRun(taskId);
      if (!run || !isStoppedCompositionRun(run) || run.task_id !== taskId || run.origin?.kind !== "creation" ||
          run.origin.task_session_id !== taskSessionId) return false;
      await accepted();
      active.throwIfAborted();
      await this.resumeOwned(taskId, taskSessionId, active);
      return true;
    };
    const owner = this.dependencies.ownership;
    return owner ? owner.withSession(taskSessionId, signal, active => owner.withTask(taskId, active, resume)) : resume(signal);
  }
  /** An unreadable original recovery marker cannot grant a new automatic model dispatch. */
  async isLocalProductionRecovery(admission:CreationAdmissionV2,signal=this.dependencies.resources?.signal??new AbortController().signal):Promise<boolean>{
    if("kind" in admission.request||admission.request.pipeline_id!=="short-drama")return false;
    try{return await this.dependencies.localProductionRecovery?.isLocalOnly(admission,signal)??false;}
    catch{signal.throwIfAborted();return true;}
  }
  async resumeStoppedDramaLocal(taskSessionId: string, taskId: TaskId, signal: AbortSignal, accepted: () => Promise<void>): Promise<boolean> {
    const { ownership } = this.dependencies;
    const resume = async (active: AbortSignal) => {
      const admission = await this.originalAdmission(taskId);
      return admission?.task_session_id === taskSessionId && await this.resumeStoppedDramaLocalOwned(admission, active, accepted);
    };
    return ownership ? ownership.withSession(taskSessionId, signal, active => ownership.withTask(taskId, active, resume)) : resume(signal);
  }
  private async resumeStoppedDramaLocalOwned(admission: CreationAdmissionV2, signal: AbortSignal, accepted?: () => Promise<void>): Promise<boolean> {
    const { task_id: taskId, task_session_id: sessionId, operation_id: operationId } = admission;
    if ("kind" in admission.request || admission.request.pipeline_id !== "short-drama" ||
        !["approved_plan", "stage", "direct"].includes(admission.source.kind) ||
        admission.batch_parent || admission.batch_budget_owner || admission.series_parent) return false;
    const { tasks, checkpoints, localProductionRecovery, approved, kernel } = this.dependencies;
    const checkpoint = await checkpoints?.load(taskId);
    if (checkpoint?.task_id !== taskId || checkpoint.pipeline_id !== "short-drama" ||
        !(checkpoint.completed_stage === "produce_assets" && checkpoint.next_stage === "post_production" ||
          checkpoint.completed_stage === "post_production" && checkpoint.next_stage === "finalize")) return false;
    const run = await tasks.loadRun(taskId);
    if (!run || run.task_id !== taskId || run.pipeline_id !== "short-drama" ||
        run.pipeline_version !== admission.request.pipeline_version || !["failed", "interrupted"].includes(run.status) || run.origin?.kind !== "creation" ||
        run.origin.operation_id !== operationId || run.origin.task_session_id !== sessionId) return false;
    const operation = (await this.sessions.get(sessionId))?.operations.find(row => row.id === operationId);
    const calls = operation?.provider_calls;
    if (!operation?.dispatched_at || operation.cancel_requested_at || !["failed", "unknown", "running", "dispatched"].includes(operation.status) ||
        !calls?.some(call => call.capability === "video") ||
        !calls.every(call => call.provider_task_id === taskId && call.status === "succeeded" && call.result_ref?.task_id === taskId)) return false;
    const resume = admission.source.kind === "approved_plan"
      ? (approved?.resume ? () => approved.resume!(admission) : undefined)
      : (kernel.resume ? () => kernel.resume!(taskId) : undefined);
    if (!resume) throw Error("creation_original_resume_unavailable");
    if (!localProductionRecovery) throw Error("creation_local_production_recovery_unavailable");
    await localProductionRecovery.resumeOwner(admission, signal);
    const state = await this.sessions.get(sessionId);
    const current = state?.operations.find(row => row.id === operationId);
    if (!current?.dispatched_at || !["running", "dispatched"].includes(current.status) || current.cancel_requested_at ||
        hash(current.provider_calls) !== hash(calls) || await this.cancelled(admission) ||
        hash(await tasks.loadRun(taskId)) !== hash(run) || hash(await checkpoints?.load(taskId)) !== hash(checkpoint)) {
      throw Error("creation_original_run_not_resumable");
    }
    signal.throwIfAborted();
    await accepted?.();
    if (accepted && (hash(await this.sessions.get(sessionId)) !== hash(state) || await this.cancelled(admission) ||
        hash(await tasks.loadRun(taskId)) !== hash(run) || hash(await checkpoints?.load(taskId)) !== hash(checkpoint))) {
      throw Error("creation_original_run_not_resumable");
    }
    signal.throwIfAborted();
    await resume();
    await this.controller.recover(sessionId, operationId, this.recoveryAdmission());
    return true;
  }
  private async resumeOwned(taskId: TaskId, expectedSessionId?: string, signal = new AbortController().signal,
      publicationOnly?:string): Promise<void> {
    const admission = await this.originalAdmission(taskId);
    if (!admission) throw Error("creation_original_operation_unavailable");
    if (expectedSessionId !== undefined && admission.task_session_id !== expectedSessionId) throw Error("admission_owner_mismatch");
    if (publicationOnly !== undefined && (publicationOnly !== admission.identity_digest ||
        admission.source.kind !== "direct" || "kind" in admission.request || admission.request.pipeline_id !== "image-to-video")) {
      throw Error("publication_admission_mismatch");
    }
    // Join the original yielded execution before requesting the same coordinator run.
    try {
      await this.#completion.get(taskId);
    } catch (error) {
      const stopped = await this.dependencies.tasks.loadRun(taskId);
      // The durable stopped run is still authenticated below. A rejected prior
      // worker must not bypass recovery, or authorize a still-running worker.
      if (!stopped || !["failed", "interrupted"].includes(stopped.status)) throw error;
    }
    const waiting=await this.dependencies.tasks.loadRun(taskId);
    if (waiting?.pipeline_id==="image-to-video" && waiting.origin?.kind==="creation" &&
        waiting.origin.operation_id===admission.operation_id && !admission.series_parent && !admission.batch_parent &&
        !admission.batch_budget_owner && this.dependencies.recoverVideoPublication) {
      if (waiting.status==="completed") return;
      const checkpoint=waiting.status==="failed" && waiting.error?.code==="WORKFLOW_FAILED"
        ? await this.dependencies.checkpoints?.load(taskId) : undefined;
      if (checkpoint?.completed_stage==="finalize" && checkpoint.next_stage===null) {
        const state=await this.sessions.get(admission.task_session_id);
        const op=state?.operations.find(row=>row.id===admission.operation_id);
        const snapshot=await this.dependencies.savedSnapshots?.loadForTask(taskId);
        if (!op?.dispatched_at || op.cancel_requested_at || op.status!=="failed" || op.provider_receipt!==taskId ||
            !op.provider_calls?.some(call=>call.capability==="video") ||
            !op.provider_calls.every(call=>call.provider_task_id===taskId && call.status==="succeeded" && call.result_ref?.task_id===taskId) ||
            !snapshot || snapshot.snapshot_id!==admission.provider_snapshot?.id || originalDigest(snapshot)!==admission.provider_snapshot.digest ||
            await this.cancelled(admission)) throw Error("publication_admission_mismatch");
        // Only register the original task artifact. Never replace a later edit
        // or retroactively advance the active conversation.
        await this.dependencies.recoverVideoPublication(taskId,admission.task_session_id,signal);
        return;
      }
    }
    // A changed checkpoint must not turn local publication recovery into a kernel resume.
    if (publicationOnly !== undefined) throw Error("publication_checkpoint_missing");
    if (seriesScriptConfigurationFailure(waiting) && admission.source.kind === "approved_plan") {
      if (await this.resumePreparedPipeline(admission.task_session_id, taskId, signal, async () => {})) return;
      throw Error("series_retained_scripts_unavailable");
    }
    if (waiting?.status === "failed" && waiting.pipeline_id === "short-drama" && waiting.error?.code === "WORKFLOW_FAILED" && admission.source.kind === "approved_plan") {
      const state = await this.sessions.get(admission.task_session_id);
      if (state && await this.retainedAudioSetupFailure(state, taskId, signal)) throw Error("creation_retained_audio_requires_new_intent");
    }
    if (await this.resumeStoppedDramaLocalOwned(admission, signal)) return;
    if (!waiting && await this.resumeUnsubmittedApproved(admission.task_session_id, taskId, signal)) return;
    if (waiting?.status === "failed" && waiting.pipeline_id === "short-drama" && waiting.error?.code === "CONFIG_MISSING" &&
        await this.resumePreparedPipeline(admission.task_session_id, taskId, signal, async () => {})) return;
    const revalidate=this.dependencies.approved?.revalidateUnstarted;
    if(!waiting&&revalidate&&await this.resumeUnstartedApprovedStandard(admission,signal,()=>revalidate(admission,signal)))return;
    if (waiting?.status === "completed" && await this.dependencies.series?.resumeSupplement?.(admission, signal)) return;
    if (waiting?.status === "failed" && this.dependencies.seriesRecovery) {
      const signal = new AbortController().signal;
      const recovery = await this.dependencies.seriesRecovery.prepare(admission, signal);
      if (recovery) {
        await this.startSeriesRecovery(recovery, signal);
        return;
      }
    }
    if(waiting?.status==="awaiting_review"){
      const state=await this.sessions.get(admission.task_session_id),phase=state?.production_phase,proof=phase?.proof;
      const operation=state?.operations.find(value=>value.id===admission.operation_id),review=waiting.review;
      const producer=state?.pipeline_stage_review;
      if(producer&&review?.phase_id===producer.phase_id){
       if(producer.operation_id!==admission.operation_id||producer.task_id!==taskId||producer.pipeline_id!==waiting.pipeline_id||producer.request_digest!==admission.input_digest||producer.checkpoint_digest!==review.checkpoint_digest||producer.stage!==review.stage||review.work.id!==state.document.id||review.work.revision!==state.document.revision||producer.work.digest!==originalDigest(state.document)||state.session.pending_review||!operation?.dispatched_at||!["running","dispatched"].includes(operation.status)||operation.cancel_requested_at||await this.cancelled(admission))throw Error("creation_stage_confirmation_required");
       if(!this.dependencies.producerStageResume)throw Error("creation_stage_resume_authority_unavailable");await this.dependencies.producerStageResume(admission.task_session_id,state,new AbortController().signal);if(!this.dependencies.kernel.resume)throw Error("creation_original_resume_unavailable");await this.dependencies.kernel.resume(taskId);await this.controller.recover(admission.task_session_id,admission.operation_id,this.recoveryAdmission());return;
      }
      const current=phase?.derivations?.at(-1)?.proof.to??(proof?{revision:proof.prepared_document_revision,digest:proof.prepared_document_digest}:undefined);
      const confirmed=state&&phase&&(canAdvanceCreationStage(state.session.execution_policy,phase.review.stage,state.document.revision)||state.session.confirmations.some(value=>value.id===phase.review.id&&value.stage===phase.review.stage&&value.document_revision===phase.review.document_revision));
      if(!state||!proof||!review||!confirmed||state.session.pending_review||proof.task_id!==taskId||proof.pipeline_operation_id!==admission.operation_id||proof.request_digest!==admission.input_digest||proof.phase_id!==review.phase_id||review.stage!==phase.review.stage||proof.checkpoint_digest!==review.checkpoint_digest||proof.request_digest!==review.request_digest||state.document.revision!==current?.revision||originalDigest(state.document)!==current?.digest||review.work.id!==state.document.id||review.work.revision!==proof.prepared_document_revision||!operation?.dispatched_at||!["running","dispatched"].includes(operation.status)||operation.cancel_requested_at||await this.cancelled(admission))throw Error("creation_phase_confirmation_required");
      if(!this.dependencies.phaseResume)throw Error("creation_phase_resume_authority_unavailable");
      await this.dependencies.phaseResume(admission.task_session_id,state,new AbortController().signal);
      if(!this.dependencies.kernel.resume)throw Error("creation_original_resume_unavailable");
      await this.dependencies.kernel.resume(taskId);
      await this.controller.recover(admission.task_session_id,admission.operation_id,this.recoveryAdmission());return;
    }
    const preparedStage = admission.source.kind === "stage" && !(await this.sessions.get(admission.task_session_id))?.operations.find(operation => operation.id === admission.operation_id)?.dispatched_at;
    const originalPipeline = (admission.source.kind === "direct" || admission.source.kind === "stage" || admission.source.kind==="series_child" || admission.source.kind==="approved_plan") && pipelineRequestSchema.safeParse(admission.request).success;
    if ((this.isLocal(admission) || originalPipeline) && !preparedStage) {
      let state = await this.sessions.get(admission.task_session_id);
      let original = state?.operations.find(operation => operation.id === admission.operation_id);
      let run = await this.dependencies.tasks.loadRun(taskId);
      if(!("kind"in admission.request)&&admission.request.pipeline_id==="series-production"&&original&&["failed","unknown"].includes(original.status)&&run&&["failed","interrupted"].includes(run.status)){
        if(!this.dependencies.series?.resumeRoot)throw Error("series_original_recovery_unavailable");await this.dependencies.series.resumeRoot(admission,new AbortController().signal);state=await this.sessions.get(admission.task_session_id);original=state?.operations.find(row=>row.id===admission.operation_id);
      }
      const billing=admission.series_parent?await this.dependencies.series?.verify(admission,new AbortController().signal):undefined;
      if(admission.series_parent&&!billing)throw Error("series_child_native_authority_required");
      const billingState=billing?await this.sessions.get(billing.task_session_id):state;
      const providerCalls=billingState?.operations.find(row=>row.id===(billing?.operation_id??admission.operation_id))?.provider_calls?.filter(call=>call.provider_task_id===admission.task_id);
      // Completed providers require a local-only proof and execution fence;
      // accepted unknown video jobs retain their independent recovery proof.
      const completedProviders = !!providerCalls?.length &&
        providerCalls.some(call=>call.capability==="video") &&
        providerCalls.every(call=>call.status==="succeeded"&&call.result_ref);
      // Eligibility only selects the proof port; it never grants recovery. Other
      // running interrupted workflows retain their ordinary kernel resume path.
      const input = completedProviders && !("kind" in admission.request) && admission.request.pipeline_id === "standard"
        ? standardInputSchema.safeParse(admission.request.input) : undefined;
      const automaticManual = input?.success && admission.source.kind === "direct" &&
        !admission.batch_parent && !admission.batch_budget_owner && state?.session.execution_policy.mode === "direct" &&
        !requireVideoCreationDocument(admission.document).shots.length && !requireVideoCreationDocument(admission.document).timeline.clips.length && !admission.document.artifacts.length && !requireVideoCreationDocument(admission.document).audio_tracks.length && !requireVideoCreationDocument(admission.document).continuity?.requirements?.length && !requireVideoCreationDocument(admission.document).continuity?.visual_pins.length && !requireVideoCreationDocument(admission.document).continuity?.voice_pins.length &&
        input.data.authoring?.narration === true && input.data.authoring.visual_kind === "video" && !input.data.authoring.output && !input.data.authoring.shots?.length && !input.data.authoring.effect_tracks?.length && input.data.bgm.mode === "none" &&
        input.data.speech?.mode === "direct" && !("mode" in input.data.visual) && !input.data.visual.workflow_id &&
        (await this.dependencies.metadata.get(admission.task_session_id))?.kind === "manual";
      if (completedProviders && !automaticManual && original && ["failed","unknown"].includes(original.status)) throw Error("creation_original_operation_not_resumable");
      const acceptedVideo = providerCalls?.some(call=>call.capability==="video"&&call.status==="unknown") === true;
      // Only these retained-media families need the new recovery authority.
      // Other unknown operations keep their original outcome reconciliation.
      if (original?.dispatched_at && !original.cancel_requested_at && !this.isLocal(admission) &&
          (automaticManual || acceptedVideo) && ["failed", "unknown", "running", "dispatched"].includes(original.status) && run && ["failed", "interrupted"].includes(run.status) &&
          !await this.cancelled(admission)) {
        const recovery = completedProviders ? this.dependencies.localProductionRecovery : this.dependencies.providerRecovery;
        if (!recovery) throw Error(completedProviders ? "creation_local_production_recovery_unavailable" : "creation_provider_recovery_unavailable");
        await recovery.resumeOwner(admission, this.dependencies.resources?.signal ?? new AbortController().signal);
        original = (await this.sessions.get(admission.task_session_id))?.operations.find(operation => operation.id === admission.operation_id);
        run = await this.dependencies.tasks.loadRun(taskId);
        if (!original?.dispatched_at || !["running","dispatched"].includes(original.status) || original.cancel_requested_at || await this.cancelled(admission)) throw Error("creation_original_operation_not_resumable");
        if (!run || !["failed", "interrupted"].includes(run.status) || run.origin?.kind !== "creation" || run.origin.operation_id !== admission.operation_id || run.origin.task_session_id !== admission.task_session_id) throw Error("creation_original_run_not_resumable");
      }
      if (!original || !original.dispatched_at || original.cancel_requested_at || ["cancelled", "succeeded", "failed"].includes(original.status) || await this.cancelled(admission)) throw Error("creation_original_operation_not_resumable");
      if (run?.status === "completed" || run?.status === "cancelled") throw Error("creation_original_run_not_resumable");
      // UNKNOWN is reconciled through the original lookup below; it is never a new dispatch.
      // UNKNOWN alone never dispatches. An exact stopped run proves that the
      // original worker must be resumed rather than merely looked up again.
      const stopped = run?.status === "interrupted" || run?.status === "failed" && (this.isLocal(admission) || run.error?.retryable === true);
      // Approved work is resumed below only after revalidating its original
      // approval and pinned snapshot; this generic route cannot dispatch it.
      if (admission.source.kind !== "approved_plan" && (["running", "dispatched"].includes(original.status) || original.status === "unknown" && stopped) && run && ["running", "pending", "failed", "interrupted"].includes(run.status)) {
        const kernel = this.dependencies.kernel;
        if (!kernel.resume) throw Error("creation_local_resume_unavailable");
        const resume = () => kernel.resume!(taskId);
        const episodes = this.dependencies.series?.resumeEpisodes;
        if (episodes && !("kind" in admission.request) && admission.request.pipeline_id === "series-production") {
          await episodes(admission, signal, resume);
        } else await resume();
      }
    }
    if(admission.source.kind==="approved_plan"&&!this.isLocal(admission)){
      const state=await this.sessions.get(admission.task_session_id),original=state?.operations.find(value=>value.id===admission.operation_id);
      if(!original?.dispatched_at||original.cancel_requested_at||["cancelled","succeeded","failed"].includes(original.status)||await this.cancelled(admission))throw Error("creation_original_operation_not_resumable");
      if(["running","dispatched"].includes(original.status)){
        if(!this.dependencies.approved?.resume)throw Error("creation_approved_resume_unavailable");
        await this.dependencies.approved.resume(admission);
      }
    }
    await this.controller.recover(admission.task_session_id, admission.operation_id, this.recoveryAdmission());
  }
  start(taskId: TaskId, raw: PipelineRequestV1, binding?: string, options:{signal?:AbortSignal;prepare?:()=>Promise<unknown>;creation_authorization?:CreationAuthorizationV1;expected_snapshot_id?:string}={}): Promise<void> {
    const authorization=options.creation_authorization?creationAuthorizationSchema.parse(options.creation_authorization):undefined;
    const session=taskSessionIdSchema.parse(binding??`task_session_${hash(taskId).slice(0,26)}`);
    let phase:CreationRuntimeDirectFailureFacts["phase"]="ownership";
    const operation=async()=>{
      options.signal?.throwIfAborted();
      phase="submission";
      const request=pipelineRequestSchema.parse(raw);
      if (isCreationCompositionPipeline(request.pipeline_id,request.pipeline_version) &&
        !creationCompositionInputSchema.safeParse(request.input).success) frameCutInputSchema.parse(request.input);
      const intentRevision=await this.directSubmission(session,taskId,request);
      phase="cancellation_check";
      await this.checkDirectSubmission(session,intentRevision);
      phase="preparation";
      await options.prepare?.();
      return this.startOwned(taskId,request,binding,undefined,intentRevision,authorization,next=>{phase=next;},options.expected_snapshot_id);
    };
    const failed=(error:unknown):never=>{
      try{const observer=this.dependencies.recordFailure;if(observer){const record=creationRuntimeFailureDiagnostic(error,session,"direct",undefined,undefined,{task_id:taskId,phase});if(record)observer.call(this.dependencies,record);}}catch{/* Observation cannot alter the original failure. */}
      throw error;
    };
    try{const owner=this.dependencies.ownership;return (owner?owner.withSession(session,options.signal??new AbortController().signal,signal=>owner.withTask(taskId,signal,operation)):operation()).catch(failed);}
    catch(error){return failed(error);}
  }
  private async startOwned(taskId: TaskId, raw: PipelineRequestV1, binding?: string, pin?: {
    snapshot: ProviderConfigSnapshot | undefined;
    batch_parent?: CreationPlanInput["batch_parent"];
    batch_budget_owner?:CreationPlanInput["batch_budget_owner"];
  }, originalIntentJournalRevision?: number | null, authorization?:CreationAuthorizationV1,directPhase?:(phase:CreationRuntimeDirectFailureFacts["phase"])=>void,expectedSnapshotId?:string): Promise<void> {
    directPhase?.("admission_read");
    const request = pipelineRequestSchema.parse(raw);
    const operation_id = `direct_${hash(taskId).slice(0, 40)}`;
    const previous = await this.admissions.get(operation_id);
    if (previous) {
      if (hash(previous.request) !== hash(request) || binding && previous.task_session_id !== binding) throw Error("admission_identity_conflict");
      // Another dispatcher can win the task lease after a series preflight. Only observe its original.
      if (expectedSnapshotId !== undefined || this.isFrameCut(previous)) return;
      directPhase?.("execution");
      if (this.isLocal(previous)) await this.resume(taskId, previous.task_session_id);
      else await this.controller.recover(previous.task_session_id, operation_id, this.recoveryAdmission());
      return;
    }
    directPhase?.("workspace");
    const workspace = await this.dependencies.workspaces.load(taskId);
    if (!workspace) throw Error("creation_workspace_missing");
    directPhase?.("binding");
    const task_session_id = await this.bind(taskId, workspace, binding);
    directPhase?.("execution");
    const existing = await this.sessions.get(task_session_id);
    const firstInitialization=await this.initializations.get(task_session_id);
    const firstAdmission=existing?.operations[0]?await this.admissions.get(existing.operations[0].id):undefined;
    const allowanceRoot=firstInitialization??firstAdmission;
    const parentAllowance=existing?.parent_allowance??(allowanceRoot?{schema_version:1 as const,owner_id:allowanceRoot.identity_digest,version:0,...allowanceRoot.budget}:undefined);

    const cuts = isCreationCompositionPipeline(request.pipeline_id,request.pipeline_version)
      ? frameCutInputSchema.safeParse(request.input).data : undefined;
    if(cuts&&existing?.operations.length)throw Error("frame_cut_requires_new_task");
    const requested = cuts ? {...cuts,duration_frames:frameCutPlan(cuts).render_frames}:directVideoOutput(request.pipeline_id, request.input);
    let document = existing?.document ?? creationDocumentSchema.parse({
      schema_version: 2, work_kind: "video",
      id: `work_${hash(task_session_id).slice(0, 26)}`,
      revision: 0,
      brief: {
        title: workspace.display_title,
        objective: workspace.display_title,
        language: "zh-CN",
        output: {
          schema_version: 1,
          width: requested?.width ?? 1080,
          height: requested?.height ?? 1920,
          fps: cuts?.fps ?? {
            numerator: 30,
            denominator: 1
          },
          duration_frames: requested?.duration_frames ?? 1,
          duration_tolerance_frames: 0
        }
      },
      shots: [],
      artifacts: [],
      timeline: {
        clips: []
      },
      audio_tracks: [],
      resource_bindings: []
    });
    const metadata = await this.dependencies.metadata.get(task_session_id);
    if (!metadata) throw Error("creation_session_binding_missing");
    // The native form has no typed shared-character contract; this declaration
    // preserves its existing scenes/style without claiming cast consistency.
    if(!existing&&metadata.kind==="manual"&&["standard","asset-based"].includes(request.pipeline_id))document=creationDocumentSchema.parse({...document,continuity:{schema_version:1,requirements:[],visual_pins:[],voice_pins:[]}});
    const observed=cuts?undefined:await this.observeOriginal(metadata,request,existing?.document);
    const resolved = cuts||observed?undefined:await this.dependencies.resources?.resolve(metadata, { purpose:"selection",stage: existing?.session.current_stage ?? "brief", ...(existing ? { original: existing.session } : {}) });
    const resources = resolved?.pages ?? [];
    if(!existing)document=creationDocumentSchema.parse({...document,resource_bindings:observed?this.observedStyles(observed):creationStyleBindings(resources,resolved?.stylePins,resolved?.styleRoot)});
    const manualGeneration = binding !== undefined && metadata.kind === "manual" && !!existing?.operations.length &&
      ["standard", "asset-based"].includes(request.pipeline_id) && !pin?.batch_parent && this.#dispatchScopes.get(taskId) !== "agent-interactive";
    if (manualGeneration && existing) {
      const generationOperation = `rerun_${hash(taskId).slice(0, 40)}`;
      const prior = existing.receipts.find(receipt => receipt.operation_id === generationOperation);
      if (prior && existing.document.revision !== prior.document_revision) throw Error("creation_generation_work_changed");
      if (prior && (existing.session.execution_policy.mode !== "direct" || existing.session.execution_policy.submitted_input_revision !== prior.document_revision)) throw Error("creation_generation_policy_changed");
      const styleDocument = observed ? rebindCreationStyles(document, {
        pages: [], diagnostics: [],
        stylePins: this.observedStyles(observed).flatMap(binding => [binding.ref, ...(binding.dependencies ?? [])]),
        ...(observed.style_root ? { styleRoot: observed.style_root } : {}),
        ...(observed.style_selection ? { styleSelection: observed.style_selection } : {}),
      }) : resolved ? rebindCreationStyles(document, resolved) : undefined;
      const receipt = await this.sessions.beginDirectGeneration({
        schema_version: 1,
        task_session_id,
        expected_revision: existing.revision,
        operation_id: generationOperation,
        task_id: taskId,
        request_digest: hash(request),
        document_revision: prior ? prior.document_revision - 1 : existing.document.revision,
        native_form: true,
        ...(styleDocument ? { style: {
          bindings: styleDocument.resource_bindings.filter(binding => binding.ref.kind === "style" && binding.target_shot_id === undefined),
          ...(styleDocument.style_selection ? { selection: styleDocument.style_selection } : {}),
        } } : {}),
      }, () => checkCreationCommitAdmission(this.recoveryAdmission()));
      const current = await this.sessions.get(task_session_id);
      if (!current || current.document.revision !== receipt.document_revision) throw Error("creation_generation_work_changed");
      if (current.session.execution_policy.mode !== "direct" || current.session.execution_policy.submitted_input_revision !== receipt.document_revision) throw Error("creation_generation_policy_changed");
      document = current.document;
    } else if (existing?.session.phase === "completed") {
      await this.sessions.reviseDocument({
        task_session_id,
        expected_revision: existing.revision,
        operation_id: `rerun_${hash(taskId).slice(0, 40)}`,
        document: {
          ...document,
          revision: document.revision + 1
        }
      });
      document = (await this.sessions.get(task_session_id))!.document;
    }
    const retained = isCreationCompositionPipeline(request.pipeline_id, request.pipeline_version) ? undefined : pin === undefined ? await this.dependencies.snapshots.retainForTasks([taskId]) : {
      ...(pin.snapshot ? {
        snapshot: pin.snapshot
      } : {}),
      async activate() {},
      async release() {}
    };
    try {
      if (expectedSnapshotId !== undefined && retained?.snapshot?.snapshot_id !== expectedSnapshotId) {
        throw Object.assign(Error("provider_snapshot_mismatch"), {code:"REVISION_CONFLICT"});
      }
      await retained?.activate();
      if (retained) this.#ownedPins.add(taskId);
      const models = Object.entries(retained?.snapshot?.defaults ?? {}).flatMap(([capability, selection]) => selection ? [{
        capability,
        profile_id: selection.profile_id,
        model_id: selection.model_id,
        digest: hash({
          snapshot_id: retained!.snapshot!.snapshot_id,
          selection
        })
      }] : []);
      const localToolPolicy = await this.localToolPolicy(task_session_id);
      if (!pin?.batch_parent) {
        await this.checkDirectSubmission(task_session_id,originalIntentJournalRevision??null);
      }
      if (manualGeneration) {
        const current = await this.sessions.get(task_session_id), latest = await this.dependencies.metadata.get(task_session_id);
        if (!current || hash(current.document) !== hash(document) || latest?.kind !== "manual" || latest.project_id !== workspace.project_id || latest.output_policy !== workspace.output_policy) throw Error("creation_generation_work_changed");
        if (current.session.execution_policy.mode !== "direct" || current.session.execution_policy.submitted_input_revision !== document.revision) throw Error("creation_generation_policy_changed");
      }
      await this.controller.startDirect({
        ...(retained?.snapshot ? {
          provider_snapshot: {
            id: retained.snapshot.snapshot_id,
            digest: originalDigest(retained.snapshot)
          }
        } : {}),
        ...(pin?.batch_parent ? {
          batch_parent: pin.batch_parent
        } : {}),
        ...(pin?.batch_budget_owner?{batch_budget_owner:pin.batch_budget_owner}:{}),
        task_session_id,
        ...localToolPolicy,
        task_id: taskId,
        operation_id,
        scope: workspace.project_id ? "project" : "global",
        ...(workspace.project_id ? {
          project_id: workspace.project_id
        } : {}),
        input_revision: document.revision,
        document,
        resource_catalog_revision: existing?.session.resource_catalog_revision ?? 0,
        ...(observed?{resource_selection_intent:observed}:{}),
        resources: resources.map(creationAppliedResourceProof),
        models,
        ...(parentAllowance?{parent_allowance:parentAllowance}:{}),
        budget: authorization?{...authorization.budget,max_cost_microunits:authorization.budget.cost_policy?.kind==="bounded"?authorization.budget.cost_policy.max_cost_microunits:0}:(parentAllowance?{max_calls:parentAllowance.max_calls,max_cost_microunits:parentAllowance.max_cost_microunits,...(parentAllowance.cost_policy?{cost_policy:parentAllowance.cost_policy}:{})}:{max_calls:ONE_CLICK_PROVIDER_CALL_LIMIT,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}}),
        estimated_cost: cuts ? {kind:"known",microunits:0} : {
          kind: "unknown"
        },
        request
      }, manualGeneration ? this.recoveryAdmission() : undefined, originalIntentJournalRevision);
      try {
        await this.#completion.get(taskId);
      } catch (error) {
        // The owned worker rejects after an explicit cancellation even when its
        // exact terminal is durable. Reconcile that original instead of turning
        // the settled start command into a second, generic failure.
        if (!(error instanceof Error) || !("code" in error) || error.code !== "TASK_CANCELLED") throw error;
        const admission = await this.admissions.get(operation_id), stopped = await this.dependencies.tasks.loadRun(taskId);
        if (!admission || admission.task_id !== taskId || admission.task_session_id !== task_session_id || hash(admission.request) !== hash(request) ||
            !stopped || stopped.task_id !== taskId || stopped.pipeline_id !== request.pipeline_id || stopped.pipeline_version !== request.pipeline_version ||
            stopped.status !== "cancelled" || stopped.error?.code !== "TASK_CANCELLED" || stopped.origin?.kind !== "creation" ||
            stopped.origin.operation_id !== operation_id || stopped.origin.task_session_id !== task_session_id || (await this.lookup(admission)).status !== "cancelled") throw error;
      }
      await this.controller.recover(task_session_id, operation_id, this.recoveryAdmission());
    } finally {
      this.#completion.delete(taskId);
      this.#ownedPins.delete(taskId);
      await retained?.release({
        preserveSnapshots: true
      });
    }
  }
}
