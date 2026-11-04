import {productionCapabilitySchema,type ProductionCapabilityV1} from "@onepix/model-ports";
import {imageGenerationConstraintsSchema,type ImageGenerationConstraints} from "@onepix/model-ports";
import {workflowReferenceInputsSchema,type WorkflowReferenceInputs} from "@onepix/model-ports";
import {speechConfigurationSchema,type SpeechConfiguration} from "@onepix/model-ports";
import type { CapabilitySelection } from "@onepix/application";
import {
  modelDescriptorSchema,
  isModelCapabilityCandidate,
  providerConfigSnapshotSchema,
  providerDescriptorSchema,
  providerInvocationScopeSchema,
  providerProfileIdSchema,
  workflowDescriptorSchema,
  ProviderOperationError,
  type ImageGenerationPort,
  type ManagedTextGenerationPort,
  type AudioTranscriptionPort,
  type ModelDescriptor,
  type ProviderCapability,
  type ConfiguredModelCatalogEntry,
  type ConfiguredWorkflowCatalogEntry,
  type ExactProviderCapabilityDefaults,
  type ProviderConfigSnapshot,
  type ProviderDescriptor,
  type ProviderInvocationScope,
  type ProviderRegistryLease,
  type ProviderRegistrySnapshot,
  type RealtimeSpeechPort,
  type ProviderSnapshotId,
  type ProviderProfileId,
  type SafeProviderProfileV4,
  type SpeechSynthesisPort,
  type TextGenerationPort,
  type TextEmbeddingPort,
  type VideoGenerationInput,
  type VideoGenerationPort,
  type VisionAnalysisPort,
  type WorkflowExecutionPort,
  type WorkflowDescriptor,
} from "@onepix/model-ports";

import { createProviderFailure } from "./failure.js";
import { canonicalProviderJson } from "./canonical-json.js";
import { ProviderConcurrencyRegistry } from "./semaphore.js";
import {
  directMediaModelBindingKey,
  directMediaModelBindingKeyForModel,
  directMediaModelBindingMatchesModel,
  verifyDirectMediaModelBinding,
  type DirectMediaCapability,
  type DirectMediaModelBinding,
} from "../direct-media/index.js";
import type { ProviderHttpTransport } from "../node/http-transport.js";

export type ProviderConnectionCapability =
  | { readonly mode: "local-validation" }
  | {
      readonly mode: "remote-safe";
      probe(signal: AbortSignal): Promise<void>;
    };

export interface ProviderAdapterRegistration {
  readonly connection: ProviderConnectionCapability;
  readonly descriptor: ProviderDescriptor;
  readonly workflow_reference_inputs?:Readonly<Record<string,WorkflowReferenceInputs>>;
  readonly production_capabilities?:Readonly<Record<string,ProductionCapabilityV1>>;
  readonly production_workflow_capabilities?:Readonly<Record<string,ProductionCapabilityV1>>;
  readonly image_configurations?:Readonly<Record<string,ImageGenerationConstraints>>;
  readonly speech_configurations?:Readonly<Record<string,SpeechConfiguration>>;
  readonly directMediaBindings?: readonly DirectMediaModelBinding[];
  readonly models: readonly ModelDescriptor[];
  readonly profile_id: ProviderProfileId;
  readonly workflows?: readonly WorkflowDescriptor[];
  createEmbedding?(
    model: ModelDescriptor,
    context: ProviderAdapterContext,
  ): TextEmbeddingPort;
  createImage?(
    model: ModelDescriptor,
    context: ProviderAdapterContext,
  ): ImageGenerationPort;
  createManagedText?(
    model: ModelDescriptor,
    context: ProviderAdapterContext,
  ): ManagedTextGenerationPort;
  createRealtimeSpeech?(
    model: ModelDescriptor,
    context: ProviderAdapterContext,
  ): RealtimeSpeechPort;
  createTranscription?(
    model: ModelDescriptor,
    context: ProviderAdapterContext,
  ): AudioTranscriptionPort;
  createSpeech?(
    model: ModelDescriptor,
    context: ProviderAdapterContext,
  ): SpeechSynthesisPort;
  createText?(
    model: ModelDescriptor,
    context: ProviderAdapterContext,
  ): TextGenerationPort;
  createVideo?(
    model: ModelDescriptor,
    context: ProviderAdapterContext,
  ): VideoGenerationPort;
  createVision?(
    model: ModelDescriptor,
    context: ProviderAdapterContext,
  ): VisionAnalysisPort;
  createWorkflow?(
    model: ModelDescriptor,
    workflow: WorkflowDescriptor,
    context: ProviderAdapterContext,
  ): WorkflowExecutionPort;
  dispose(): void;
}

export interface ProviderAdapterContext {
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly http: ProviderHttpTransport;
  readonly profile: SafeProviderProfileV4;
  readonly snapshot_id: ProviderSnapshotId;
}

export interface ImmutableProviderRegistrySnapshotOptions {
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly http: ProviderHttpTransport;
  readonly invocation_scopes_by_profile: Readonly<
    Record<string, readonly ProviderInvocationScope[]>
  >;
  readonly registrations: readonly ProviderAdapterRegistration[];
  readonly snapshot: ProviderConfigSnapshot;
}

interface FrozenRegistration {
  readonly production_capabilities:Readonly<Record<string,ProductionCapabilityV1>>;
  readonly production_workflow_capabilities:Readonly<Record<string,ProductionCapabilityV1>>;
  readonly workflow_reference_inputs:Readonly<Record<string,WorkflowReferenceInputs>>;
  readonly image_configurations:Readonly<Record<string,ImageGenerationConstraints>>;
  readonly speech_configurations:Readonly<Record<string,SpeechConfiguration>>;
  readonly connection: ProviderConnectionCapability;
  readonly createEmbedding: ProviderAdapterRegistration["createEmbedding"];
  readonly createImage: ProviderAdapterRegistration["createImage"];
  readonly createManagedText: ProviderAdapterRegistration["createManagedText"];
  readonly createRealtimeSpeech: ProviderAdapterRegistration["createRealtimeSpeech"];
  readonly createSpeech: ProviderAdapterRegistration["createSpeech"];
  readonly createText: ProviderAdapterRegistration["createText"];
  readonly createTranscription: ProviderAdapterRegistration["createTranscription"];
  readonly createVideo: ProviderAdapterRegistration["createVideo"];
  readonly createVision: ProviderAdapterRegistration["createVision"];
  readonly createWorkflow: ProviderAdapterRegistration["createWorkflow"];
  readonly descriptor: ProviderDescriptor;
  readonly directMediaBindings: Readonly<Record<string, DirectMediaModelBinding>>;
  readonly dispose: () => void;
  readonly models: Readonly<Record<string, ModelDescriptor>>;
  readonly profile_id: ProviderProfileId;
  readonly source: ProviderAdapterRegistration;
  readonly workflows: Readonly<Record<string, WorkflowDescriptor>>;
}

