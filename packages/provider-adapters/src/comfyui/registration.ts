import {
  safeProviderProfileV4Schema,
  type ModelDescriptor,
  type SafeProviderProfileV4,
  type WorkflowDescriptor,
} from "@onepix/model-ports";

import { canonicalProviderJson } from "../core/canonical-json.js";
import type {
  ProviderAdapterContext,
  ProviderAdapterRegistration,
} from "../core/registry.js";
import {
  comfyUiWorkflowBundleSchema,
  type ComfyUiWorkflowBundle,
} from "../workflow/contracts.js";
import {
  ComfyUiWorkflowAdapter,
  type ComfyUiAdapterDependencies,
} from "./adapter.js";
import {
  WorkflowSpeechAdapter,
  type WorkflowSpeechArtifactFinalizerPort,
} from "../speech/index.js";

const ADAPTER = { id: "comfyui", version: "1.0.0" } as const;
const TTS_EDGE_WORKFLOW_ID = "tts-edge";

export interface ComfyUiRegistration extends ProviderAdapterRegistration {
  readonly workflows: readonly WorkflowDescriptor[];
}

export interface ComfyUiRegistrationDependencies extends ComfyUiAdapterDependencies {
  readonly speechFinalizer?: WorkflowSpeechArtifactFinalizerPort;
}

export function createComfyUiRegistration(
  profile: SafeProviderProfileV4,
  bundles: readonly ComfyUiWorkflowBundle[],
  dependencies: ComfyUiRegistrationDependencies,
): ComfyUiRegistration {
  const pinnedProfile = pinProfile(profile);
  const pinnedBundles = pinBundles(bundles, pinnedProfile);
  const pinnedSpeech = pinSpeech(pinnedProfile, pinnedBundles, dependencies.speechFinalizer);
  const profileJson = canonicalProviderJson(pinnedProfile);
  const models = pinnedProfile.models;
  const capabilities = pinnedSpeech === undefined
    ? Object.freeze(["workflow"] as const)
    : Object.freeze(["speech", "workflow"] as const);

  const createWorkflowPort = (
    model: ModelDescriptor,
    bundle: ComfyUiWorkflowBundle,
    context: ProviderAdapterContext,
  ): ComfyUiWorkflowAdapter => new ComfyUiWorkflowAdapter(context.profile, model, bundle, {
    ...dependencies,
    concurrency: context.concurrency,
    snapshot_id: context.snapshot_id,
  });

  return Object.freeze({
    connection: Object.freeze({
      mode: "remote-safe" as const,
      async probe(signal: AbortSignal): Promise<void> {
        await dependencies.transport.queue(signal);
      },
    }),
    createWorkflow(model: ModelDescriptor, workflow: WorkflowDescriptor, context: ProviderAdapterContext) {
      assertOperationalContext(context.profile, model, workflow, pinnedProfile, pinnedBundles, profileJson);
      const bundle = pinnedBundles.find(({ descriptor }) => descriptor.workflow_id === workflow.workflow_id);
      if (bundle === undefined) throw invalidRegistration();
      return createWorkflowPort(model, bundle, context);
    },
    ...(pinnedSpeech === undefined ? {} : {
      createSpeech(model: ModelDescriptor, context: ProviderAdapterContext) {
        assertOperationalModelContext(
          context.profile,
          model,
          pinnedProfile,
          profileJson,
        );
        if (canonicalProviderJson(model) !== canonicalProviderJson(pinnedSpeech.model)) {
          throw invalidRegistration();
        }
        return new WorkflowSpeechAdapter({
          adapter: ADAPTER,
          finalizer: pinnedSpeech.finalizer,
          port: createWorkflowPort(model, pinnedSpeech.bundle, context),
          selection: {
            model_id: model.model_id,
            profile_id: pinnedProfile.profile_id,
            provider_id: model.provider_id,
            workflow_id: pinnedSpeech.bundle.descriptor.workflow_id,
          },
        });
      },
    }),
    descriptor: Object.freeze({
      adapter: ADAPTER,
      capabilities,
      config_schema_version: 1 as const,
      display_name: pinnedProfile.display_name,
      provider_id: pinnedProfile.provider_id,
      transport_kinds: Object.freeze(["local-http", "websocket"] as const),
    }),
    dispose() {},
    models,
    profile_id: pinnedProfile.profile_id,
    workflow_reference_inputs:Object.fromEntries(pinnedBundles.map(bundle=>[bundle.descriptor.workflow_id,{workflow_digest:bundle.descriptor.digest,inputs:bundle.inputs.filter(binding=>binding.source!=="parameter").map(binding=>({parameter:binding.parameter,source:binding.source as "resource"|"artifact",required:binding.required}))}])),
    workflows: Object.freeze(pinnedBundles.map(({ descriptor }) => descriptor)),
  });
}

