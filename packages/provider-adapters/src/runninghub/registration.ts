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
  compiledRunningHubWorkflowSourceSchema,
  type CompiledRunningHubWorkflowSource,
} from "../workflow/contracts.js";
import {
  RunningHubWorkflowAdapter,
  type RunningHubAdapterDependencies,
} from "./adapter.js";
import {
  runningHubMappingDigest,
  runningHubProviderDigest,
  runningHubSourceWorkflowDigest,
} from "./mapping.js";
import {
  runningHubWorkflowBundleSchema,
  type RunningHubWorkflowBundle,
} from "./schemas.js";

const ADAPTER = { id: "runninghub", version: "1.0.0" } as const;

export type RunningHubRegistrationDependencies = Omit<
  RunningHubAdapterDependencies,
  "concurrency" | "http" | "snapshot_id"
> & {
  readonly connectionProbe: (signal: AbortSignal) => Promise<void>;
};

export interface RunningHubRegistration extends ProviderAdapterRegistration {
  readonly workflows: readonly WorkflowDescriptor[];
}

export function createRunningHubRegistration(
  profile: SafeProviderProfileV4,
  bundles: readonly RunningHubWorkflowBundle[],
  sources: readonly CompiledRunningHubWorkflowSource[],
  dependencies: RunningHubRegistrationDependencies,
): RunningHubRegistration {
  if (typeof dependencies.connectionProbe !== "function") throw invalidRegistration();
  const pinnedProfile = pinProfile(profile);
  const pinnedSources = pinSources(sources);
  const pinnedBundles = pinBundles(bundles, pinnedProfile, pinnedSources);
  const profileJson = canonicalProviderJson(pinnedProfile);

  return Object.freeze({
    connection: Object.freeze({
      mode: "remote-safe" as const,
      probe(signal: AbortSignal): Promise<void> {
        return dependencies.connectionProbe(signal);
      },
    }),
    createWorkflow(model: ModelDescriptor, workflow: WorkflowDescriptor, context: ProviderAdapterContext) {
      assertOperationalContext(
        context.profile,
        model,
        workflow,
        pinnedProfile,
        pinnedBundles,
        profileJson,
      );
      const bundle = pinnedBundles.find(
        ({ descriptor }) => descriptor.workflow_id === workflow.workflow_id,
      );
      if (bundle === undefined) throw invalidRegistration();
      return new RunningHubWorkflowAdapter(context.profile, model, bundle, {
        ...dependencies,
        concurrency: context.concurrency,
        http: context.http,
        snapshot_id: context.snapshot_id,
      });
    },
    descriptor: Object.freeze({
      adapter: ADAPTER,
      capabilities: Object.freeze(["workflow"] as const),
      config_schema_version: 1 as const,
      display_name: pinnedProfile.display_name,
      provider_id: pinnedProfile.provider_id,
      transport_kinds: Object.freeze(["https"] as const),
    }),
    dispose() {},
    models: pinnedProfile.models,
    profile_id: pinnedProfile.profile_id,
    workflow_reference_inputs:Object.fromEntries(pinnedBundles.map(bundle=>[bundle.descriptor.workflow_id,{workflow_digest:bundle.descriptor.digest,inputs:bundle.inputs.filter(binding=>binding.source!=="parameter").map(binding=>({parameter:binding.parameter,source:binding.source as "resource"|"artifact",required:binding.required,...("media_kind" in binding&&binding.media_kind?{media_kind:binding.media_kind}:{})}))}])),
    workflows: Object.freeze(pinnedBundles.map(({ descriptor }) => descriptor)),
  });
}

function pinSources(
  sources: readonly CompiledRunningHubWorkflowSource[],
): readonly CompiledRunningHubWorkflowSource[] {
  try {
    const pinned = sources.map((source) => freezeValue(
      compiledRunningHubWorkflowSourceSchema.parse(source),
    ) as CompiledRunningHubWorkflowSource);
    const keys = new Set(pinned.map(({ workflow_id }) => workflow_id));
    if (pinned.length === 0 || keys.size !== pinned.length) throw invalidRegistration();
    return Object.freeze(pinned);
  } catch {
    throw invalidRegistration();
  }
}

function pinProfile(profile: SafeProviderProfileV4): SafeProviderProfileV4 {
  try {
    const parsed = safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
    if (
      parsed.adapter.id !== ADAPTER.id ||
      parsed.adapter.version !== ADAPTER.version ||
      parsed.provider_id !== "runninghub" ||
      parsed.endpoint.kind !== "https" ||
      parsed.credential_ref === undefined ||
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
  bundles: readonly RunningHubWorkflowBundle[],
  profile: SafeProviderProfileV4,
  sources: readonly CompiledRunningHubWorkflowSource[],
): readonly RunningHubWorkflowBundle[] {
  try {
    const providerDigest = runningHubProviderDigest(profile);
    const pinned = bundles.map((bundle) => {
      const parsed = runningHubWorkflowBundleSchema.parse(bundle) as RunningHubWorkflowBundle;
      const source = sources.find(({ workflow_id }) => workflow_id === parsed.descriptor.workflow_id);
      if (
        source === undefined ||
        parsed.descriptor.adapter.id !== ADAPTER.id ||
        parsed.descriptor.adapter.version !== ADAPTER.version ||
        parsed.descriptor.provider_id !== profile.provider_id ||
        parsed.descriptor.supports_cancel ||
        !profile.models.some(({ model_id }) => model_id === parsed.descriptor.model_id) ||
        parsed.provider_digest !== providerDigest ||
        parsed.remote_workflow_ref !== source.source.workflow_id ||
        parsed.source_sha256 !== source.source_sha256 ||
        parsed.source_workflow_digest !== runningHubSourceWorkflowDigest(source) ||
        parsed.descriptor.digest !== runningHubMappingDigest(parsed)
      ) throw invalidRegistration();
      return freezeValue(parsed) as RunningHubWorkflowBundle;
    });
    const keys = new Set(pinned.map(({ descriptor }) => descriptor.workflow_id));
    if (
      pinned.length === 0 ||
      pinned.length !== sources.length ||
      keys.size !== pinned.length
    ) throw invalidRegistration();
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
  bundles: readonly RunningHubWorkflowBundle[],
  profileJson: string,
): void {
  try {
    const parsed = safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
    if (canonicalProviderJson(parsed) !== profileJson) throw invalidRegistration();
    const pinnedModel = pinnedProfile.models.find(({ model_id }) => model_id === model.model_id);
    const bundle = bundles.find(({ descriptor }) => descriptor.workflow_id === workflow.workflow_id);
    if (
      pinnedModel === undefined ||
      bundle === undefined ||
      canonicalProviderJson(pinnedModel) !== canonicalProviderJson(model) ||
      canonicalProviderJson(bundle.descriptor) !== canonicalProviderJson(workflow)
    ) throw invalidRegistration();
  } catch {
    throw invalidRegistration();
  }
}

function invalidRegistration(): TypeError {
  return new TypeError("RunningHub registration configuration is invalid");
}

function freezeValue(value: unknown): unknown {
  if (Array.isArray(value)) return Object.freeze(value.map(freezeValue));
  if (value !== null && typeof value === "object") {
    return Object.freeze(Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [key, freezeValue(nested)]),
    ));
  }
  return value;
}