interface RegistrationOwnership {
  readonly dispose: () => void;
  disposed: boolean;
  owners: number;
}

interface ResolvedModel {
  readonly model: ModelDescriptor;
  readonly profile: ProviderConfigSnapshot["profiles"][number];
  readonly registration: FrozenRegistration;
  readonly registeredModel: ModelDescriptor;
}

interface ResolvedWorkflow extends ResolvedModel {
  readonly workflow: WorkflowDescriptor;
}

const CORE_ADAPTER = { id: "provider-core", version: "1.0.0" } as const;
const CORE_CORRELATION_ID = "correlation_00000000000000000000000000";
const CAPABILITIES: readonly (keyof ExactProviderCapabilityDefaults)[] = [
  "embedding",
  "text",
  "vision",
  "image",
  "video",
  "realtime-speech",
  "speech",
  "transcription",
  "workflow",
];
const registrationOwnerships = new WeakMap<ProviderAdapterRegistration, RegistrationOwnership>();

export class ImmutableProviderRegistrySnapshot implements ProviderRegistrySnapshot {
  readonly #catalogs: Readonly<
    Record<ProviderInvocationScope, readonly ConfiguredModelCatalogEntry[]>
  >;
  readonly #context: Omit<ProviderAdapterContext, "profile">;
  readonly #defaultsByScope: Readonly<
    Record<ProviderInvocationScope, ExactProviderCapabilityDefaults>
  >;
  readonly #models: Readonly<Record<string, ResolvedModel>>;
  readonly #workflows: Readonly<Record<string, ResolvedWorkflow>>;
  readonly #profileScopes: Readonly<
    Record<string, readonly ProviderInvocationScope[]>
  >;
  readonly #ownerships: readonly RegistrationOwnership[];
  readonly #workflowCatalogs: Readonly<
    Record<ProviderInvocationScope, readonly ConfiguredWorkflowCatalogEntry[]>
  >;
  #disposed = false;
  #retained = 0;
  #retired = false;

  readonly catalog: readonly ConfiguredModelCatalogEntry[];
  readonly defaults: ExactProviderCapabilityDefaults;
  readonly snapshot: ProviderConfigSnapshot;
  readonly snapshot_id: ProviderSnapshotId;
  readonly workflow_catalog: readonly ConfiguredWorkflowCatalogEntry[];

