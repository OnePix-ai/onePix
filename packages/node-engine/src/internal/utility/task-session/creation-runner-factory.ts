import { productionRateLimitPolicy } from "@onepix/dsh-integration";
import {projectDecisionReader} from "./creation-session-search.js";
import { computeCommand } from "./creation-compute.js";
import { addressedDecision, type TeamFrame } from "./creation-team.js";
import { reviewCommand } from "./creation-delegation.js";
import {assertCreationAudioCapacity} from "./creation-audio-capacity.js";
import {createProposalReviewer} from "./review-proposal.js";
import { selectedMaterialEvidence, type SelectedMaterialCatalog } from "./creation-asset-policy.js";
import {resolveCreationFileContexts} from "./creation-file-references.js";
import {creationMediaInspectReference} from "./creation-media-inspect.js";
import {TaskResourceStore} from "@onepix/persistence";
import {resolveCreationAdoptedImage} from "../assets/adopted-image-sources.js";
import {creationRuntimeFailureDiagnostic,type CreationRuntimeFailureDiagnostic,type CreationRuntimeFailureStage,type CreationRuntimeSignalFacts,type CreationRuntimeModelFailureFacts} from "./creation-runtime-diagnostic.js";
import {lookupCancelledResearchAction} from "./cancelled-research-recovery.js";
import {resourceManagementMutationSlot} from "../resources/creator-mutation-admission.js";
import { creationManagementEvidence, creationManagementOperation, hasCreationManagementIntent, type CreationManagementEvidence } from "../resources/resource-management-intent.js";
import { createDesktopAgentPlanningDefaultTemplateResolver, DesktopAgentPlanningTemplateUnavailable } from "../agent/planning-defaults.js";
import type { ImmutableTemplateCatalog } from "@onepix/resources/node";
import type { PipelineRecipeOwner } from "../composition/pipeline-recipe-owner.js";
import { creationExecutionInputsSchema, type CreationDecisionOptions } from "@onepix/agent-contracts";
import { MAX_TEXT_GENERATION_IMAGES, MAX_TEXT_GENERATION_TOTAL_IMAGE_BYTES } from "@onepix/model-ports";
import {creationSourceViews} from "./creation-source-views.js";
import {creationDurableActionEvidence} from "./creation-durable-action-evidence.js";
import {readCreationNativeOutcome} from "./creation-native-outcome.js";
import { assertSkillTrialCaseInput, type TrialCommandInputValidator } from "../resources/skill-trial-bindings.js";
import { currentCreationIntent, intentDigest } from "./creation-intent.js";
import { FileSkillEvaluationTrialStore } from "@onepix/persistence";
import { resolveActivatedCreationIntentFromEvents } from "../../creation-intent-authority.js";
import type { CreationIntentGrantV2 } from "@onepix/agent-contracts";
import { DesktopCreationLiveStage, matchesRetainedAudioDelta } from "./creation-live-stage.js";
import { retainedFinalAudioBase } from "./creation-retained-final-audio.js";
import { requireResolvedCreationSelections } from "./creation-resources.js";
import { z } from "zod";
import { FileCreationModelPinStore } from "@onepix/persistence";
import { creationModelIdentitySchema, type CreationModelLease, type CreationModelIdentityV1 } from "../agent/runtime-factory.js";
import { createHash } from "node:crypto";
import { createCreationContextCommandDefinitions, CreationRunner, AgentCommandRegistry, agentTaskSchema, agentApprovalGrantSchema, agentAutonomyPolicySchema, agentCommandRequestSchema, type CreationRunnerDependencies, type AgentCommandDefinition, type AgentCommandRunContext, type CreationRunInput, type AgentCommandExecutionContext } from "@onepix/agent-execution";
import { CreationModelNotDispatchedError, CreationSessionError, canonicalCreationValue, snapshotResourceOwnerInput, type ResourceAccessContext, type CreationStateV2 } from "@onepix/application";
import { creationExecutionInterruptionSchema, type CreationExecutionInterruption } from "@onepix/domain";
import type { AgentModelOverrides } from "@onepix/agent-contracts";
import { NativeFsGuardClientError } from "../../native-fs-guard/client.js";
import { freezeResearchAuthorization } from "@onepix/contracts/settings";
import { isCollaborationAddress, creationDirection, currentTaskComposition,creatorResearchActionTimeoutMs, isConversationRecoveryRequest, resourceRevisionRefSchema, sameResourceRevision, type ResourceScope, type ResourceChangesPage, type ArtifactRef, type TaskSessionId } from "@onepix/domain";
import { creationInitializationSchema, creationAdmissionSchema, type CreationInitializationV2, type CreationAdmissionV2, type CreationJournalEventV2 } from "@onepix/agent-contracts";
import type { SkillManifestV1 } from "@onepix/skills";
import { ToolRegistry } from "@onepix/tools";
import type { SkillRuntimeGrants } from "@onepix/library-management";
import type { AgentRuntimeFactory } from "../agent/runtime-factory.js";
import type { DesktopCreationEntry } from "./creation-entry.js";
const digest = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
export interface CreationResourceExecution {
  readonly task_session_id:string;
  readonly phase:"execute"|"lookup"|"reconcile";
  readonly source:"initialization"|"admission"|"intent";
  readonly original:CreationInitializationV2|CreationAdmissionV2|CreationIntentGrantV2;
  readonly continuation:CreationJournalEventV2;
  readonly action:CreationJournalEventV2;
  readonly decision:CreationJournalEventV2;
  readonly request:AgentCommandExecutionContext["request"];
  readonly access:ResourceAccessContext;
  readonly model:CreationModelIdentityV1;
  readonly resource_operation_id?:string;
  readonly management_evidence?:CreationManagementEvidence;
  revalidate():Promise<void>;
}
export interface CreationResourceExecutionBinding {
  resolve(context:AgentCommandExecutionContext,phase:"execute"|"lookup"|"reconcile"):Promise<CreationResourceExecution>;
  validateInput:TrialCommandInputValidator;
  /** Informative snapshot from this runner's actual registration and original owner. */
  skillGrants(execution:CreationResourceExecution):Promise<SkillRuntimeGrants>;
}
const executionDataSchema=z.object({task:agentTaskSchema,approval:agentApprovalGrantSchema,autonomy:agentAutonomyPolicySchema,request:agentCommandRequestSchema}).strict();
const freezeCopy=<T>(value:T):T=>{const copy=structuredClone(value);const freeze=(node:unknown):void=>{if(node&&typeof node==="object"){Object.values(node).forEach(freeze);Object.freeze(node);}};freeze(copy);return copy;};
export interface DesktopCreationRunnerFactoryDependencies {
  recordFailure?(record:CreationRuntimeFailureDiagnostic):void;
  entry: DesktopCreationEntry;
  materialCatalog?: SelectedMaterialCatalog;
  templates?: {
    catalog: Pick<ImmutableTemplateCatalog, "list">;
    recipes: Pick<PipelineRecipeOwner, "describe">;
  };
  assemblyDiagnostic?:import("../product-entry-assembly-diagnostic.js").ProductEntryAssemblyDiagnostic;
  phaseFeedback?:import("./creation-phase-feedback.js").DesktopCreationPhaseFeedback;
  runtime: Pick<AgentRuntimeFactory, "beginCreation" | "restoreCreation">;
  autoReviewEnabled?(): Promise<boolean>;
  sessionSearchEnabled?(): Promise<boolean>;
  researchSettings?(): Promise<Readonly<Record<string,unknown>>>;
  commands(state: CreationStateV2, binding:CreationResourceExecutionBinding): Promise<readonly AgentCommandDefinition<unknown, unknown>[]>;
  workspaceGrant?(taskSessionId: string): Promise<NonNullable<SkillRuntimeGrants["effect_availability"]>["workspace"] | undefined>;
  catalogChanges(scope: ResourceScope, afterRevision: number): Promise<ResourceChangesPage>;
  skills: {
    resolve(reference: {
      id: string;
      version: string;
    }): SkillManifestV1 | undefined;
  };
  verifyArtifact(id: TaskSessionId, ref: ArtifactRef): Promise<unknown>;
}
/** A real leased model plus the current registered host commands, never a fixture runtime. */
/** Binding selected resources or reopening a completed document can create
 * host-owned revisions before the first model turn. Only these receipts count
 * toward the input. Later revisions retain the original boundary so a new
 * user request can add review without reopening the model's choice. */