function pinSpeech(
  profile: SafeProviderProfileV4,
  bundles: readonly ComfyUiWorkflowBundle[],
  finalizer: WorkflowSpeechArtifactFinalizerPort | undefined,
): {
  readonly bundle: ComfyUiWorkflowBundle;
  readonly finalizer: WorkflowSpeechArtifactFinalizerPort;
  readonly model: ModelDescriptor;
} | undefined {
  const speechModels = profile.models.filter(({ capabilities }) =>
    capabilities.includes("speech")
  );
  if (speechModels.length === 0) return undefined;
  const model = speechModels[0];
  const candidates = bundles.filter(({ descriptor }) =>
    descriptor.workflow_id === TTS_EDGE_WORKFLOW_ID
  );
  const bundle = candidates[0];
  if (
    speechModels.length !== 1 ||
    model === undefined ||
    finalizer === undefined ||
    finalizer === null ||
    typeof finalizer !== "object" ||
    typeof finalizer.finalize !== "function" ||
    candidates.length !== 1 ||
    bundle === undefined ||
    bundle.descriptor.provider_id !== profile.provider_id ||
    bundle.descriptor.model_id !== model.model_id ||
    bundle.descriptor.adapter.id !== ADAPTER.id ||
    bundle.descriptor.adapter.version !== ADAPTER.version ||
    bundle.descriptor.capabilities.length !== 1 ||
    bundle.descriptor.capabilities[0] !== "speech" ||
    bundle.outputs.length !== 1 ||
    bundle.outputs[0]?.media_kind !== "audio"
  ) {
    throw invalidRegistration();
  }
  return Object.freeze({ bundle, finalizer, model });
}

function pinProfile(profile: SafeProviderProfileV4): SafeProviderProfileV4 {
  try {
    const parsed = safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
    if (
      parsed.adapter.id !== ADAPTER.id ||
      parsed.adapter.version !== ADAPTER.version ||
      parsed.provider_id !== "comfyui.local" ||
      parsed.endpoint.kind !== "comfyui-local" ||
      parsed.limits.concurrency !== 1 ||
      parsed.credential_ref !== undefined ||
      parsed.models.length === 0 ||
      parsed.models.some((model) =>
        model.adapter.id !== ADAPTER.id ||
        model.adapter.version !== ADAPTER.version ||
        model.provider_id !== parsed.provider_id ||
        !model.capabilities.includes("workflow")
      )
    ) throw invalidRegistration();
    return freezeValue(parsed) as SafeProviderProfileV4;
  } catch {
    throw invalidRegistration();
  }
}

function pinBundles(
  bundles: readonly ComfyUiWorkflowBundle[],
  profile: SafeProviderProfileV4,
): readonly ComfyUiWorkflowBundle[] {
  try {
    const pinned = bundles.map((bundle) => {
      const parsed = comfyUiWorkflowBundleSchema.parse(bundle) as ComfyUiWorkflowBundle;
      if (
        parsed.descriptor.adapter.id !== ADAPTER.id ||
        parsed.descriptor.adapter.version !== ADAPTER.version ||
        parsed.descriptor.provider_id !== profile.provider_id ||
        !parsed.descriptor.supports_cancel ||
        !profile.models.some(({ model_id }) => model_id === parsed.descriptor.model_id)
      ) throw invalidRegistration();
      return freezeValue(parsed) as ComfyUiWorkflowBundle;
    });
    const keys = new Set(pinned.map(({ descriptor }) => descriptor.workflow_id));
    if (pinned.length === 0 || keys.size !== pinned.length) throw invalidRegistration();
    return Object.freeze(pinned);
  } catch {
    throw invalidRegistration();
  }
}

function assertOperationalContext(
  profile: SafeProviderProfileV4,
  model: ModelDescriptor,
  workflow: WorkflowDescriptor,
  pinnedProfile: SafeProviderProfileV4,
  bundles: readonly ComfyUiWorkflowBundle[],
  profileJson: string,
): void {
  try {
    assertOperationalModelContext(profile, model, pinnedProfile, profileJson);
    const bundle = bundles.find(({ descriptor }) => descriptor.workflow_id === workflow.workflow_id);
    if (
      bundle === undefined ||
      canonicalProviderJson(bundle.descriptor) !== canonicalProviderJson(workflow)
    ) throw invalidRegistration();
  } catch {
    throw invalidRegistration();
  }
}

function assertOperationalModelContext(
  profile: SafeProviderProfileV4,
  model: ModelDescriptor,
  pinnedProfile: SafeProviderProfileV4,
  profileJson: string,
): void {
  try {
    const parsed = safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
    const pinnedModel = pinnedProfile.models.find(({ model_id }) => model.model_id === model_id);
    if (
      canonicalProviderJson(parsed) !== profileJson ||
      pinnedModel === undefined ||
      canonicalProviderJson(pinnedModel) !== canonicalProviderJson(model)
    ) {
      throw invalidRegistration();
    }
  } catch {
    throw invalidRegistration();
  }
}

function invalidRegistration(): TypeError {
  return new TypeError("ComfyUI registration configuration is invalid");
}

function freezeValue(value: unknown): unknown {
  if (Array.isArray(value)) return Object.freeze(value.map(freezeValue));
  if (value !== null && typeof value === "object") {
    return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, nested]) => [key, freezeValue(nested)])));
  }
  return value;
}