  constructor(options: ImmutableProviderRegistrySnapshotOptions) {
    this.snapshot = freezeValue(providerConfigSnapshotSchema.parse(options.snapshot)) as ProviderConfigSnapshot;
    this.snapshot_id = this.snapshot.snapshot_id;
    this.#context = Object.freeze({
      concurrency: options.concurrency,
      http: options.http,
      snapshot_id: this.snapshot_id,
    });

    const registrations = createRegistrations(options.registrations);
    const models = createModels(this.snapshot, registrations);
    const workflows = createWorkflows(models);
    const profileScopes = createProfileInvocationScopes(
      this.snapshot,
      options.invocation_scopes_by_profile,
    );
    validateWorkflowReadiness(models, workflows);
    validateDefaults(this.snapshot.defaults, models, workflows);
    validateAgentDefaultScope(this.snapshot, profileScopes);
    const ownerships = acquireRegistrationOwnerships(registrations);

    this.#models = models;
    this.#workflows = workflows;
    this.#profileScopes = profileScopes;
    this.#ownerships = ownerships;
    this.#catalogs = Object.freeze({
      "agent-interactive": createScopedCatalog(
        models,
        profileScopes,
        "agent-interactive",
      ),
      direct: createScopedCatalog(models, profileScopes, "direct"),
    });
    this.#defaultsByScope = Object.freeze({
      "agent-interactive": createScopedDefaults(
        this.snapshot.defaults,
        profileScopes,
        "agent-interactive",
      ),
      direct: createScopedDefaults(
        this.snapshot.defaults,
        profileScopes,
        "direct",
      ),
    });
    this.#workflowCatalogs = Object.freeze({
      "agent-interactive": createScopedWorkflowCatalog(
        workflows,
        profileScopes,
        "agent-interactive",
      ),
      direct: createScopedWorkflowCatalog(workflows, profileScopes, "direct"),
    });
    this.catalog = this.#catalogs.direct;
    this.defaults = this.#defaultsByScope.direct;
    this.workflow_catalog = this.#workflowCatalogs.direct;
  }

  resolveEmbedding(selection: CapabilitySelection): TextEmbeddingPort {
    return this.#resolveEmbedding("direct", selection);
  }

  #resolveEmbedding(scope: ProviderInvocationScope, selection: CapabilitySelection): TextEmbeddingPort {
    this.#assertUsable();
    const resolved = this.#resolve(scope, selection);
    const factory = resolved?.registration.createEmbedding;
    if (selection.workflow_id !== undefined || !canResolveCapability(resolved, "embedding", factory)) throw unavailable(selection, resolved);
    return factory!(resolved.model, Object.freeze({ ...this.#context, profile: resolved.profile }));
  }

  resolveText(selection: CapabilitySelection): TextGenerationPort {
    return this.#resolveText("direct", selection);
  }

  resolveManagedText(selection: CapabilitySelection): ManagedTextGenerationPort {
    return this.#resolveManagedText("direct", selection);
  }

  resolveRealtimeSpeech(selection: CapabilitySelection): RealtimeSpeechPort {
    return this.#resolveRealtimeSpeech("direct", selection);
  }

  #resolveRealtimeSpeech(
    scope: ProviderInvocationScope,
    selection: CapabilitySelection,
  ): RealtimeSpeechPort {
    this.#assertUsable();
    const resolved = this.#resolve(scope, selection);
    const factory = resolved?.registration.createRealtimeSpeech;
    if (!canResolveCapability(resolved, "realtime-speech", factory)) {
      throw unavailable(selection, resolved);
    }
    return factory!(resolved.model, Object.freeze({
      ...this.#context,
      profile: resolved.profile,
    }));
  }

  #resolveManagedText(
    scope: ProviderInvocationScope,
    selection: CapabilitySelection,
  ): ManagedTextGenerationPort {
    this.#assertUsable();
    const resolved = this.#resolve(scope, selection);
    const factory = resolved?.registration.createManagedText;
    if (
      scope !== "agent-interactive" ||
      !canResolveCapability(resolved, "text", factory)
    ) throw unavailable(selection, resolved);
    return factory!(resolved.model, Object.freeze({
      ...this.#context,
      profile: resolved.profile,
    }));
  }

  resolveTranscription(selection: CapabilitySelection): AudioTranscriptionPort {
    return this.#resolveTranscription("direct", selection);
  }

  #resolveTranscription(
    scope: ProviderInvocationScope,
    selection: CapabilitySelection,
  ): AudioTranscriptionPort {
    this.#assertUsable();
    const resolved = this.#resolve(scope, selection);
    const factory = resolved?.registration.createTranscription;
    if (!canResolveCapability(resolved, "transcription", factory)) {
      throw unavailable(selection, resolved);
    }
    return factory!(resolved.model, Object.freeze({
      ...this.#context,
      profile: resolved.profile,
    }));
  }

  #resolveText(
    scope: ProviderInvocationScope,
    selection: CapabilitySelection,
  ): TextGenerationPort {
    this.#assertUsable();
    const resolved = this.#resolve(scope, selection);
    const factory = resolved?.registration.createText;
    if (!canResolveCapability(resolved, "text", factory)) throw unavailable(selection, resolved);
    return factory!(resolved.model, Object.freeze({
      ...this.#context,
      profile: resolved.profile,
    }));
  }

  resolveVision(selection: CapabilitySelection): VisionAnalysisPort {
    return this.#resolveVision("direct", selection);
  }

  #resolveVision(
    scope: ProviderInvocationScope,
    selection: CapabilitySelection,
  ): VisionAnalysisPort {
    this.#assertUsable();
    const resolved = this.#resolve(scope, selection);
    const factory = resolved?.registration.createVision;
    if (!canResolveCapability(resolved, "vision", factory)) throw unavailable(selection, resolved);
    return factory!(resolved.model, Object.freeze({
      ...this.#context,
      profile: resolved.profile,
    }));
  }

  resolveImage(selection: CapabilitySelection): ImageGenerationPort {
    return this.#resolveImage("direct", selection);
  }

  #resolveImage(
    scope: ProviderInvocationScope,
    selection: CapabilitySelection,
  ): ImageGenerationPort {
    this.#assertUsable();
    const resolved = this.#resolve(scope, selection);
    const factory = resolved?.registration.createImage;
    if (!canResolveCapability(resolved, "image", factory)) throw unavailable(selection, resolved);
    return factory!(resolved.model, Object.freeze({
      ...this.#context,
      profile: resolved.profile,
    }));
  }

  resolveVideo(selection: CapabilitySelection): VideoGenerationPort {
    return this.#resolveVideo("direct", selection);
  }

  #resolveVideo(
    scope: ProviderInvocationScope,
    selection: CapabilitySelection,
  ): VideoGenerationPort {
    this.#assertUsable();
    const resolved = this.#resolve(scope, selection);
    const factory = resolved?.registration.createVideo;
    if (!canResolveCapability(resolved, "video", factory)) throw unavailable(selection, resolved);
    return factory!(resolved.model, Object.freeze({
      ...this.#context,
      profile: resolved.profile,
    }));
  }

  productionCapabilities(selection:CapabilitySelection,capability:"image"|"video"|"speech"){return this.#productionCapabilities("direct",selection,capability);}
  #productionCapabilities(scope:ProviderInvocationScope,selection:CapabilitySelection,capability:"image"|"video"|"speech"):ProductionCapabilityV1|undefined{
    this.#assertUsable();const resolved=this.#resolve(scope,selection),factory=capability==="image"?resolved?.registration.createImage:capability==="video"?resolved?.registration.createVideo:resolved?.registration.createSpeech;
    if(selection.workflow_id){const workflow=this.#workflows[workflowKey(selection.profile_id,selection.model_id,selection.workflow_id)];if(!canResolveWorkflow(workflow)||!this.#allows(scope,workflow.profile.profile_id))throw unavailable(selection,resolved);const characterized=workflow.registration.production_workflow_capabilities[selection.workflow_id];return characterized?.capability===capability?characterized:undefined;}
    if(!canResolveCapability(resolved,capability,factory))throw unavailable(selection,resolved);
    const descriptor=resolved.registration.production_capabilities[resolved.model.model_id];if(descriptor?.capability===capability)return descriptor;
    const speech=capability==="speech"?resolved.registration.speech_configurations[resolved.model.model_id]:undefined;if(!speech)return undefined;
    return productionCapabilitySchema.parse({schema_version:1,mapping_version:"production-routes-1",adapter:resolved.model.adapter,model_id:resolved.model.model_id,model_version:resolved.model.version,capability:"speech",routes:[{id:"speech",subjects:["human","animal","object","scene","other"],inputs:speech.reference_audio?[{role:"reference_audio",min:0,max:1,media_types:["audio/wav","audio/mpeg","audio/mp4"],max_bytes:16*1024*1024,streaming:false}]:[],max_total_bytes:16*1024*1024,reference_derivation:false,lip_sync:"none",duration_seconds:[],voices:speech.voice_ids??[],custom_voice_ids:speech.custom_voice_id_allowed}]});
  }
  imageConfiguration(selection:CapabilitySelection){return this.#imageConfiguration("direct",selection);}
  #imageConfiguration(scope:ProviderInvocationScope,selection:CapabilitySelection):ImageGenerationConstraints|undefined{
    this.#assertUsable();const resolved=this.#resolve(scope,selection),factory=resolved?.registration.createImage;
    if(selection.workflow_id!==undefined||!canResolveCapability(resolved,"image",factory))throw unavailable(selection,resolved);
    return resolved.registration.image_configurations[resolved.model.model_id];
  }
  imageInputRoles(selection:CapabilitySelection):readonly "reference_image"[]{return this.#imageInputRoles("direct",selection);}
  #imageInputRoles(scope:ProviderInvocationScope,selection:CapabilitySelection):readonly "reference_image"[]{
    this.#assertUsable();const resolved=this.#resolve(scope,selection),factory=resolved?.registration.createImage;
    if(selection.workflow_id!==undefined||!canResolveCapability(resolved,"image",factory))throw unavailable(selection,resolved);
    const binding=resolved.registration.directMediaBindings[directMediaModelBindingKeyForModel(resolved.profile.profile_id,resolved.model,"image")];
    if(!binding||binding.protocol.input_roles.some(role=>role!=="reference_image"))throw unavailable(selection,resolved);
    return Object.freeze(binding.protocol.input_roles.filter((role):role is "reference_image"=>role==="reference_image"));
  }
  videoInputRoles(
    selection: CapabilitySelection,
  ): readonly VideoGenerationInput["kind"][] {
    return this.#videoInputRoles("direct", selection);
  }

  #videoInputRoles(
    scope: ProviderInvocationScope,
    selection: CapabilitySelection,
  ): readonly VideoGenerationInput["kind"][] {
    this.#assertUsable();
    const resolved = this.#resolve(scope, selection);
    const factory = resolved?.registration.createVideo;
    if (
      selection.workflow_id !== undefined ||
      !canResolveCapability(resolved, "video", factory)
    ) {
      throw unavailable(selection, resolved);
    }
    const binding = resolved.registration.directMediaBindings[
      directMediaModelBindingKeyForModel(
        resolved.profile.profile_id,
        resolved.model,
        "video",
      )
    ];
    if (binding === undefined) throw unavailable(selection, resolved);
    return Object.freeze([...binding.protocol.input_roles]);
  }

  speechConfiguration(selection:CapabilitySelection){return this.#speechConfiguration("direct",selection);}
  #speechConfiguration(scope:ProviderInvocationScope,selection:CapabilitySelection):SpeechConfiguration|undefined{
    this.#assertUsable();const resolved=this.#resolve(scope,selection),factory=resolved?.registration.createSpeech;
    if(selection.workflow_id!==undefined||!canResolveCapability(resolved,"speech",factory))throw unavailable(selection,resolved);
    return resolved.registration.speech_configurations[resolved.model.model_id];
  }
  resolveSpeech(selection: CapabilitySelection): SpeechSynthesisPort {
    return this.#resolveSpeech("direct", selection);
  }

  #resolveSpeech(
    scope: ProviderInvocationScope,
    selection: CapabilitySelection,
  ): SpeechSynthesisPort {
    this.#assertUsable();
    const resolved = this.#resolve(scope, selection);
    const factory = resolved?.registration.createSpeech;
    if (!canResolveCapability(resolved, "speech", factory)) throw unavailable(selection, resolved);
    return factory!(resolved.model, Object.freeze({
      ...this.#context,
      profile: resolved.profile,
    }));
  }

  workflowReferenceInputs(selection:CapabilitySelection){return this.#workflowReferenceInputs("direct",selection);}
  #workflowReferenceInputs(scope:ProviderInvocationScope,selection:CapabilitySelection):WorkflowReferenceInputs|undefined{
    this.#assertUsable();const resolved=this.#resolve(scope,selection),workflow=selection.workflow_id?this.#workflows[workflowKey(selection.profile_id,selection.model_id,selection.workflow_id)]:undefined;
    if(!canResolveWorkflow(workflow)||!this.#allows(scope,workflow.profile.profile_id))throw unavailable(selection,resolved);
    return workflow.registration.workflow_reference_inputs[workflow.workflow.workflow_id];
  }
  resolveWorkflow(selection: CapabilitySelection, workflowId: string): WorkflowExecutionPort {
    return this.#resolveWorkflow("direct", selection, workflowId);
  }

  #resolveWorkflow(
    scope: ProviderInvocationScope,
    selection: CapabilitySelection,
    workflowId: string,
  ): WorkflowExecutionPort {
    this.#assertUsable();
    const resolved = this.#resolve(scope, selection);
    const workflow = selection.workflow_id === workflowId && selection.workflow_id !== undefined
      ? this.#workflows[workflowKey(selection.profile_id, selection.model_id, workflowId)]
      : undefined;
    if (
      !canResolveWorkflow(workflow) ||
      !this.#allows(scope, workflow.profile.profile_id)
    ) throw unavailable(selection, resolved);
    return workflow.registration.createWorkflow(workflow.model, workflow.workflow, Object.freeze({
      ...this.#context,
      profile: workflow.profile,
    }));
  }

  retain(): ProviderRegistryLease {
    return this.retainForScope("direct");
  }

  retainForScope(scopeValue: ProviderInvocationScope): ProviderRegistryLease {
    this.#assertUsable();
    const scope = providerInvocationScopeSchema.parse(scopeValue);
    this.#retained += 1;
    let released = false;
    const assertLeaseUsable = () => {
      if (released) throw unavailableState();
    };
    return Object.freeze({
      catalog: this.#catalogs[scope],
      defaults: this.#defaultsByScope[scope],
      snapshot: this.snapshot,
      snapshot_id: this.snapshot_id,
      workflow_catalog: this.#workflowCatalogs[scope],
      resolveEmbedding: (selection: CapabilitySelection) => {
        assertLeaseUsable();
        return this.#resolveEmbedding(scope, selection);
      },
      resolveText: (selection: CapabilitySelection) => {
        assertLeaseUsable();
        return this.#resolveText(scope, selection);
      },
      resolveManagedText: (selection: CapabilitySelection) => {
        assertLeaseUsable();
        return this.#resolveManagedText(scope, selection);
      },
      resolveRealtimeSpeech: (selection: CapabilitySelection) => {
        assertLeaseUsable();
        return this.#resolveRealtimeSpeech(scope, selection);
      },
      resolveTranscription: (selection: CapabilitySelection) => {
        assertLeaseUsable();
        return this.#resolveTranscription(scope, selection);
      },
      resolveVision: (selection: CapabilitySelection) => {
        assertLeaseUsable();
        return this.#resolveVision(scope, selection);
      },
      resolveImage: (selection: CapabilitySelection) => {
        assertLeaseUsable();
        return this.#resolveImage(scope, selection);
      },
      resolveVideo: (selection: CapabilitySelection) => {
        assertLeaseUsable();
        return this.#resolveVideo(scope, selection);
      },
      productionCapabilities:(selection:CapabilitySelection,capability:"image"|"video"|"speech")=>{assertLeaseUsable();return this.#productionCapabilities(scope,selection,capability);},
      imageConfiguration:(selection:CapabilitySelection)=>{assertLeaseUsable();return this.#imageConfiguration(scope,selection);},
      imageInputRoles:(selection:CapabilitySelection)=>{assertLeaseUsable();return this.#imageInputRoles(scope,selection);},
      videoInputRoles: (selection: CapabilitySelection) => {
        assertLeaseUsable();
        return this.#videoInputRoles(scope, selection);
      },
      speechConfiguration:(selection:CapabilitySelection)=>{assertLeaseUsable();return this.#speechConfiguration(scope,selection);},
      resolveSpeech: (selection: CapabilitySelection) => {
        assertLeaseUsable();
        return this.#resolveSpeech(scope, selection);
      },
      workflowReferenceInputs:(selection:CapabilitySelection)=>{assertLeaseUsable();return this.#workflowReferenceInputs(scope,selection);},
      resolveWorkflow: (selection: CapabilitySelection, workflowId: string) => {
        assertLeaseUsable();
        return this.#resolveWorkflow(scope, selection, workflowId);
      },
      retain: () => {
        assertLeaseUsable();
        return this.retainForScope(scope);
      },
      release: () => {
        if (released) return;
        released = true;
        this.#release();
      },
    });
  }

  retire(): void {
    this.#retired = true;
    this.#disposeIfUnused();
  }

  restore(): void {
    this.#assertUsable();
    this.#retired = false;
  }

  #resolve(
    scope: ProviderInvocationScope,
    selection: CapabilitySelection,
  ): ResolvedModel | undefined {
    const resolved = this.#models[selectionKey(selection.profile_id, selection.model_id)];
    return resolved?.profile.provider_id === selection.provider_id &&
        this.#allows(scope, resolved.profile.profile_id)
      ? resolved
      : undefined;
  }

  #allows(
    scope: ProviderInvocationScope,
    profileId: ProviderProfileId,
  ): boolean {
    return this.#profileScopes[profileId]?.includes(scope) === true;
  }

  #release(): void {
    this.#retained -= 1;
    this.#disposeIfUnused();
  }

  #disposeIfUnused(): void {
    if (!this.#retired || this.#retained !== 0 || this.#disposed) return;
    this.#disposed = true;

    let failure: unknown;
    for (const ownership of this.#ownerships) {
      try {
        releaseRegistrationOwnership(ownership);
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure !== undefined) throw failure;
  }

  #assertUsable(): void {
    if (this.#disposed) throw unavailableState();
  }
}

export class ProviderRegistryManager {
  #current: ImmutableProviderRegistrySnapshot;

  constructor(initial: ImmutableProviderRegistrySnapshot) {
    initial.restore();
    this.#current = initial;
  }

  activate(candidate: ImmutableProviderRegistrySnapshot): void {
    if (candidate === this.#current) return;
    candidate.restore();
    const previous = this.#current;
    this.#current = candidate;
    try {
      previous.retire();
    } catch {
      // The candidate owns the current slot once swapped; old cleanup cannot roll it back.
    }
  }

  retainCurrent(): ProviderRegistryLease {
    return this.#current.retain();
  }

  retainCurrentForScope(scope: ProviderInvocationScope): ProviderRegistryLease {
    return this.#current.retainForScope(scope);
  }

  restore(
    candidate: ImmutableProviderRegistrySnapshot,
    scope: ProviderInvocationScope = "direct",
  ): ProviderRegistryLease {
    if (candidate === this.#current) return this.retainCurrentForScope(scope);
    const lease = candidate.retainForScope(scope);
    candidate.retire();
    return lease;
  }
}

function createProfileInvocationScopes(
  snapshot: ProviderConfigSnapshot,
  input: Readonly<Record<string, readonly ProviderInvocationScope[]>>,
): Readonly<Record<string, readonly ProviderInvocationScope[]>> {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw invalidConfiguration();
  }
  const profileIds = snapshot.profiles
    .map(({ profile_id }) => profile_id)
    .sort(compareText);
  const suppliedIds = Object.keys(input).sort(compareText);
  if (
    profileIds.length !== suppliedIds.length ||
    profileIds.some((profileId, index) => profileId !== suppliedIds[index])
  ) {
    throw invalidConfiguration();
  }
  const scopesByProfile = Object.create(null) as Record<
    string,
    readonly ProviderInvocationScope[]
  >;
  for (const profileId of profileIds) {
    const parsed = providerInvocationScopeSchema.array().min(1).safeParse(
      input[profileId],
    );
    if (!parsed.success) throw invalidConfiguration();
    const canonical = [...new Set(parsed.data)].sort(compareText);
    if (
      canonical.length !== parsed.data.length ||
      canonical.some((scope, index) => scope !== parsed.data[index])
    ) {
      throw invalidConfiguration();
    }
    scopesByProfile[profileId] = Object.freeze(canonical);
  }
  return Object.freeze(scopesByProfile);
}

function createScopedCatalog(
  models: Readonly<Record<string, ResolvedModel>>,
  scopesByProfile: Readonly<Record<string, readonly ProviderInvocationScope[]>>,
  scope: ProviderInvocationScope,
): readonly ConfiguredModelCatalogEntry[] {
  return Object.freeze(Object.values(models)
    .filter(({ profile }) => scopesByProfile[profile.profile_id]?.includes(scope))
    .map(({ model, profile }) => Object.freeze({
      alias: profile.alias,
      model,
      profile_id: profile.profile_id,
    }))
    .sort(compareConfiguredModels));
}

function createScopedWorkflowCatalog(
  workflows: Readonly<Record<string, ResolvedWorkflow>>,
  scopesByProfile: Readonly<Record<string, readonly ProviderInvocationScope[]>>,
  scope: ProviderInvocationScope,
): readonly ConfiguredWorkflowCatalogEntry[] {
  return Object.freeze(Object.values(workflows)
    .filter(({ profile }) => scopesByProfile[profile.profile_id]?.includes(scope))
    .map(({ profile, workflow }) => Object.freeze({
      alias: profile.alias,
      profile_id: profile.profile_id,
      workflow,
    }))
    .sort(compareConfiguredWorkflows));
}

function createScopedDefaults(
  defaults: ExactProviderCapabilityDefaults,
  scopesByProfile: Readonly<Record<string, readonly ProviderInvocationScope[]>>,
  scope: ProviderInvocationScope,
): ExactProviderCapabilityDefaults {
  const scoped: Partial<Record<ProviderCapability, CapabilitySelection>> = {};
  for (const capability of CAPABILITIES) {
    const selection = defaults[capability];
    if (
      selection !== undefined &&
      scopesByProfile[selection.profile_id]?.includes(scope) === true
    ) {
      scoped[capability] = selection;
    }
  }
  return Object.freeze(scoped) as ExactProviderCapabilityDefaults;
}

function validateAgentDefaultScope(
  snapshot: ProviderConfigSnapshot,
  scopesByProfile: Readonly<Record<string, readonly ProviderInvocationScope[]>>,
): void {
  const planning = snapshot.agent_defaults.planning;
  if (
    planning !== undefined &&
    scopesByProfile[planning.profile_id]?.includes("agent-interactive") !== true
  ) {
    throw invalidConfiguration();
  }
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function createRegistrations(
  input: readonly ProviderAdapterRegistration[],
): Readonly<Record<string, FrozenRegistration>> {
  const registrations = Object.create(null) as Record<string, FrozenRegistration>;
  for (const registration of input) {
    if (
      typeof registration.dispose !== "function" ||
      (registration.createEmbedding !== undefined && typeof registration.createEmbedding !== "function") ||
      (registration.createImage !== undefined && typeof registration.createImage !== "function") ||
      (registration.createRealtimeSpeech !== undefined &&
        typeof registration.createRealtimeSpeech !== "function") ||
      (registration.createSpeech !== undefined && typeof registration.createSpeech !== "function") ||
      (registration.createText !== undefined && typeof registration.createText !== "function") ||
      (registration.createTranscription !== undefined &&
        typeof registration.createTranscription !== "function") ||
      (registration.createVideo !== undefined && typeof registration.createVideo !== "function") ||
      (registration.createVision !== undefined && typeof registration.createVision !== "function") ||
      (registration.createWorkflow !== undefined && typeof registration.createWorkflow !== "function")
    ) {
      throw invalidConfiguration();
    }
    const connection = freezeConnectionCapability(registration.connection);
    const descriptor = freezeValue(providerDescriptorSchema.parse(registration.descriptor)) as ProviderDescriptor;
    const profileId = providerProfileIdSchema.parse(registration.profile_id);
    if (registrations[profileId] !== undefined) throw invalidConfiguration();
    if ((registration.workflows?.length ?? 0) !== 0 && registration.createWorkflow === undefined) {
      throw invalidConfiguration();
    }

    const models = Object.create(null) as Record<string, ModelDescriptor>;
    for (const rawModel of registration.models) {
      const model = freezeValue(modelDescriptorSchema.parse(rawModel)) as ModelDescriptor;
      if (
        model.provider_id !== descriptor.provider_id ||
        !sameAdapter(model.adapter, descriptor.adapter) ||
        models[model.model_id] !== undefined ||
        !model.capabilities.every((capability) => descriptor.capabilities.includes(capability))
      ) {
        throw invalidConfiguration();
      }
      models[model.model_id] = model;
    }

    const production_capabilities=Object.create(null) as Record<string,ProductionCapabilityV1>;
    for(const [modelId,raw]of Object.entries(registration.production_capabilities??{})){
      const value=productionCapabilitySchema.parse(raw),model=models[modelId];if(!model||model.model_id!==value.model_id||model.version!==value.model_version||model.adapter.id!==value.adapter.id||model.adapter.version!==value.adapter.version||!model.capabilities.includes(value.capability)||!registration[value.capability==="image"?"createImage":value.capability==="video"?"createVideo":"createSpeech"])throw invalidConfiguration();
      production_capabilities[modelId]=freezeValue(value) as ProductionCapabilityV1;
    }Object.freeze(production_capabilities);
    const image_configurations=Object.create(null) as Record<string,ImageGenerationConstraints>;
    for(const [modelId,raw] of Object.entries(registration.image_configurations??{})){
      if(!models[modelId]?.capabilities.includes("image")||!registration.createImage)throw invalidConfiguration();
      image_configurations[modelId]=freezeValue(imageGenerationConstraintsSchema.parse(raw)) as ImageGenerationConstraints;
    }
    Object.freeze(image_configurations);
    const speech_configurations=Object.create(null) as Record<string,SpeechConfiguration>;
    for(const [modelId,raw] of Object.entries(registration.speech_configurations??{})){
      if(!models[modelId]?.capabilities.includes("speech")||!registration.createSpeech)throw invalidConfiguration();
      speech_configurations[modelId]=freezeValue(speechConfigurationSchema.parse(raw)) as SpeechConfiguration;
    }
    Object.freeze(speech_configurations);
    const workflows = Object.create(null) as Record<string, WorkflowDescriptor>;
    for (const rawWorkflow of registration.workflows ?? []) {
      const workflow = freezeValue(workflowDescriptorSchema.parse(rawWorkflow)) as WorkflowDescriptor;
      const registeredModel = models[workflow.model_id];
      if (
        workflow.provider_id !== descriptor.provider_id ||
        !sameAdapter(workflow.adapter, descriptor.adapter) ||
        registeredModel === undefined ||
        !sameAdapter(workflow.adapter, registeredModel.adapter) ||
        !registeredModel.capabilities.includes("workflow") ||
        !descriptor.capabilities.includes("workflow") ||
        workflows[workflowKey(workflow.provider_id, workflow.model_id, workflow.workflow_id)] !== undefined
      ) {
        throw invalidConfiguration();
      }
      workflows[workflowKey(workflow.provider_id, workflow.model_id, workflow.workflow_id)] = workflow;
    }

    const workflow_reference_inputs=Object.create(null) as Record<string,WorkflowReferenceInputs>;
    for(const [workflowId,raw] of Object.entries(registration.workflow_reference_inputs??{})){
      const matches=Object.values(workflows).filter(workflow=>workflow.workflow_id===workflowId),proof=workflowReferenceInputsSchema.parse(raw);
      if(matches.length!==1||matches[0]!.digest!==proof.workflow_digest)throw invalidConfiguration();
      workflow_reference_inputs[workflowId]=freezeValue(proof) as WorkflowReferenceInputs;
    }
    Object.freeze(workflow_reference_inputs);
    const production_workflow_capabilities=Object.create(null) as Record<string,ProductionCapabilityV1>;
    for(const [workflowId,raw]of Object.entries(registration.production_workflow_capabilities??{})){
      const value=productionCapabilitySchema.parse(raw),matches=Object.values(workflows).filter(workflow=>workflow.workflow_id===workflowId),workflow=matches[0],references=workflow_reference_inputs[workflowId],binding=value.workflow_binding,model=models[value.model_id];
      if(matches.length!==1||!workflow||!model||value.capability!=="video"||!workflow.capabilities.includes("video")||!sameAdapter(value.adapter,workflow.adapter)||value.model_id!==workflow.model_id||value.model_version!==model.version||!binding||binding.workflow_id!==workflowId||binding.workflow_digest!==workflow.digest||references?.workflow_digest!==workflow.digest||references.inputs.length!==2||binding.inputs.length!==2||new Set(binding.inputs.map(slot=>slot.role)).size!==2||new Set(binding.inputs.map(slot=>slot.parameter)).size!==2)throw invalidConfiguration();
      if(binding.inputs.some((slot,index)=>{const original=references.inputs[index];return !original||slot.parameter!==original.parameter||slot.source!==original.source||!original.required||original.media_kind!==(slot.role==="source_video"?"video":"audio");})||value.routes.some(route=>route.lip_sync!=="video-driving-audio"||route.inputs.length!==2||route.inputs.some(port=>!["source_video","driving_audio"].includes(port.role)||port.min!==1||port.max!==1)))throw invalidConfiguration();
      production_workflow_capabilities[workflowId]=freezeValue(value) as ProductionCapabilityV1;
    }Object.freeze(production_workflow_capabilities);

    const directMediaBindings = Object.create(null) as Record<string, DirectMediaModelBinding>;
    for (const rawBinding of registration.directMediaBindings ?? []) {
      const binding = verifyDirectMediaModelBinding(rawBinding);
      const registeredModel = models[binding.protocol.model_id];
      const key = directMediaModelBindingKey(binding);
      if (
        registeredModel === undefined ||
        directMediaBindings[key] !== undefined ||
        binding.protocol.provider_id !== descriptor.provider_id ||
        !sameAdapter(binding.protocol.adapter, descriptor.adapter) ||
        !descriptor.capabilities.includes(binding.protocol.capability) ||
        binding.profile_id !== profileId ||
        !directMediaModelBindingMatchesModel(binding, profileId, registeredModel)
      ) {
        throw invalidConfiguration();
      }
      directMediaBindings[key] = binding;
    }
    validateDirectMediaReadiness(
      descriptor,
      models,
      directMediaBindings,
      registration,
    );

    registrations[profileId] = Object.freeze({
      workflow_reference_inputs,
      production_capabilities,
      production_workflow_capabilities,
      image_configurations,
      speech_configurations,
      connection,
      createEmbedding: registration.createEmbedding,
      createImage: registration.createImage,
      createManagedText: registration.createManagedText,
      createRealtimeSpeech: registration.createRealtimeSpeech,
      createSpeech: registration.createSpeech,
      createText: registration.createText,
      createTranscription: registration.createTranscription,
      createVideo: registration.createVideo,
      createVision: registration.createVision,
      createWorkflow: registration.createWorkflow,
      descriptor,
      directMediaBindings: Object.freeze(directMediaBindings),
      dispose: registration.dispose,
      models: Object.freeze(models),
      profile_id: profileId,
      source: registration,
      workflows: Object.freeze(workflows),
    });
  }
  return Object.freeze(registrations);
}

function createModels(
  snapshot: ProviderConfigSnapshot,
  registrations: Readonly<Record<string, FrozenRegistration>>,
): Readonly<Record<string, ResolvedModel>> {
  const models = Object.create(null) as Record<string, ResolvedModel>;
  for (const profile of snapshot.profiles) {
    const registration = registrations[profile.profile_id];
    if (
      registration === undefined ||
      !registrationMatchesProfile(registration, profile)
    ) {
      throw invalidConfiguration();
    }
    for (const model of profile.models) {
      const registeredModel = registration.models[model.model_id];
      const key = selectionKey(profile.profile_id, model.model_id);
      if (
        models[key] !== undefined ||
        registeredModel === undefined ||
        !sameModelAuthority(model, registeredModel)
      ) {
        throw invalidConfiguration();
      }
      models[key] = Object.freeze({ model, profile, registration, registeredModel });
    }
  }
  if (Object.keys(registrations).length !== snapshot.profiles.length) {
    throw invalidConfiguration();
  }
  return Object.freeze(models);
}

function createWorkflows(
  models: Readonly<Record<string, ResolvedModel>>,
): Readonly<Record<string, ResolvedWorkflow>> {
  const workflows = Object.create(null) as Record<string, ResolvedWorkflow>;
  for (const model of Object.values(models)) {
    for (const workflow of Object.values(model.registration.workflows)) {
      if (workflow.model_id !== model.model.model_id) continue;
      const key = workflowKey(
        model.profile.profile_id,
        workflow.model_id,
        workflow.workflow_id,
      );
      if (workflows[key] !== undefined) throw invalidConfiguration();
      const resolved = Object.freeze({ ...model, workflow });
      if (canResolveWorkflow(resolved)) workflows[key] = resolved;
    }
  }
  return Object.freeze(workflows);
}

function validateWorkflowReadiness(
  models: Readonly<Record<string, ResolvedModel>>,
  workflows: Readonly<Record<string, ResolvedWorkflow>>,
): void {
  for (const model of Object.values(models)) {
    if (
      !model.profile.enabled ||
      !model.model.verified ||
      !model.model.capabilities.includes("workflow")
    ) continue;
    const hasReadyWorkflow = Object.values(workflows).some((workflow) =>
      workflow.profile.profile_id === model.profile.profile_id &&
      workflow.model.model_id === model.model.model_id
    );
    if (!hasReadyWorkflow) throw invalidConfiguration();
  }
}

function validateDefaults(
  defaults: ExactProviderCapabilityDefaults,
  models: Readonly<Record<string, ResolvedModel>>,
  workflows: Readonly<Record<string, ResolvedWorkflow>>,
): void {
  for (const capability of CAPABILITIES) {
    const selection = defaults[capability];
    if (selection === undefined) continue;
    const resolved = models[selectionKey(selection.profile_id, selection.model_id)];
    if (resolved?.profile.provider_id !== selection.provider_id) {
      throw invalidConfiguration();
    }
    if (capability === "workflow") {
      const workflow = selection.workflow_id === undefined
        ? undefined
        : workflows[workflowKey(selection.profile_id, selection.model_id, selection.workflow_id)];
      if (!canResolveWorkflow(workflow)) throw invalidConfiguration();
      continue;
    }
    if (
      !canResolveCapability(
        resolved,
        capability,
        capabilityFactory(resolved?.registration, capability),
      )
    ) {
      throw invalidConfiguration();
    }
  }
}

function canResolveWorkflow(workflow: ResolvedWorkflow | undefined): workflow is ResolvedWorkflow & {
  readonly registration: FrozenRegistration & { readonly createWorkflow: NonNullable<ProviderAdapterRegistration["createWorkflow"]> };
} {
  return (
    workflow !== undefined &&
    workflow.profile.enabled &&
    workflow.model.verified &&
    workflow.model.capabilities.includes("workflow") &&
    workflow.registeredModel.capabilities.includes("workflow") &&
    workflow.registration.descriptor.capabilities.includes("workflow") &&
    sameAdapter(workflow.profile.adapter, workflow.registration.descriptor.adapter) &&
    workflow.workflow.provider_id === workflow.model.provider_id &&
    workflow.workflow.model_id === workflow.model.model_id &&
    sameAdapter(workflow.workflow.adapter, workflow.registration.descriptor.adapter) &&
    sameAdapter(workflow.workflow.adapter, workflow.model.adapter) &&
    workflow.registration.createWorkflow !== undefined
  );
}

type CapabilityFactory =
  | ProviderAdapterRegistration["createEmbedding"]
  | ProviderAdapterRegistration["createImage"]
  | ProviderAdapterRegistration["createRealtimeSpeech"]
  | ProviderAdapterRegistration["createSpeech"]
  | ProviderAdapterRegistration["createText"]
  | ProviderAdapterRegistration["createTranscription"]
  | ProviderAdapterRegistration["createVideo"]
  | ProviderAdapterRegistration["createVision"];

function canResolveCapability(
  resolved: ResolvedModel | undefined,
  capability: Exclude<ProviderCapability, "workflow">,
  factory: CapabilityFactory,
): resolved is ResolvedModel {
  return (
    resolved !== undefined &&
    resolved.profile.enabled &&
    isModelCapabilityCandidate(resolved.model, capability) &&
    resolved.registeredModel.capabilities.includes(capability) &&
    resolved.registration.descriptor.capabilities.includes(capability) &&
    sameAdapter(resolved.profile.adapter, resolved.registration.descriptor.adapter) &&
    factory !== undefined &&
    (!isDirectMediaCapability(capability) || hasExactDirectMediaBinding(resolved, capability))
  );
}

function capabilityFactory(
  registration: FrozenRegistration | undefined,
  capability: Exclude<ProviderCapability, "workflow">,
): CapabilityFactory {
  if (registration === undefined) return undefined;
  switch (capability) {
    case "embedding": return registration.createEmbedding;
    case "image": return registration.createImage;
    case "realtime-speech": return registration.createRealtimeSpeech;
    case "speech": return registration.createSpeech;
    case "text": return registration.createText;
    case "transcription": return registration.createTranscription;
    case "video": return registration.createVideo;
    case "vision": return registration.createVision;
  }
}

function hasExactDirectMediaBinding(
  resolved: ResolvedModel,
  capability: DirectMediaCapability,
): boolean {
  const binding = resolved.registration.directMediaBindings[
    directMediaModelBindingKeyForModel(
      resolved.profile.profile_id,
      resolved.model,
      capability,
    )
  ];
  return binding !== undefined &&
    directMediaModelBindingMatchesModel(
      binding,
      resolved.profile.profile_id,
      resolved.model,
    ) &&
    directMediaModelBindingMatchesModel(
      binding,
      resolved.profile.profile_id,
      resolved.registeredModel,
    );
}

function validateDirectMediaReadiness(
  descriptor: ProviderDescriptor,
  models: Readonly<Record<string, ModelDescriptor>>,
  bindings: Readonly<Record<string, DirectMediaModelBinding>>,
  registration: ProviderAdapterRegistration,
): void {
  for (const capability of ["vision", "image", "video"] as const) {
    const factory = capabilityFactoryFromRegistration(registration, capability);
    const declared = descriptor.capabilities.includes(capability);
    const capableModels = Object.values(models).filter((model) =>
      model.capabilities.includes(capability)
    );
    if ((factory !== undefined) !== declared || (capableModels.length > 0) !== declared) {
      throw invalidConfiguration();
    }
    for (const model of capableModels) {
      const binding = bindings[directMediaModelBindingKeyForModel(
        registration.profile_id,
        model,
        capability,
      )];
      if (
        binding === undefined ||
        !directMediaModelBindingMatchesModel(
          binding,
          registration.profile_id,
          model,
        )
      ) {
        throw invalidConfiguration();
      }
    }
  }
  for (const capability of [
    "embedding",
    "text",
    "speech",
    "transcription",
    "realtime-speech",
  ] as const) {
    const declared = descriptor.capabilities.includes(capability);
    const capableModels = Object.values(models).some((model) =>
      model.capabilities.includes(capability)
    );
    const factory = capability === "embedding"
      ? registration.createEmbedding
      : capability === "text"
      ? registration.createText
      : capability === "speech"
        ? registration.createSpeech
        : capability === "transcription"
          ? registration.createTranscription
          : registration.createRealtimeSpeech;
    if ((factory !== undefined) !== declared || capableModels !== declared) {
      throw invalidConfiguration();
    }
  }
}

function capabilityFactoryFromRegistration(
  registration: ProviderAdapterRegistration,
  capability: DirectMediaCapability,
): ProviderAdapterRegistration["createImage"] |
  ProviderAdapterRegistration["createVideo"] |
  ProviderAdapterRegistration["createVision"] {
  switch (capability) {
    case "image": return registration.createImage;
    case "video": return registration.createVideo;
    case "vision": return registration.createVision;
  }
}

function isDirectMediaCapability(
  capability: ProviderCapability,
): capability is DirectMediaCapability {
  return capability === "vision" || capability === "image" || capability === "video";
}

function freezeConnectionCapability(value: unknown): ProviderConnectionCapability {
  if (value === null || typeof value !== "object") throw invalidConfiguration();
  const mode = (value as { readonly mode?: unknown }).mode;
  if (mode === "local-validation" && hasExactOwnKeys(value, ["mode"])) {
    return Object.freeze({ mode });
  }
  const probe = (value as { readonly probe?: unknown }).probe;
  if (
    mode === "remote-safe" &&
    typeof probe === "function" &&
    hasExactOwnKeys(value, ["mode", "probe"])
  ) {
    return Object.freeze({
      mode,
      probe: probe as (signal: AbortSignal) => Promise<void>,
    });
  }
  throw invalidConfiguration();
}

function hasExactOwnKeys(value: object, expected: readonly string[]): boolean {
  const keys = Reflect.ownKeys(value);
  return keys.length === expected.length && expected.every((key) => keys.includes(key));
}

function acquireRegistrationOwnerships(
  registrations: Readonly<Record<string, FrozenRegistration>>,
): readonly RegistrationOwnership[] {
  const acquired: RegistrationOwnership[] = [];
  try {
    for (const registration of Object.values(registrations)) {
      let ownership = registrationOwnerships.get(registration.source);
      if (ownership === undefined) {
        ownership = { dispose: registration.dispose, disposed: false, owners: 0 };
        registrationOwnerships.set(registration.source, ownership);
      }
      if (ownership.disposed) throw invalidConfiguration();
      ownership.owners += 1;
      acquired.push(ownership);
    }
    return Object.freeze(acquired);
  } catch (error) {
    for (const ownership of acquired) ownership.owners -= 1;
    throw error;
  }
}

function releaseRegistrationOwnership(ownership: RegistrationOwnership): void {
  ownership.owners -= 1;
  if (ownership.owners !== 0 || ownership.disposed) return;
  ownership.disposed = true;
  ownership.dispose();
}

function unavailable(
  selection: CapabilitySelection,
  resolved: ResolvedModel | undefined,
): ProviderOperationError {
  return new ProviderOperationError(createProviderFailure({
    adapter: resolved?.model.adapter ?? CORE_ADAPTER,
    code: "CAPABILITY_UNAVAILABLE",
    correlation_id: CORE_CORRELATION_ID,
    detail: "Provider capability is unavailable",
    model_id: selection.model_id,
    phase: "configure",
    provider_id: selection.provider_id,
    retryable: false,
  }));
}

function invalidConfiguration(): TypeError {
  return new TypeError("Provider registry configuration is invalid");
}

function unavailableState(): TypeError {
  return new TypeError("Provider registry is unavailable");
}

function selectionKey(profileId: string, modelId: string): string {
  return JSON.stringify([profileId, modelId]);
}

function workflowKey(profileId: string, modelId: string, workflowId: string): string {
  return JSON.stringify([profileId, modelId, workflowId]);
}

function sameAdapter(
  left: { readonly id: string; readonly version: string },
  right: { readonly id: string; readonly version: string },
): boolean {
  return left.id === right.id && left.version === right.version;
}

function sameModelAuthority(left: ModelDescriptor, right: ModelDescriptor): boolean {
  return canonicalProviderJson(left) === canonicalProviderJson(right);
}

function compareConfiguredModels(
  left: ConfiguredModelCatalogEntry,
  right: ConfiguredModelCatalogEntry,
): number {
  return (
    left.profile_id.localeCompare(right.profile_id) ||
    left.model.provider_id.localeCompare(right.model.provider_id) ||
    left.model.model_id.localeCompare(right.model.model_id) ||
    left.model.version.localeCompare(right.model.version)
  );
}

function compareConfiguredWorkflows(
  left: ConfiguredWorkflowCatalogEntry,
  right: ConfiguredWorkflowCatalogEntry,
): number {
  return (
    left.profile_id.localeCompare(right.profile_id) ||
    left.workflow.provider_id.localeCompare(right.workflow.provider_id) ||
    left.workflow.model_id.localeCompare(right.workflow.model_id) ||
    left.workflow.workflow_id.localeCompare(right.workflow.workflow_id)
  );
}

function registrationMatchesProfile(
  registration: FrozenRegistration,
  profile: SafeProviderProfileV4,
): boolean {
  const capabilities = [...new Set(profile.models.flatMap(({ capabilities: values }) => values))]
    .sort();
  return registration.profile_id === profile.profile_id &&
    registration.descriptor.provider_id === profile.provider_id &&
    registration.descriptor.display_name === profile.display_name &&
    sameAdapter(registration.descriptor.adapter, profile.adapter) &&
    canonicalProviderJson([...registration.descriptor.capabilities].sort()) ===
      canonicalProviderJson(capabilities) &&
    Object.keys(registration.models).length === profile.models.length;
}

function freezeValue(value: unknown): unknown {
  if (Array.isArray(value)) return Object.freeze(value.map(freezeValue));
  if (value !== null && typeof value === "object") {
    return Object.freeze(Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, freezeValue(entry)]),
    ));
  }
  return value;
}