function delegatedExecutionInput(
  original: CreationInitializationV2 | CreationAdmissionV2 | CreationIntentGrantV2,
  state: CreationStateV2,
) {
  if (!("agent_composition" in original) || (original.kind !== "agent" && !("original_owner" in original)) ||
      currentTaskComposition(original.agent_composition)?.execution_selection !== "agent" ||
      original.creation_authorization?.execution_policy.mode !== "direct" || original.execution_policy.mode !== "direct" ||
      state.session.execution_policy.mode !== "direct" ||
      original.execution_policy.submitted_input_revision !== state.session.execution_policy.submitted_input_revision) return;
  const suffix = intentDigest(original.operation_id).slice(0,40);
  const preparation = "original_owner" in original
    ? ["intent_work_" + suffix, "intent_readiness_" + suffix]
    : ["readiness_bind_" + intentDigest(original.task_session_id).slice(0,40)];
  let inputRevision = original.document.revision;
  for (const operation of preparation) {
    const receipt = state.receipts.find(row => row.operation_id === operation);
    if (receipt?.document_revision === inputRevision + 1) inputRevision++;
  }
  return inputRevision <= state.document.revision ? {inputRevision} : undefined;
}

/** Inspect the same effective planning selection as a new turn, without opening a model request. */
export function creationModelChangeCheck(
  root: string,
  resolve: (overrides?: AgentModelOverrides) => Promise<Pick<CreationModelIdentityV1["selection"],"model_id"|"profile_id"|"provider_id"> | undefined>,
) {
  const pins = new FileCreationModelPinStore({root, modelSchema:creationModelIdentitySchema});
  return async ({model_overrides, ...binding}: {
    task_session_id:TaskSessionId; continuation_id:string; original_owner_digest:string; model_overrides?:AgentModelOverrides;
  }) => {
    const pin = await pins.get(binding);
    if (!pin) return false;
    const selected = await resolve(model_overrides);
    const original = pin.model.selection;
    // An unavailable selection must pass fresh validation, never revive a disabled provider.
    return !selected || selected.profile_id !== original.profile_id || selected.provider_id !== original.provider_id ||
      selected.model_id !== original.model_id;
  };
}

export function executionInterruption(reason:unknown, modelId?:string): CreationExecutionInterruption | undefined {
  if (!(reason instanceof NativeFsGuardClientError) || reason.code !== "NATIVE_FS_GUARD_EXECUTION_LOST") return;
  const loss = reason.loss;
  const model = creationExecutionInterruptionSchema.shape.model_id.safeParse(modelId);
  const leaseReason = loss?.reason === "helper_exit" ? "process_exit" :
    loss?.reason === "keepalive" || loss?.reason === "unexpected_output" ? loss.reason : "other";
  return {
    schema_version:1, reason:"execution_lease_lost", request_status:"not_dispatched", lease_reason:leaseReason,
    ...(loss ? {heartbeat_gap_ms: Math.min(86_400_000, loss.heartbeat_gap_ms)} : {}),
    ...(model.success && model.data ? {model_id:model.data} : {}),
  };
}

export class DesktopCreationRunnerFactory {
  readonly executionInterruption = executionInterruption;
  readonly dependencies: DesktopCreationRunnerFactoryDependencies;
  constructor(dependencies: DesktopCreationRunnerFactoryDependencies) {
    this.dependencies = dependencies;
  }
  private async templateInputs(signal: AbortSignal, purpose: "context" | "stage") {
    const templates = this.dependencies.templates;
    if (!templates) return { template: undefined, authoring_recipes: undefined };
    // Only this read shares the verified inventory. Each turn and stage checks
    // it afresh, and describe still loads each selected bundle by digest.
    signal.throwIfAborted();
    const entries = await templates.catalog.list(signal);
    signal.throwIfAborted();
    const snapshot = { list: async () => entries };
    let template: import("@onepix/domain").TemplateBundleRef | undefined;
    try {
      template = await createDesktopAgentPlanningDefaultTemplateResolver(snapshot)("standard");
    } catch (error) {
      if (purpose === "stage" || !(error instanceof DesktopAgentPlanningTemplateUnavailable)) throw error;
    }
    signal.throwIfAborted();
    const authoring_recipes = await templates.recipes.describe(snapshot, signal);
    signal.throwIfAborted();
    return { template, authoring_recipes };
  }
  private recordFailure(error:unknown,id:string,stage:CreationRuntimeFailureStage,signals?:CreationRuntimeSignalFacts,modelFacts?:CreationRuntimeModelFailureFacts){
    if(!this.dependencies.recordFailure)return;
    try{const record=creationRuntimeFailureDiagnostic(error,id,stage,signals,modelFacts);if(record)this.dependencies.recordFailure?.(record);}catch{/* Observation only. */}
  }
  async open(state: CreationStateV2, signal: AbortSignal, originalRun: Readonly<Pick<CreationRunInput,"continuation_id"|"model_call_limit"|"tool_call_limit">>) {
    let stage:CreationRuntimeFailureStage="ownership";
    try{return await this.openOwned(state,signal,originalRun,value=>{stage=value;});}
    catch(error){this.recordFailure(error,state.session.task_session_id,stage);throw error;}
  }
  private async openOwned(state: CreationStateV2, signal: AbortSignal, originalRun: Readonly<Pick<CreationRunInput,"continuation_id"|"model_call_limit"|"tool_call_limit">>,mark:(stage:CreationRuntimeFailureStage)=>void) {
    const requested=z.object({continuation_id:z.string().min(1).max(128).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/u),model_call_limit:z.number().int().safe().min(1).nullable(),tool_call_limit:z.number().int().safe().min(0).nullable()}).strict().parse(originalRun);
    signal.throwIfAborted();
    const {
      entry
    } = this.dependencies;
    const id = state.session.task_session_id;
    const metadata = await entry.dependencies.metadata.get(id);
    const savedInitialization = await entry.initializations.get(id);
    const intent=await currentCreationIntent(entry,id,requested.continuation_id);
    let ownership: CreationInitializationV2 | CreationAdmissionV2 | CreationIntentGrantV2 | undefined;
    let source: "initialization" | "admission" | "intent" = "initialization";
    if (intent) {source="intent";ownership=intent.grant;}
    else if (savedInitialization) ownership = creationInitializationSchema.parse(savedInitialization);
    else {
      source = "admission";
      // The first original owned operation is stable across later admissions and restarts.
      for (const operation of state.operations) {
        const admission = await entry.admissions.get(operation.id);
        if (admission) { ownership = creationAdmissionSchema.parse(admission); break; }
      }
    }
    if (!metadata || !ownership) throw Error("creation_initialization_required");
    requireResolvedCreationSelections(metadata);
    const original = ownership;
    const originalComposition="agent_composition" in original?original.agent_composition:source==="admission"?metadata.agent_composition:undefined;
    const originalBytes = canonicalCreationValue(original);
    type ExecutionJournalProjection = Readonly<{head:Awaited<ReturnType<typeof entry.journal.readHead>>;events:readonly CreationJournalEventV2[]}>;
    // Never carry a projection between admissions. The store reads both the
    // head and frozen events as one verified snapshot, including on revalidation.
    const project = async (limit?:{maxEvents:number;error:string}):Promise<ExecutionJournalProjection> => {
      if (entry.journal.snapshot) return entry.journal.snapshot(id,limit);
      const head=await entry.journal.readHead(id),events:CreationJournalEventV2[]=[];
      await entry.journal.visit(id,event=>{
        if(limit && events.length>=limit.maxEvents)throw Error(limit.error);
        events.push(event);
      });
      if ((head?.event_count??0)!==events.length) throw Error("creation_resource_action_changed");
      return {head, events:Object.freeze(events)};
    };
    const verifyOwner = async (current: CreationStateV2, projection?: ExecutionJournalProjection) => {
      const latest = await entry.dependencies.metadata.get(id);
      const evidence = source === "intent" ? projection ?? await project() : undefined;
      const selected = evidence && await resolveActivatedCreationIntentFromEvents({
        root:entry.dependencies.root,journal:entry.journal,initializations:entry.initializations,admissions:entry.admissions,
      },id,evidence.events,requested.continuation_id);
      const stored = source === "intent" ? selected?.grant : source === "initialization" ? await entry.initializations.get(id) : await entry.admissions.get(original.operation_id);
      if (!stored || canonicalCreationValue(stored) !== originalBytes || current.session.task_session_id !== id ||
          original.task_session_id !== id || latest?.task_session_id !== id ||
          current.session.scope !== original.scope || current.session.project_id !== original.project_id ||
          latest.project_id !== original.project_id || current.document.id !== original.document.id) throw Error("creation_local_tool_owner_mismatch");
      if (source === "intent") {
        if(!selected||selected.grant.identity_digest!==original.identity_digest||intentDigest(latest.agent_composition)!==intentDigest(selected.grant.agent_composition))throw Error("creation_intent_owner_changed");
        if(evidence!.events.some(event=>event.payload.type==="control.notice"&&event.payload.text==="The user cancelled future progression."&&event.sequence>selected.activation.sequence))throw Error("creation_cancelled_requires_new_intent");
      } else if (source === "initialization") {
        const { schema_version: _schema, identity_digest, created_at: _created, ...input } = creationInitializationSchema.parse(stored);
        if (digest(input) !== identity_digest) throw Error("creation_local_tool_identity_mismatch");
      } else {
        const { schema_version: _schema, identity_digest, input_digest, admitted_at: _at, intent_journal_revision: _journal, source: origin, ...input } = creationAdmissionSchema.parse(stored);
        if (digest(origin.kind === "direct" ? { kind: "direct", ...input } : { ...input, source: origin }) !== identity_digest || digest(input.request) !== input_digest ||
            !latest.run_task_ids.includes(input.task_id) || !current.operations.some(op => op.id === original.operation_id)) throw Error("creation_local_tool_identity_mismatch");
        const document = await entry.sessions.store.getDocument(id, input.document.revision);
        if (canonicalCreationValue(document) !== canonicalCreationValue(input.document)) throw Error("creation_local_tool_identity_mismatch");
      }
    };
    await verifyOwner(state);
    const pins=new FileCreationModelPinStore({root:entry.dependencies.root,modelSchema:creationModelIdentitySchema});
    const binding={task_session_id:id,continuation_id:requested.continuation_id,original_owner_digest:original.identity_digest};
    let lease:CreationModelLease|undefined;
    let executionOpen=true;
    try {
      mark("model_pin");
      const pinned=await pins.get(binding);
      signal.throwIfAborted();
      mark("model_lease");
      if(pinned) lease=await this.dependencies.runtime.restoreCreation(pinned.model);
      else {
        let previouslyUsed=false;
        await entry.journal.visit(id,event=>{const p=event.payload;if("continuation_id" in p&&p.continuation_id===requested.continuation_id&&(p.type.startsWith("model.")||p.type.startsWith("context.compaction.")||p.type==="action.intent"||p.type==="auxiliary.model.reserve"))previouslyUsed=true;});
        signal.throwIfAborted();
        if(previouslyUsed)throw Error("creation_original_model_pin_missing");
        lease=await this.dependencies.runtime.beginCreation(originalComposition?.model_overrides);
        if(!lease)throw Error("creator_model_unavailable");
        signal.throwIfAborted();
        await verifyOwner((await entry.sessions.get(id))!);
        try { await pins.save({schema_version:1,...binding,created_at:entry.dependencies.clock.now().toISOString(),model:lease.identity}); }
        catch(error) {
          // A competing first opener may have committed a different original model.
          // Release our unused lease and adopt only the actual immutable winner.
          lease.release();lease=undefined;
          const winner=await pins.get(binding);if(!winner)throw error;
          signal.throwIfAborted();
          lease=await this.dependencies.runtime.restoreCreation(winner.model);
        }
      }
      signal.throwIfAborted();
      await verifyOwner((await entry.sessions.get(id))!);
      if (!lease.decisions.fitsContext) throw Error("creator_context_measurement_unavailable");
      let resolveExecution:CreationResourceExecutionBinding["resolve"]|undefined;
      let resolveSkillGrants:CreationResourceExecutionBinding["skillGrants"]|undefined;
      const executionBinding:CreationResourceExecutionBinding=Object.freeze<CreationResourceExecutionBinding>({validateInput(command,input){return registry.validateInput(command,input);},async resolve(context,phase){if(!resolveExecution)throw Error("creation_resource_execution_not_ready");return resolveExecution(context,phase);},async skillGrants(execution){if(!resolveSkillGrants)throw Error("creation_resource_execution_not_ready");return resolveSkillGrants(execution);}});
      mark("commands");
      const definitions:readonly AgentCommandDefinition<unknown,unknown>[]=this.dependencies.assemblyDiagnostic?await this.dependencies.assemblyDiagnostic.run("commands",()=>this.dependencies.commands(state,executionBinding)):await this.dependencies.commands(state,executionBinding);
      let registry:AgentCommandRegistry;
      const contextCommands=createCreationContextCommandDefinitions({task_session_id:id,journal:entry.journal,registry:()=>registry,verify:async()=>{signal.throwIfAborted();if(!executionOpen)throw Error("creation_resource_execution_closed");await verifyOwner((await entry.sessions.get(id))!);}});
      const permission=currentTaskComposition(originalComposition)?.permission_mode;
      const scoped=original.local_tool_policy?.schema_version===2;
      let teamFrame:TeamFrame|undefined;
      const allDefinitions=[...definitions,...contextCommands,
        ...(scoped && lease.reviewText ? [reviewCommand(entry,executionBinding,lease.reviewText,()=>teamFrame)] : []),
        ...(scoped && process.platform==="darwin" && (permission==="auto" || permission==="full-access") ?
          [computeCommand(executionBinding)] : []),
      ];
      mark("registry");
      registry=this.dependencies.assemblyDiagnostic?await this.dependencies.assemblyDiagnostic.run("registry.snapshot",()=>new AgentCommandRegistry(allDefinitions)):new AgentCommandRegistry(allDefinitions);
      mark("runner");
      const selected = (metadata.agent_composition && "selected_skills" in metadata.agent_composition ? metadata.agent_composition.selected_skills : []);
      const references = selected.length ? selected : [{
        id: "script-to-video",
        version: "1.0.0"
      }];
      const skills = references.map(reference => this.dependencies.skills.resolve(reference));
      if (skills.some(skill => !skill)) throw Error("creator_skill_unavailable");
      const available = registry.snapshot();
      const research="research_authorization" in original?original.research_authorization:undefined;
      const researchCommands=new Set(available.filter(command=>command.side_effect==="research"&&research?.allowed_actions.some(id=>id===command.id)).map(command=>command.id));
      const capabilities = "creation_authorization" in original ? original.creation_authorization?.capabilities : undefined;
      const composeOnly = capabilities?.length === 1 && capabilities[0] === "creation.compose";
      // The original command list remains available for receipt lookup only. Fresh decisions,
      // Skill discovery and dispatch all use the current settings and latest user message.
      const restrictTools = async (text:string,lookup=false) => {
        const direction = creationDirection(text);
        const grant = lookup ? research : !research || direction.offline ? undefined :
          freezeResearchAuthorization(await this.dependencies.researchSettings?.() ?? {}, research.connectors, research);
        // A changed preset cannot silently remove the reviewer or widen a live grant.
        const computeAllowed = !lookup && available.some(command=>command.id==="creation.compute")
          && currentTaskComposition((await entry.dependencies.metadata.get(id))?.agent_composition)?.permission_mode===permission
          && currentTaskComposition(metadata.agent_composition)?.permission_mode===permission;
        const searchAllowed=lookup || await this.dependencies.sessionSearchEnabled?.().catch(()=>false);
        const tools = available.filter(command => {
          if(command.id==="creation.sessions.search")return !!searchAllowed;
          if(!lookup && command.side_effect==="compute")return computeAllowed;
          if(!lookup && command.id==="creation.review.delegate" && (composeOnly || (!isCollaborationAddress(text) && direction.composeOnly)))return false;
          if(command.side_effect === "research") return grant?.allowed_actions.some(action=>action===command.id);
          if(!lookup && (composeOnly || direction.composeOnly) && ["pipeline.execute","creation.asset.analyze"].includes(command.id)) return false;
          return true;
        });
        if (!tools.length) throw Error("creator_commands_unavailable");
        return {tools,grant};
      };
      const policy = original.local_tool_policy;
      const stages = new DesktopCreationLiveStage(entry, lease.identity, requested.continuation_id,async()=>{
        await verifyOwner((await entry.sessions.get(id))!);
        const inputs=lease!.executionInputs(originalComposition?.model_overrides);
        const { template, authoring_recipes } = await this.templateInputs(signal, "stage");
        return creationExecutionInputsSchema.parse({...inputs,...(authoring_recipes?{authoring_recipes}:{}),...(template?{standard_template:template}:{})});
      });
      const approved = available.filter(command => command.side_effect === "local-write" && command.approval === "conditional" && command.idempotency === "keyed" &&
        [...(policy?.resource_mutations ?? []), ...(policy?.workspace_mutations ?? []), ...(policy?.source_mutations ?? []), ...(policy?.quality_mutations ?? []),...(policy?.asset_mutations ?? [])].some(ref => ref.id === command.id && ref.version === command.version)).map(({ id, version }) => ({ id, version }));
      if ("creation_authorization" in original && original.creation_authorization) approved.push(...available.filter(command => ["pipeline.execute","creation.compose","creation.asset.analyze","creation.fonts.pin"].includes(command.id) && command.version === "1.0.0").map(({id,version})=>({id,version})));
      approved.push(...available.filter(command=>["creation.compute","creation.review.delegate"].includes(command.id)||researchCommands.has(command.id)).map(({id,version})=>({id,version})));
      const skillTools = new ToolRegistry();
      const readSkillGrants = async (access:ResourceAccessContext):Promise<SkillRuntimeGrants> => {
        const scope=original.project_id===undefined?{kind:"global" as const}:{kind:"project" as const,project_id:original.project_id};
        if(!executionOpen||access.actor!=="agent"||canonicalCreationValue(access.task_scope)!==canonicalCreationValue(scope))throw Error("creation_skill_original_owner_mismatch");
        signal.throwIfAborted();await verifyOwner((await entry.sessions.get(id))!);
        const workspace = await this.dependencies.workspaceGrant?.(id);
        const projection=await project(),current=projection.head;
        if ((current?.continuation?.status !== "active" && !current?.continuation?.conversation) || current.continuation.continuation_id !== requested.continuation_id) throw Error("trial_context_closed");
        await verifyOwner((await entry.sessions.get(id))!,projection);
        const user=projection.events.findLast(event=>event.payload.type==="user.message");
        const message=user?.payload.type==="user.message"?user.payload.text:"";
        const {tools,grant}=await restrictTools(message);
        const permitted = tools.filter(command => {
          if (command.side_effect==="compute" || command.side_effect==="auxiliary") return false;
          if (command.id.startsWith("library.") || command.id.startsWith("render-style.")) return false;
          if (command.id.startsWith("workspace.") && (!workspace || workspace.revoked || !workspace.operations.includes(command.id.slice("workspace.".length) as typeof workspace.operations[number]))) return false;
          if (command.side_effect === "local-write") return approved.some(ref => ref.id === command.id && ref.version === command.version);
          if (["creation.compose", "pipeline.execute","creation.asset.analyze"].includes(command.id)) return "creation_authorization" in original && !!original.creation_authorization && approved.some(ref => ref.id === command.id && ref.version === command.version);
          return true;
        });
        const commands = Object.freeze(permitted.map(({id,version})=>Object.freeze({id,version})));
        const has = (id:string)=>commands.some(command=>command.id===id);
        const capabilities = Object.freeze(["text", ...((has("web.search")||has("web.fetch"))?["research.web"]:[]), ...(has("browser.open")&&has("browser.read")?["research.browser"]:[]), ...(workspace && has("workspace.read")?["authoring.workspace"]:[])]);
        const availability:NonNullable<SkillRuntimeGrants["effect_availability"]> = {schema_version:1,
          ...(workspace && !workspace.revoked ? {workspace}:{}),
          ...(grant && permitted.some(command=>command.side_effect==="research") ? {research:{policy_digest:digest(grant),network_policy:grant.network_policy,allowed_actions:grant.allowed_actions.filter(action=>has(action))}}:{}),
          ...("creation_authorization" in original && original.creation_authorization ? {media:{commands:commands.filter(ref=>ref.id==="creation.compose"||ref.id==="pipeline.execute")}}:{}),
        };
        return {tools:skillTools,commands,capabilities,permissions:{browser:false,scripts:false,credential_slots:[],network_hosts:[],workspace_prefixes:[]},effect_availability:availability};
      };
      resolveSkillGrants = async execution => {
        if (!executionOpen || execution.task_session_id !== id || execution.original.identity_digest !== original.identity_digest || execution.continuation.payload.type !== "continuation.start" || execution.continuation.payload.continuation_id !== requested.continuation_id) throw Error("creation_skill_original_owner_mismatch");
        await execution.revalidate();const grants=await readSkillGrants(execution.access);await execution.revalidate();return grants;
      };
      let continuation: CreationJournalEventV2 | undefined;
      // A command may read its own receipt during dispatch. The registry keeps
      // the task object across such calls. Retain only its operation identity,
      // never a grant or a caller-provided flag, scoped to this runner.
      const dispatches=new WeakMap<AgentCommandRunContext["task"],string>();
      const context = async (current:CreationStateV2, currentSignal:AbortSignal, purpose:Parameters<CreationRunnerDependencies["authorization"]["resolve"]>[2], projection?:ExecutionJournalProjection): Promise<AgentCommandRunContext> => {
        currentSignal.throwIfAborted();
        if (!projection) {
          projection=await project();
          await verifyOwner(current,projection);
        }
        const head = projection.head;
        const cursor = head?.continuation;
        if (!cursor || cursor.status !== "active" && !cursor.conversation) throw Error("creation_local_tool_continuation_required");
        if(cursor.continuation_id!==requested.continuation_id)throw Error("creation_local_tool_continuation_mismatch");
        let start: CreationJournalEventV2 | undefined;
        const requestPages=new Map<string,Extract<CreationJournalEventV2["payload"],{type:"model.request"}>["applied_resources"]>();
        const commands = new Map<string, Extract<CreationJournalEventV2["payload"], { type: "model.decision" }>>();
        let originalAction: CreationJournalEventV2 | undefined;
        let commandOrdinal: number | undefined;
        let commandCalls = 0;
        let message = "";
        const isResearch=purpose.kind==="command"&&researchCommands.has(purpose.tool.id);
        const independentlyBudgetedMedia=policy?.schema_version===2&&purpose.kind==="command"&&available.some(command=>command.id===purpose.tool.id&&command.version===purpose.tool.version&&command.side_effect==="external-cost");
        const projectEvent = (event:CreationJournalEventV2) => {
          const payload = event.payload;
          if (payload.type === "user.message") message = payload.text;
          if (!("continuation_id" in payload) || payload.continuation_id !== cursor.continuation_id) return;
          if(payload.type === "model.request")requestPages.set(event.event_id,payload.applied_resources);
          if (payload.type === "continuation.start") start = event;
          if (payload.type === "model.decision" && payload.decision.type === "command") commands.set(event.event_id, payload);
          if (payload.type === "action.intent" && commands.has(payload.decision_event_id)) {
            const selected=commands.get(payload.decision_event_id)?.decision;
            if(selected?.type==="command"&&researchCommands.has(selected.tool.id)===isResearch)commandCalls++;
            if (purpose.kind === "command" && payload.operation_id === purpose.operation_id) { originalAction = event; commandOrdinal = commandCalls; }
          }
        };
        projection.events.forEach(projectEvent);
        if (!start || start.payload.type !== "continuation.start" || start.payload.model_call_limit !== cursor.model_call_limit || start.payload.tool_call_limit !== cursor.tool_call_limit) throw Error("creation_local_tool_continuation_mismatch");
        if (continuation && canonicalCreationValue(start) !== canonicalCreationValue(continuation)) throw Error("creation_local_tool_continuation_mismatch");
        continuation ??= start;
        const {tools,grant} = await restrictTools(message, purpose.kind==="command" && purpose.phase==="lookup");
        const allowed = tools.map(({id,version})=>({id,version}));
        const permittedApprovals = approved.filter(ref=>allowed.some(item=>ref.id===item.id && ref.version===item.version));
        if (purpose.kind==="command" && !allowed.some(item=>item.id===purpose.tool.id && item.version===purpose.tool.version))
          throw Error("creation_command_not_authorized");
        const localLimit = isResearch?grant!.budget.max_operations:policy?policy.max_tool_calls:8;
        const finiteLimits = [localLimit,start.payload.tool_call_limit].filter((limit):limit is number=>typeof limit === "number");
        const maxCalls = finiteLimits.length?Math.min(...finiteLimits):null;
        const maxTime = isResearch&&purpose.kind==="command"?creatorResearchActionTimeoutMs(purpose.tool.id):policy?.max_time_ms ?? 300_000;
        const activeReservation=policy?.schema_version===2&&purpose.kind==="command"?cursor.execution_time?.reservations.find(item=>item.call_event_id===originalAction?.event_id):undefined;
        if(policy?.schema_version===2&&!independentlyBudgetedMedia&&purpose.kind==="command"&&purpose.phase!=="lookup"&&(!activeReservation||activeReservation.retained||activeReservation.elapsed_ms!==undefined||canonicalCreationValue(cursor.execution_time?.policy)!==canonicalCreationValue(policy.active_time)))throw Error("creation_active_time_reservation_missing");
        const deadline = isResearch ? Date.parse(activeReservation?.reserved_at??originalAction?.timestamp??start.timestamp)+Math.min(maxTime,activeReservation?.reserved_ms??maxTime) : policy?.schema_version===2 ? activeReservation?Date.parse(activeReservation.reserved_at)+Math.min(maxTime,activeReservation.reserved_ms):entry.dependencies.clock.now().getTime() : Date.parse(start.timestamp) + maxTime;
        if (purpose.kind === "command") {
          const intent = originalAction?.payload;
          const decision = intent?.type === "action.intent" ? commands.get(intent.decision_event_id)?.decision : undefined;
          if (!originalAction || (originalAction.payload.type==="action.intent" && originalAction.payload.conversation_id ? cursor.conversation : cursor)?.active_action?.event_id !== originalAction.event_id ||
              decision?.type !== "command" || decision.tool.id !== purpose.tool.id || decision.tool.version !== purpose.tool.version) throw Error("creation_local_tool_command_mismatch");
          if(decision.skill_trial){
            const claim=decision.skill_trial,trial=await new FileSkillEvaluationTrialStore(this.dependencies.entry.dependencies.root).read(claim.trial_id);
            const decisionRecord=intent?.type==="action.intent"?commands.get(intent.decision_event_id):undefined;
            const pages=decisionRecord?requestPages.get(decisionRecord.request_event_id):undefined;
            const expected=trial?.cases.find(item=>item.example_id===claim.example_id&&item.check_id===claim.check_id);
            if(!trial||!expected||trial.task_session_id!==id||trial.original_owner_digest!==original.identity_digest||trial.continuation_id!==cursor.continuation_id||trial.document_revision!==originalAction.document_revision||
              !pages?.some(page=>page.trial_id===trial.trial_id&&sameResourceRevision(page.ref,trial.candidate_ref)&&page.page_digest===trial.page_digest&&page.source.kind==="skill_file"&&page.source.path==="SKILL.md"&&page.offset===0)||
              expected.command.id!==decision.tool.id||expected.command.version!==decision.tool.version||expected.input_digest!==claim.input_digest)throw Error("skill_trial_case_binding_mismatch");
            if(purpose.phase!=="lookup")assertSkillTrialCaseInput(expected,decision.input,(command,input)=>registry.validateInput(command,input));
          }
          if (commandOrdinal === undefined || maxCalls!==null&&commandOrdinal > maxCalls || !independentlyBudgetedMedia && purpose.phase === "dispatch" && entry.dependencies.clock.now().getTime() >= deadline) throw Error("creation_local_tool_budget_exhausted");
        }
        return {
          signal: !independentlyBudgetedMedia && purpose.kind === "command" && purpose.phase === "dispatch" ? AbortSignal.any([currentSignal, AbortSignal.timeout(Math.max(1, Math.ceil(deadline - entry.dependencies.clock.now().getTime())))]) : currentSignal,
          task: agentTaskSchema.parse({
            id: `agtask_${digest(id).slice(0, 32)}`,
            goal: current.document.brief.objective || metadata.display_title,
            skill: references[0], allowed_commands: allowed, allocated_write_paths: [], depends_on: [],
            max_retries: 0, max_turns: 8, required_artifact_kinds: [], worker_role: skills[0]!.execution.worker_role
          }),
          autonomy: { allow_safe_local_reads: true, allow_safe_local_writes: permittedApprovals.length > 0, max_parallel_workers: 1 },
          approval: {
            approval_id: original.operation_id, bundle_digest: original.identity_digest,
            approved_commands: permittedApprovals,
            // This grant is scoped to this single admitted command; cumulative authority is checked above.
            budget: { max_approval_points: 0, max_cost_microunits: 0, max_time_ms: maxTime, max_tool_calls: maxCalls??1 }
          }
        };
      };
      const model=lease;
      resolveExecution=async(raw,phase)=>{
        phase=z.enum(["execute","lookup","reconcile"]).parse(phase);
        const executionSignal=raw.signal;
        executionSignal.throwIfAborted();
        if(!executionOpen)throw Error("creation_resource_execution_closed");
        const task=raw.task,dispatchOperation=dispatches.get(task);
        const owned=snapshotResourceOwnerInput({task,approval:raw.approval,autonomy:raw.autonomy,request:raw.request},executionDataSchema);
        if(!researchCommands.has(owned.request.command.id)&&!owned.request.command.id.startsWith("resources.") && !owned.request.command.id.startsWith("workspace.") && !owned.request.command.id.startsWith("assets.") && !["creation.review.delegate","creation.compute","creation.sessions.search","creation.files.read","creation.source.adopt","creation.source.refresh","creation.screenplay.revise","creation.caption.restore","creation.quality.review","creation.quality.repair","creation.production.samples","creation.series.impact","creation.fonts.search","creation.fonts.pin",creationMediaInspectReference.id].includes(owned.request.command.id))throw Error("creation_local_command_required");
        const current=await entry.sessions.get(id);
        executionSignal.throwIfAborted();
        if(!current)throw Error("creation_resource_owner_missing");
        const projection=await project();
        await verifyOwner(current,projection);
        const head=projection.head,active=head?.continuation;
        const nested=active?.conversation?.active_action && owned.request.command_id===`cmd_${active.conversation.active_action.event_id.replaceAll("-","")}` ? active.conversation : undefined;
        const lane=nested??active;
        if(!active||!nested&&active.status!=="active"||active.continuation_id!==requested.continuation_id||!lane?.active_action)throw Error("creation_resource_continuation_mismatch");
        let action:CreationJournalEventV2|undefined,decision:CreationJournalEventV2|undefined,start:CreationJournalEventV2|undefined;
        const requests=new Map<string,CreationJournalEventV2>();let latestIntent=-1;let user:CreationJournalEventV2|undefined;
        projection.events.forEach(event=>{
          const p=event.payload;
          if(p.type==="user.message"||p.type==="control.notice")latestIntent=Math.max(latestIntent,event.sequence);
          if(p.type==="model.request"&&p.continuation_id===requested.continuation_id)requests.set(event.event_id,event);
          if(nested&&event.event_id===nested.binding.message_event_id)user=event;
          if(event.event_id===lane.active_action!.event_id)action=event;
          if(event.event_id===lane.active_decision?.event_id)decision=event;
          if(p.type==="continuation.start"&&p.continuation_id===requested.continuation_id)start=event;
        });
        if(!action||action.payload.type!=="action.intent"||!decision||decision.payload.type!=="model.decision"||decision.payload.decision.type!=="command"||!start||start.payload.type!=="continuation.start"||action.payload.decision_event_id!==decision.event_id||action.payload.operation_id!==lane.active_action.operation_id)throw Error("creation_resource_action_mismatch");
        const originalRequest=requests.get(decision.payload.request_event_id),requestSequence=originalRequest?.sequence;
        if(nested&&(action.payload.conversation_id!==nested.conversation_id||decision.payload.conversation_id!==nested.conversation_id||originalRequest?.payload.type!=="model.request"||originalRequest.payload.conversation_id!==nested.conversation_id||!user||user.payload.type!=="user.message"||user.sequence!==nested.binding.message_sequence||digest(user)!==nested.binding.message_digest||digest(model.identity)!==nested.binding.model_digest))throw Error("creation_conversation_identity_mismatch");
        if(requestSequence===undefined||phase!=="lookup"&&latestIntent>requestSequence)throw Error("creation_resource_original_intent_changed");
        // A nested lookup carries the narrower dispatch list. Recompute that
        // exact authority while keeping the operation itself read-only. A new
        // recovery lookup still requires the full original receipt authority.
        if(dispatchOperation!==undefined&&dispatchOperation!==action.payload.operation_id)throw Error("creation_resource_authority_mismatch");
        const author=await context(current,executionSignal,{kind:"command",phase:phase==="lookup"&&dispatchOperation===undefined?"lookup":"dispatch",operation_id:action.payload.operation_id,tool:decision.payload.decision.tool},projection);
        const authority={task:author.task,approval:author.approval,autonomy:author.autonomy};
        if(canonicalCreationValue(authority)!==canonicalCreationValue({task:owned.task,approval:owned.approval,autonomy:owned.autonomy}))throw Error("creation_resource_authority_mismatch");
        if(dispatchOperation!==undefined)dispatches.set(owned.task,dispatchOperation); // revalidate() uses the detached snapshot
        const descriptor=registry.snapshot().find(item=>item.id===owned.request.command.id&&item.version===owned.request.command.version);
        if(phase==="lookup"&&!descriptor?.has_read_only_lookup)throw Error("creation_resource_lookup_unavailable");
        if(phase==="reconcile"&&descriptor?.idempotency!=="keyed")throw Error("creation_resource_reconcile_unavailable");
        const keyed=descriptor?.idempotency==="keyed";
        const expected=registry.authorize({schema_version:1,command_id:`cmd_${action.event_id.replaceAll("-","")}`,task_id:author.task.id,command:decision.payload.decision.tool,input:decision.payload.decision.input,...(keyed?{idempotency_key:digest({task_session_id:id,operation_id:action.payload.operation_id})}:{})},author);
        if(canonicalCreationValue(owned.request)!==canonicalCreationValue(expected))throw Error("creation_resource_command_mismatch");
        if(phase!=="lookup"&&(current.document.revision!==action.document_revision||current.session.current_stage!==action.stage||(!nested&&current.session.phase!=="working")))throw Error("creation_resource_original_work_changed");
        if(nested&&phase!=="lookup"&&(current.revision!==nested.binding.state_revision+(current.model_calls?.length??0)-(nested.binding.model_call_count??0)+(current.tool_calls?.length??0)-(nested.binding.tool_call_count??0)||digest(current.document)!==nested.binding.work_digest||digest(current.session.pending_review??null)!==nested.binding.review_digest||digest(current.session.execution_policy)!==nested.binding.policy_digest||digest({scope:current.session.scope,project_id:current.session.project_id??null})!==nested.binding.scope_digest||current.session.phase!==nested.binding.phase||descriptor?.side_effect==="external-cost"))throw Error("creation_conversation_work_changed");
        executionSignal.throwIfAborted();
        const finalState=await entry.sessions.get(id);if(!finalState)throw Error("creation_resource_owner_missing");
        const finalProjection=phase==="lookup"&&source==="intent"?await project():projection;
        await verifyOwner(finalState,finalProjection);
        // Authorization may await I/O. Check for cancellation or a superseding
        // message after it completes, before releasing the command to the host.
        const latest=await entry.journal.readHead(id);
        if(source==="intent"&&phase==="lookup"&&latest?.revision!==finalProjection.head?.revision)throw Error("creation_resource_action_changed");
        const finalLane=nested?latest?.continuation?.conversation:latest?.continuation;
        if((!nested&&latest?.continuation?.status!=="active")||latest?.continuation?.continuation_id!==requested.continuation_id||finalLane?.active_action?.event_id!==action.event_id||finalLane.active_decision?.event_id!==decision.event_id)throw Error("creation_resource_action_changed");
        if(phase!=="lookup") {
          if(latest.revision!==head!.revision||finalState.revision!==current.revision)throw Error("creation_resource_action_changed");
          const reservation=policy?.schema_version===2?latest.continuation?.execution_time?.reservations.find(item=>item.call_event_id===lane.active_action!.event_id):undefined;
          const researchTimeout=researchCommands.has(owned.request.command.id)?creatorResearchActionTimeoutMs(owned.request.command.id):undefined;
          const deadline=researchTimeout?Date.parse(reservation?.reserved_at??action.timestamp)+Math.min(researchTimeout,reservation?.reserved_ms??researchTimeout):policy?.schema_version===2?reservation?Date.parse(reservation.reserved_at)+Math.min(policy.max_time_ms,reservation.reserved_ms):0:Date.parse(start.timestamp)+(policy?.max_time_ms??300_000);
          if(entry.dependencies.clock.now().getTime()>=deadline)throw Error("creation_resource_deadline_exhausted");
        }
        executionSignal.throwIfAborted();if(!executionOpen)throw Error("creation_resource_execution_closed");
        const taskScope:ResourceScope=original.project_id===undefined?{kind:"global"}:{kind:"project",project_id:original.project_id};
        const management_evidence=creationManagementEvidence(id,taskScope,projection.events,requestSequence);
        const allow_global_write=!!management_evidence&&hasCreationManagementIntent(management_evidence.message)&&(taskScope.kind==="global"||/全局|global/iu.test(management_evidence.message));
        const access:ResourceAccessContext={actor:"agent",task_scope:taskScope,allow_global:true,allow_global_write};
        const resource_operation_id=management_evidence&&/^resources\.(knowledge|style|skill)\.mutate$/u.test(owned.request.command.id)?creationManagementOperation(management_evidence,resourceManagementMutationSlot(owned.request.command.id,owned.request.input)):owned.request.idempotency_key===undefined?undefined:`resource_operation_${createHash("sha256").update(JSON.stringify(["resource-agent-operation-v1",owned.request.task_id,owned.request.command,owned.request.idempotency_key])).digest("hex")}`;
        return Object.freeze({task_session_id:id,phase,source,original:freezeCopy(original),continuation:freezeCopy(start),action:freezeCopy(action),decision:freezeCopy(decision),request:freezeCopy(owned.request),access:freezeCopy(access),...(management_evidence?{management_evidence}:{}),model:model.identity,...(resource_operation_id?{resource_operation_id}:{}),revalidate:async()=>{await resolveExecution!({...owned,signal:executionSignal},phase);}});
      };
      const operations = stages.operations();
      const trials = new FileSkillEvaluationTrialStore(entry.dependencies.root);
      const admittedTrial = async (documentRevision:number,events:readonly CreationJournalEventV2[]) => {
        const decisions = new Map<string,CreationJournalEventV2>();
        const actions = new Map<string,CreationJournalEventV2>();
        const settled:CreationJournalEventV2[]=[];
        events.forEach(event=>{
          const p=event.payload;
          if (!("continuation_id" in p) || p.continuation_id!==requested.continuation_id) return;
          if (p.type==="model.decision") decisions.set(event.event_id,event);
          if (p.type==="action.intent") actions.set(event.event_id,event);
          if (p.type==="action.observation"&&p.status==="succeeded") settled.push(event);
        });
        for (const observation of settled.reverse()) {
          const p=observation.payload;
          if (p.type!=="action.observation"||typeof p.output!=="object"||p.output===null||Array.isArray(p.output)) continue;
          const output=z.object({trial_id:z.string().regex(/^trial_[a-zA-Z0-9_-]+$/u)}).passthrough().safeParse(p.output);
          if (!output.success) continue;
          const action=actions.get(p.action_event_id),decision=action?.payload.type==="action.intent"?decisions.get(action.payload.decision_event_id):undefined;
          if (!action||action.payload.type!=="action.intent"||action.payload.operation_id!==p.operation_id||!decision||decision.payload.type!=="model.decision"||decision.payload.decision.type!=="command"||decision.payload.decision.tool.id!=="resources.skill.trial"||decision.payload.decision.tool.version!=="1.0.0"||action.sequence>=observation.sequence||decision.sequence>=action.sequence) continue;
          const input=z.object({schema_version:z.literal(1),ref:resourceRevisionRefSchema.refine(ref=>ref.kind==="skill")}).strict().safeParse(decision.payload.decision.input);
          if (!input.success) continue;
          const trial=await trials.read(output.data.trial_id);
          if (!trial||trial.task_session_id!==id||trial.continuation_id!==requested.continuation_id||trial.action_event_id!==action.event_id||trial.action_operation_id!==action.payload.operation_id||trial.document_revision!==documentRevision||!sameResourceRevision(trial.candidate_ref,input.data.ref)||Date.parse(trial.deadline_at)<=entry.dependencies.clock.now().getTime()) continue;
          return {trial_id:trial.trial_id,candidate_ref:trial.candidate_ref,state_revision:trial.candidate_state_revision,page_digest:trial.page_digest};
        }
        return undefined;
      };
      // Stage media execution is a separate P3 admission. Existing full-pipeline admissions retain their own owner.
      let inlineMessage: {
        event_id: string;
        sequence: number;
        images: NonNullable<CreationDecisionOptions["message_images"]>;
      } | undefined;
      const readDecisions=original.project_id && this.dependencies.sessionSearchEnabled
        ? projectDecisionReader({owner:id,project:original.project_id,signal,sessions:entry.dependencies.metadata,
            journal:entry.journal,enabled:this.dependencies.sessionSearchEnabled,
            count:session=>entry.journal.readCommittedEventCount(session)})
        : undefined;
      const resourcePort:CreationRunnerDependencies["resources"]={
          validateDocument:async(current,proposed,active)=>{
            active.throwIfAborted();await verifyOwner(current);
            const latest=await entry.dependencies.metadata.get(id);if(!latest||latest.project_id!==original.project_id)throw Error("creation_session_missing");
            if(current.document.work_kind==="video"&&proposed.work_kind==="video")assertCreationAudioCapacity(current.document,proposed);
            await entry.dependencies.resources?.validateBindings?.(latest,current.document,proposed,active);
            await verifyOwner(current);active.throwIfAborted();
          },
          resolve: async (current, cursor) => {
            signal.throwIfAborted();
            const projection=await project({maxEvents:10000,error:"creation_source_context_limit"}),sourceEvents=projection.events;
            if(sourceEvents.length>10000)throw Error("creation_source_context_limit");
            await verifyOwner(current,projection);
            const latest = await entry.dependencies.metadata.get(id);
            if (!latest || latest.project_id !== original.project_id) throw Error("creation_session_missing");
            const latestUser=sourceEvents.findLast(event=>event.payload.type==="user.message");
            const queryText=(latestUser?.payload.type==="user.message"?latestUser.payload.text+" ":"")+current.document.brief.objective;
            let query="",queryBytes=0;for(const character of queryText){const size=new TextEncoder().encode(character).byteLength;if(queryBytes+size>2048)break;query+=character;queryBytes+=size;}
            const trial=await admittedTrial(current.document.revision,sourceEvents);
            const resolved = await entry.dependencies.resources?.resolve(latest, { purpose:"context",query,max_context_bytes:128*1024,boundResources:current.document.resource_bindings,...(current.document.style_selection?{boundStyleSelection:current.document.style_selection}:{}),signal, original: current.session, stage: current.session.current_stage, skillGrants:readSkillGrants, ...(trial?{trial}:{}) });
            const scope: ResourceScope = original.project_id ? {kind:"project",project_id:original.project_id} : {kind:"global"};
            const catalog = await this.dependencies.catalogChanges(scope,cursor);
            signal.throwIfAborted();
            await verifyOwner(current);

            const { template, authoring_recipes } = await this.templateInputs(signal, "context");
            const managedDirectory=await entry.dependencies.resources?.managedDirectory?.(latest,signal,{query:current.document.brief.objective.slice(0,512),stage:current.session.current_stage});
            const directory=managedDirectory?undefined:await entry.dependencies.resources?.directory?.(scope,signal);
            const approved_execution_request=await stages.approvedExecutionRequest(current);
            const decisions=await readDecisions?.();
            const execution_inputs=creationExecutionInputsSchema.parse({...(decisions?.length?{project_decisions:decisions}:{}),...(approved_execution_request?{approved_execution_request}:{}),...model.executionInputs(originalComposition?.model_overrides),...(managedDirectory?{managed_resource_directory:managedDirectory}:{}),...(directory?{resource_directory:directory}:{}),...(authoring_recipes?{authoring_recipes}:{}),...(template?{standard_template:template}:{standard_template_issue:"kernel_template_unavailable"})});
            const sources=await creationSourceViews(entry.dependencies.root,current,sourceEvents,entry.dependencies.artifacts);
            const latestMessage = sourceEvents.findLast(event => event.payload.type === "user.message" ||
              event.payload.type === "control.notice" && event.payload.text.startsWith("Continue creation: "));
            const latestBoundary = sourceEvents.findLast(event => event.payload.type === "user.message" || event.payload.type === "control.notice");
            const hasCurrentAttachment = latestMessage !== undefined && (latestMessage === latestBoundary ||
              intent?.user.event_id === latestMessage.event_id && intent.activation.sequence === latestBoundary?.sequence);
            const asset_references = await selectedMaterialEvidence(policy?.asset_access?.references ?? [], this.dependencies.materialCatalog, signal);
            const compositionFiles = await resolveCreationFileContexts(entry, id, currentTaskComposition(latest.agent_composition)?.file_references ?? [], signal);
            const compositionFilesById = new Map(compositionFiles.map(file => [file.reference.id, file]));
            const messageFiles = new Map<string, (typeof compositionFiles)[number]>();
            const analysisScope = original.analysis_scope;
            const allowsInline = hasCurrentAttachment && model.decisions.capabilities.vision && analysisScope?.modes.includes("vision") &&
              analysisScope.task_session_id === id && analysisScope.work_id === current.document.id &&
              canonicalCreationValue(analysisScope.scope) === canonicalCreationValue(scope);
            const inlineByteLimit = allowsInline && analysisScope ? Math.min(analysisScope.limits.max_source_bytes, MAX_TEXT_GENERATION_TOTAL_IMAGE_BYTES) : 0;
            const inlineImages: Array<NonNullable<CreationDecisionOptions["message_images"]>[number]> = [];
            let inlineBytes = 0;
            inlineMessage = undefined;
            if (latestMessage?.payload.type === "user.message") {
              for (const image of latestMessage.payload.images ?? []) {
                let file = compositionFilesById.get(image.reference.id);
                if (!file) {
                  try {
                    [file] = await resolveCreationFileContexts(entry, id, [image.reference], signal);
                  } catch {
                    // A missing message attachment still allows a text reply and a request to reattach it.
                    signal.throwIfAborted();
                    continue;
                  }
                }
                if (!file || canonicalCreationValue(file.reference) !== canonicalCreationValue(image.reference) ||
                    file.media_type !== image.media_type || file.media?.artifact.kind !== "image") continue;
                messageFiles.set(image.reference.id, file);
                // The normal vision tool retains access to the same file context when inline is unavailable.
                if (file.byte_count === 0 || inlineImages.length >= MAX_TEXT_GENERATION_IMAGES || inlineBytes + file.byte_count > inlineByteLimit ||
                    inlineImages[0] && inlineImages[0].resource.task_id !== file.resource.task_id) continue;
                inlineImages.push({ reference_id: image.reference.id, resource: file.resource });
                inlineBytes += file.byte_count;
              }
              if (inlineImages.length) inlineMessage = { event_id: latestMessage.event_id, sequence: latestMessage.sequence, images: inlineImages };
            }
            const file_references = [...messageFiles.values(), ...compositionFiles.filter(file => !messageFiles.has(file.reference.id))];
            await verifyOwner(current);
            const durable_observations=await creationDurableActionEvidence({root:entry.dependencies.root,state:current,events:sourceEvents,sessions:entry.sessions.store,artifacts:entry.dependencies.artifacts,verifyAdoptedImage:(ref,expected)=>resolveCreationAdoptedImage({root:entry.dependencies.root,resources:new TaskResourceStore(entry.dependencies.sourceTasksRoot??entry.dependencies.root),sessions:entry.sessions.store,artifacts:entry.dependencies.artifacts},current.session.task_session_id,ref,signal,undefined,expected),...(entry.dependencies.inputs?{verifyResource:entry.dependencies.inputs.verify.bind(entry.dependencies.inputs)}:{})});
            const native_outcome=await readCreationNativeOutcome(entry,current,latest,signal);
            const baselines = (await entry.readSeriesIteration(current,signal))?.baselines;
            const series_episode_baselines = baselines?.map(({episode_id, work, final_video, document}) => ({
              episode_id, work, final_video,
              audio_roles: (["music", "effect"] as const).filter(role =>
                document.audio_tracks.some(track => track.role === role && track.clips.length > 0)),
            }));
            const activated_intent_context=intent?{
              user_event_id:intent.user.event_id,activation_sequence:intent.activation.sequence,work_id:intent.grant.document.id,
            }:undefined;
            return {execution_inputs,catalog,asset_references,applied_resources:resolved?.pages ?? [],diagnostics:resolved?.diagnostics ?? [],source_links:{items:sources.links,truncated:sources.truncated},...(file_references.length?{file_references}:{}),durable_observations,...(native_outcome?{native_outcome}:{}),...(series_episode_baselines?.length?{series_episode_baselines}:{}),...(activated_intent_context?{activated_intent_context}:{})};
          }
        };
      const modelFailures=new WeakMap<object,CreationRuntimeModelFailureFacts>();
      const { driveConversation } = await import("./conversation-driver.js");
      const review = currentTaskComposition(metadata.agent_composition)?.permission_mode === "auto"
        ? createProposalReviewer({
          selection: model.identity.selection, text: model.reviewText, signal,
          enabled: () => this.dependencies.autoReviewEnabled?.() ?? Promise.resolve(false),
          authorize: async requestId => {
            const cursor = (await entry.journal.readHead(id))?.continuation;
            const current = await entry.dependencies.metadata.get(id);
            const request = cursor?.conversation?.active_request ?? cursor?.active_request;
            if (!executionOpen || request?.event_id !== requestId || cursor?.continuation_id !== requested.continuation_id ||
                currentTaskComposition(current?.agent_composition)?.permission_mode !== "auto") throw Error("review_request_changed");
            await verifyOwner((await entry.sessions.get(id))!);
          },
          reserve: (call_id, request_digest) => entry.reserveModelCall({
            task_session_id:id, call_id, request_digest, kind:"auxiliary", model_digest:digest(model.identity),
            estimated_cost:{kind:"unknown"},
          }, original),
        }) : undefined;
      const executionSelection = delegatedExecutionInput(original, state);
      const runner = new CreationRunner({
        ...(executionSelection ? {executionSelection} : {}),
        drive: flow => driveConversation(flow, model.identity.selection.model_id, review),
        recordFailure:(error,stage,signals)=>this.recordFailure(error,id,stage??"run",signals,typeof error==="object"&&error!==null?modelFailures.get(error):undefined),
        lookupCancelledAction:(action,decision,signal)=>lookupCancelledResearchAction(entry.dependencies.cancelledResearchLookup,action,decision,signal),
        executionInterruption: reason => executionInterruption(reason,model.identity.selection.model_id),
        conversationModelDigest:digest(model.identity),
        maxNoProgressRetries:original.budget.max_no_progress_retries??2,
        rateLimitPolicy:productionRateLimitPolicy,
        modelId:model.identity.selection.model_id,
        ...(policy?.schema_version===2?{executionTimePolicy:policy.active_time}:{}),
        ...(this.dependencies.phaseFeedback?{phaseFeedback:this.dependencies.phaseFeedback.forRunner({modelDigest:digest(model.identity),verify:async(current,active)=>{active.throwIfAborted();await verifyOwner(current);if(!executionOpen)throw Error("creation_resource_execution_closed");},resources:resourcePort.resolve})}:{}),
        sessions: entry.sessions,
        reserveToolCall:async input=>{await verifyOwner((await entry.sessions.get(id))!);await entry.reserveToolCall(input,original);},
        operations,
        journal: entry.journal,
        clock: entry.dependencies.clock,
        registry,
        decisions: {...model.decisions,
          ...(model.decisions.measureCompaction?{measureCompaction:(input:import("@onepix/agent-contracts").CreationContextCompactionInputV1)=>model.decisions.measureCompaction!(input)}:{}),
          ...(model.decisions.summarizeContext?{summarizeContext:async(input:import("@onepix/agent-contracts").CreationContextCompactionInputV1,options:{signal:AbortSignal})=>{
            const head=await entry.journal.readHead(id),cursor=head?.continuation;
            const request=cursor?.conversation?.active_compaction??cursor?.active_compaction;
            if(!request)throw Error("creation_compaction_original_request_missing");
            options.signal.throwIfAborted();await verifyOwner((await entry.sessions.get(id))!);
            if(!executionOpen)throw Error("creation_resource_execution_closed");
            await entry.reserveModelCall({task_session_id:id,call_id:`model_${request.event_id}`,kind:"main",request_digest:digest(input),model_digest:digest(model.identity),estimated_cost:{kind:"unknown"}},original);
            options.signal.throwIfAborted();
            const summary=await model.decisions.summarizeContext!(input,options);
            options.signal.throwIfAborted();await verifyOwner((await entry.sessions.get(id))!);
            if(!executionOpen)throw Error("creation_resource_execution_closed");
            return summary;
          }}:{}),
          decide:async(turn,options)=>{
          let modelStage:CreationRuntimeModelFailureFacts["model_stage"]="owner_verification";
          try {
            const head=await entry.journal.readHead(id),cursor=head?.continuation;
            const request=cursor?.conversation?.active_request??cursor?.active_request??(cursor?.phase_feedback?{event_id:cursor.phase_feedback.request_event_id}:undefined);
            if(!request)throw Error("creation_model_original_request_missing");
            await verifyOwner((await entry.sessions.get(id))!);
            options.signal.throwIfAborted();
            const currentMessage = turn.current_user_request;
            teamFrame={selections:currentTaskComposition(originalComposition)?.source_selections,request:request.event_id,observations:turn.observations,user:currentMessage,pages:options.applied_resources,
              inputs:{...(turn.execution_inputs?.managed_resource_directory?{managed_resource_directory:turn.execution_inputs.managed_resource_directory}:{}),
                ...(turn.execution_inputs?.project_decisions?{project_decisions:turn.execution_inputs.project_decisions}:{})},episodes:turn.series_episode_baselines};
            if(cursor?.conversation?.binding.collaboration_followup)return addressedDecision(entry,turn);
            modelStage="budget_reservation";
            await entry.reserveModelCall({task_session_id:id,call_id:`model_${request.event_id}`,kind:"main",request_digest:digest(turn),model_digest:digest(model.identity),estimated_cost:{kind:"unknown"}},original);
            options.signal.throwIfAborted();
            modelStage="adapter";
            const messageImages = inlineMessage && currentMessage && currentMessage.event_id === inlineMessage.event_id &&
              currentMessage.sequence === inlineMessage.sequence ? inlineMessage.images : undefined;
            const decision = await model.decisions.decide(turn, messageImages ? { ...options, message_images: messageImages } : options);
            if (decision.type !== "reply" || decision.planning_intent !== "ready" || cursor?.conversation || cursor?.phase_feedback ||
                !intent?.grant.retained_final_composition ||
                !intent.grant.creation_authorization?.capabilities.includes("creation.compose") ||
                currentMessage?.event_id !== intent.user.event_id || turn.phase !== "working" ||
                turn.current_stage !== "final" || turn.review_state?.pending_review || turn.document.work_kind !== "video" ||
                turn.execution_policy.mode !== "plan_review" || turn.execution_policy.approved_plan_revision !== null) return decision;

            // An earlier failed edit may already contain music. Resume that saved
            // edit on an explicit continuation, or when this request edits it again.
            const intentDocument = intent.grant.document;
            if (intent.grant.retained_final_audio_base && !isConversationRecoveryRequest(currentMessage.text) &&
                (intentDocument.work_kind !== "video" || !matchesRetainedAudioDelta(intentDocument, turn.document))) return decision;

            const retained = await retainedFinalAudioBase(entry, intent.grant);
            if (!retained || !matchesRetainedAudioDelta(retained, turn.document)) return decision;
            if (!turn.tools.some(({tool}) => tool.id === "creation.compose" && tool.version === "1.0.0")) return {...decision, planning_intent:"none"};

            // A failed preparation can precede the operation receipt. Check the
            // original journal before routing another export of the same edit.
            const exportDecisions = new Set<string>();
            let attempted = false;
            await entry.journal.visit(id, event => {
              if (event.sequence <= intent.activation.sequence || event.document_revision !== turn.document.revision) return;
              const p = event.payload;
              if (p.type === "model.decision" && p.decision.type === "command" && p.decision.tool.id === "creation.compose" &&
                  p.decision.input && typeof p.decision.input === "object" && !Array.isArray(p.decision.input) &&
                  p.decision.input.purpose === "export") exportDecisions.add(event.event_id);
              if (p.type === "action.intent" && exportDecisions.has(p.decision_event_id)) attempted = true;
            });
            options.signal.throwIfAborted();
            if (attempted) return {...decision, planning_intent:"none"};

            return {schema_version:2, type:"command", tool:{id:"creation.compose",version:"1.0.0"}, input:{purpose:"export"},
              assistant_message:turn.document.brief.language.startsWith("zh") ? "使用现有画面和已保存的配乐进行本地合成。" : "Compose the existing footage with the saved soundtrack locally."};
          } catch(error) {
            let admission:ReturnType<DesktopCreationEntry["recoveryAdmission"]>;
            try {admission=entry.recoveryAdmission();} catch {/* Admission itself may be unavailable. */}
            const lost=admission?.signal.reason;
            // The boundary proves no adapter invocation took place. A transport
            // failure after invocation can never acquire this retry authority.
            let failure = error;
            if (modelStage !== "adapter" && admission?.signal.aborted &&
                lost instanceof NativeFsGuardClientError && lost.code === "NATIVE_FS_GUARD_EXECUTION_LOST") {
              failure = new CreationModelNotDispatchedError();
            } else if (modelStage === "budget_reservation" && error instanceof CreationSessionError && error.code === "AUTHORIZATION_DENIED") {
              failure = new CreationModelNotDispatchedError("model_authorization_denied");
            }
            if(this.dependencies.recordFailure&&typeof failure==="object"&&failure!==null)try {
              const aborted=admission?.signal.aborted;
              modelFailures.set(failure,{model_stage:modelStage,...(typeof aborted==="boolean"?{native_admission_aborted:aborted}:{}),...(lost instanceof NativeFsGuardClientError&&lost.loss?{native_lease:lost.loss}:{})});
            } catch {/* Observation only. */}
            throw failure;
          }
        }},
        authorization: {
          resolve:async(current,active,purpose)=>{
            if(this.dependencies.assemblyDiagnostic&&purpose.kind==="context")return this.dependencies.assemblyDiagnostic.run("authorization.context",()=>context(current,active,purpose));
            const issued=await context(current,active,purpose);
            if(purpose.kind==="command"&&purpose.phase==="dispatch")dispatches.set(issued.task,purpose.operation_id);
            return issued;
          }
        },
        context: {
          fits: (turn, resources) => model.decisions.fitsContext!(turn, resources),
          ...(model.contextBudgetSource ? {source:model.contextBudgetSource} : {}),
          ...(model.decisions.measureContext?{measure:(turn,resources)=>model.decisions.measureContext!(turn,resources)}:{})
        },
        resources:this.dependencies.assemblyDiagnostic?{validateDocument:resourcePort.validateDocument!,resolve:(current,after)=>this.dependencies.assemblyDiagnostic!.run("resources.resolve",()=>resourcePort.resolve(current,after))}:resourcePort,
        artifacts: {
          verify: (session, ref) => this.dependencies.verifyArtifact(session, ref)
        },
        generation: { prepare: stages.prepare,project:stages.project,reviewCheck:stages.reviewCheck,settled:stages.settled }
      });
      signal.throwIfAborted();
      return {
        runner,
        release: () => {executionOpen=false;lease!.release();}
      };
    } catch (error) {
      executionOpen=false;lease?.release();
      throw error;
    }
  }
}
