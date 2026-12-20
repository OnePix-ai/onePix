import type {
  ProviderConfigSnapshot,
  SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  canonicalProviderJson,
  createArkAgentPlanBindings,
  createArkAgentPlanRegistration,
  createDashScopeBindings,
  createDashScopeRegistration,
  createKlingBindings,
  createKlingRegistration,
  createOpenAiImageBindings,
  createOpenAiImageRegistration,
  createTokenPlanRegistration,
  createTokenPlanImageBindings,
  createTokenPlanVideoBindings,
  createTokenPlanVisionBindings,
  createVolcengineArkBindings,
  createVolcengineArkRegistration,
  createWaveSpeedBindings,
  createWaveSpeedRegistration,
  verifyDirectMediaTaskRecovery,
  verifyProviderConfigSnapshot,
  type AsyncDirectMediaFailureObservation,
  type AsyncDirectMediaFailureObservationInput,
  type AsyncDirectMediaRetry,
  type DirectMediaModelBinding,
  type DirectMediaMaterializationRequest,
  type DirectMediaMaterializedResult,
  type DirectMediaOutputPolicyId,
  type DirectMediaResourceResolver,
  type TemporaryVideoUpload,
  type DirectMediaResultMaterializer,
  type DirectMediaTaskBindingStore,
  type DirectMediaTaskRecovery,
  type ProviderAdapterRegistration,
  type ProviderSemaphoreClock,
  type ArkAgentPlanAsrAdapterDependencies,
} from "@onepix/provider-adapters";
import type {
  ProviderMediaHttpTransport,
} from "@onepix/provider-adapters/node";
import { DirectMediaOutputDownloadPolicy } from "@onepix/resources";

import type {
  UtilityDirectMediaHostDependencies,
  UtilityDirectMediaRegistrationInput,
} from "./host.js";
import type {
  UtilityDirectMediaRecoveryDiscovery,
} from "./direct-media-recovery.js";
import type { WaveSpeedUploadAuthority } from "./direct-media-resources.js";

export interface UtilityDirectMediaCompositionDependencies {
  readonly createTemporaryVideoUpload?: (profile: SafeProviderProfileV4) => TemporaryVideoUpload;
  readonly transcription?: Pick<ArkAgentPlanAsrAdapterDependencies,"audio_source"|"transport">;
  readonly bindings: DirectMediaTaskBindingStore;
  readonly clock: ProviderSemaphoreClock;
  readonly createMaterializer: (
    profile: SafeProviderProfileV4,
    policyId: DirectMediaOutputPolicyId,
  ) => DirectMediaResultMaterializer;
  readonly media: ProviderMediaHttpTransport;
  readonly issueWaveSpeedUploadAuthority?: (profile: SafeProviderProfileV4, snapshot: ProviderConfigSnapshot) => WaveSpeedUploadAuthority;
  readonly observations: {
    observeFailure(
      input: AsyncDirectMediaFailureObservationInput,
    ): Promise<AsyncDirectMediaFailureObservation>;
  };
  readonly poll_interval_ms: number;
  readonly recovery: {
    discoverForTaskSnapshot(
      input: UtilityDirectMediaRecoveryDiscovery,
    ): Promise<DirectMediaTaskRecovery | undefined>;
  };
  readonly resources: DirectMediaResourceResolver;
  readonly sleeper: AsyncDirectMediaRetry["sleeper"];
}

export function createUtilityDirectMediaComposition(
  dependenciesValue: UtilityDirectMediaCompositionDependencies,
): UtilityDirectMediaHostDependencies {
  const dependencies = validateDependencies(dependenciesValue);
  return Object.freeze({
    createRegistration(input: UtilityDirectMediaRegistrationInput) {
      if (!input.download_only) return createRegistration(input, dependencies);
      // Ark and WaveSpeed use the media transport for status queries.
      const {identity} = verifyDirectMediaTaskRecovery(input.recovery);
      const id = encodeURIComponent(identity.external_task_ref);
      return createRegistration(input, {
        ...dependencies,
        media: {
          request(request, signal) {
            if (request.method !== "GET" || request.operation !== "read" ||
                request.origin !== input.profile.endpoint.origin ||
                !(request.path.endsWith("/" + id) || request.path === `/api/v3/predictions/${id}/result`)) {
              throw invalidComposition();
            }
            return dependencies.media.request(request, signal);
          },
        },
      });
    },
    recover(taskId: string, snapshot: ProviderConfigSnapshot, requestDigest?:string) {
      return dependencies.recovery.discoverForTaskSnapshot({
        snapshot,
        task_id: taskId,
        ...(requestDigest===undefined?{}:{request_digest:requestDigest}),
      });
    },
    async acknowledge(input: Parameters<NonNullable<UtilityDirectMediaHostDependencies["acknowledge"]>>[0]) {
      const { bindings } = dependencies;
      if (!bindings.acknowledge || !bindings.findRecoverableByTaskSnapshot) throw invalidComposition();
      const matches = (await bindings.findRecoverableByTaskSnapshot({
        snapshot: input.snapshot, task_id: input.output.task_id,
      })).map(verifyDirectMediaTaskRecovery).filter(
        (candidate) => candidate.request_digest === input.request_digest,
      );
      if (matches.length === 0) return;
      if (matches.length !== 1) throw invalidComposition();
      await bindings.acknowledge({
        identity: matches[0]!.identity, request_digest: input.request_digest, output: input.output,
      });
    },
    validate(profile: SafeProviderProfileV4, snapshot: ProviderConfigSnapshot) {
      const verified = verifyProviderConfigSnapshot(snapshot);
      const selected = verified.profiles.filter(
        ({ profile_id }) => profile_id === profile.profile_id,
      );
      if (
        selected.length !== 1 ||
        canonicalProviderJson(selected[0]) !== canonicalProviderJson(profile) ||
        !profile.enabled ||
        profile.credential_ref === undefined ||
        profile.credential_kind === "none"
      ) {
        throw invalidComposition();
      }
      const bindings = bindingsFor(profile);
      const policyId = outputPolicyFor(bindings);
      validateOutputPolicy(profile, policyId);
      if (policyId !== "none") {
        dependencies.createMaterializer(profile, policyId);
      }
    },
  });
}

function createRegistration(
  input: UtilityDirectMediaRegistrationInput,
  dependencies: UtilityDirectMediaCompositionDependencies,
): ProviderAdapterRegistration {
  const snapshot = verifyProviderConfigSnapshot(input.snapshot);
  const profile = profileFromSnapshot(input.profile, snapshot);
  const videoUpload = dependencies.createTemporaryVideoUpload
    ? { uploadTemporaryVideo: dependencies.createTemporaryVideoUpload(profile) } : {};
  if (providerIdentity(profile) === "volcengine-agent-plan@1.0.0") {
    const bindings = createArkAgentPlanBindings(profile);
    const common = { clock: dependencies.clock, concurrency: input.concurrency, http: input.http, resources: dependencies.resources, snapshot_id: snapshot.snapshot_id };
    if (!profile.enabled) return createArkAgentPlanRegistration(profile, bindings, common);
    const policyId = outputPolicyFor(bindings);
    validateOutputPolicy(profile, policyId);
    const materializer = lazyMaterializer(() => dependencies.createMaterializer(profile, policyId));
    const recovery = recoveryFor(input.recovery, profile, snapshot, bindings);
    return createArkAgentPlanRegistration(profile, bindings, {
      ...common,
      ...(input.speech===undefined?{}:{speech:input.speech}),
      ...(dependencies.transcription===undefined?{}:{transcription:dependencies.transcription}),
      image: { materializer, media: dependencies.media, resources: dependencies.resources },
      video: {
        ...videoUpload,
        materializer, media: dependencies.media, resources: dependencies.resources,
        ...(input.recoverable_fresh_submission ? { recoverable_fresh_submission: true as const } : {}),
        ...(input.recovery_cancel_mode === undefined ? {} : { recovery_cancel_mode: input.recovery_cancel_mode }),
        observe_failure: value => dependencies.observations.observeFailure(value), poll_interval_ms: dependencies.poll_interval_ms,
        ...(recovery === undefined ? {} : { recovery }), sleeper: dependencies.sleeper, snapshot, store: dependencies.bindings,
      },
    });
  }
  if (providerIdentity(profile) === "aliyun-token-plan@1.0.0") {
    if (!profile.enabled) {
      return createTokenPlanRegistration({
        clock: dependencies.clock,
        concurrency: input.concurrency,
        http: input.http,
        profile,
        snapshot_id: snapshot.snapshot_id,
        vision: {
          http: dependencies.media,
          resources: dependencies.resources,
        },
      });
    }
    const bindings = [
      ...createTokenPlanVisionBindings(profile),
      ...createTokenPlanImageBindings(profile),
      ...createTokenPlanVideoBindings(profile),
    ];
    const policyId = outputPolicyFor(bindings);
    validateOutputPolicy(profile, policyId);
    const materializer = lazyMaterializer(() =>
      dependencies.createMaterializer(profile, policyId)
    );
    const recovery = recoveryFor(input.recovery, profile, snapshot, bindings);
    return createTokenPlanRegistration({
      clock: dependencies.clock,
      concurrency: input.concurrency,
      http: input.http,
      profile,
      ...(input.speech === undefined ? {} : { speech: input.speech }),
      snapshot_id: snapshot.snapshot_id,
      image: {
        materializer,
        observe_failure: (value) =>
          dependencies.observations.observeFailure(value),
        poll_interval_ms: dependencies.poll_interval_ms,
        ...(recovery === undefined ? {} : { recovery }),
        resources: dependencies.resources,
        sleeper: dependencies.sleeper,
        snapshot,
        store: dependencies.bindings,
      },
      video: {
        ...videoUpload,
        materializer,
        observe_failure: (value) =>
          dependencies.observations.observeFailure(value),
        poll_interval_ms: dependencies.poll_interval_ms,
        ...(recovery === undefined ? {} : { recovery }),
        ...(input.recovery_cancel_mode === undefined ? {} : { recovery_cancel_mode: input.recovery_cancel_mode }),
        resources: dependencies.resources,
        sleeper: dependencies.sleeper,
        snapshot,
        store: dependencies.bindings,
      },
      vision: {
        ...videoUpload,
        http: dependencies.media,
        resources: dependencies.resources,
      },
    });
  }
  const bindings = bindingsFor(profile);
  const policyId = outputPolicyFor(bindings);
  validateOutputPolicy(profile, policyId);
  const mode = connectionMode(profile);
  if (!profile.enabled) {
    return dormantRegistration(profile, bindings, mode);
  }
  if (
    profile.credential_ref === undefined ||
    profile.credential_kind === "none"
  ) {
    throw invalidComposition();
  }
  const recovery = recoveryFor(
    input.recovery,
    profile,
    snapshot,
    bindings,
  );
  // Speech and ASR models use their own ports and have no direct media binding.
  if (profile.models.length === 0) return dormantRegistration(profile, bindings, "local-validation");
  const materializer = policyId === "none"
    ? undefined
    : dependencies.createMaterializer(profile, policyId);
  const asyncDependencies = {
    ...(input.recovery_cancel_mode === undefined ? {} : { recovery_cancel_mode: input.recovery_cancel_mode }),
    observe_failure: (value: AsyncDirectMediaFailureObservationInput) =>
      dependencies.observations.observeFailure(value),
    poll_interval_ms: dependencies.poll_interval_ms,
    ...(recovery === undefined ? {} : { recovery }),
    sleeper: dependencies.sleeper,
    snapshot,
    store: dependencies.bindings,
  };

  switch (providerIdentity(profile)) {
    case "openai-image@1.0.0":
      if (materializer === undefined) throw invalidComposition();
      return createOpenAiImageRegistration(profile, bindings, {
        clock: dependencies.clock,
        control: input.http,
        materializer,
        media: dependencies.media,
        resources: dependencies.resources,
      });
    case "dashscope@1.0.0": {
      const hasImage = bindings.some(
        ({ protocol }) => protocol.capability === "image",
      );
      const hasVideo = bindings.some(
        ({ protocol }) => protocol.capability === "video",
      );
      if ((hasImage || hasVideo) && materializer === undefined) {
        throw invalidComposition();
      }
      return createDashScopeRegistration(profile, bindings, {
        ...videoUpload,
        partnerMaterializer: origins => dependencies.createMaterializer({
          ...profile, result_origins: [...new Set([...profile.result_origins, ...origins])],
        }, policyId),
        clock: dependencies.clock,
        http: dependencies.media,
        ...(input.speech === undefined ? {} : { speech: input.speech }),
        ...(hasImage
          ? {
              image: {
                ...asyncDependencies,
                materializer: materializer!,
                resources: dependencies.resources,
              },
            }
          : {}),
        resources: dependencies.resources,
        ...(hasVideo
          ? {
              video: {
                ...videoUpload,
                ...asyncDependencies,
                materializer: materializer!,
                resources: dependencies.resources,
              },
            }
          : {}),
      });
    }
    case "volcengine-ark@1.0.0": {
      if (materializer === undefined) throw invalidComposition();
      const hasVideo = bindings.some(
        ({ protocol }) => protocol.capability === "video",
      );
      return createVolcengineArkRegistration(profile, bindings, {
        clock: dependencies.clock,
        materializer,
        media: dependencies.media,
        resources: dependencies.resources,
        ...(hasVideo ? { video: { ...asyncDependencies, ...videoUpload } } : {}),
      });
    }
    case "kling@1.0.0":
      if (materializer === undefined) throw invalidComposition();
      return createKlingRegistration(profile, bindings, {
        ...asyncDependencies,
        clock: dependencies.clock,
        control: input.http,
        materializer,
        media: dependencies.media,
        resources: dependencies.resources,
      });
    case "wavespeed@1.0.0":
      if (materializer === undefined || recovery === undefined && dependencies.issueWaveSpeedUploadAuthority === undefined) throw invalidComposition();
      return createWaveSpeedRegistration(profile, bindings, {
        ...asyncDependencies,
        clock: dependencies.clock,
        materializer,
        media: waveSpeedRecoveryMedia(profile, recovery, dependencies.media),
        ...(recovery === undefined ? { upload_authority: dependencies.issueWaveSpeedUploadAuthority!(profile, snapshot) } : {}),
        poll_interval_ms: Math.max(2_000, dependencies.poll_interval_ms),
        resources: dependencies.resources,
      });
    default:
      throw invalidComposition();
  }
}

function validateDependencies(
  value: UtilityDirectMediaCompositionDependencies,
): UtilityDirectMediaCompositionDependencies {
  if (
    value === null ||
    typeof value !== "object" ||
    value.bindings === null ||
    typeof value.bindings !== "object" ||
    typeof value.bindings.bind !== "function" ||
    typeof value.bindings.complete !== "function" ||
    typeof value.bindings.require !== "function" ||
    typeof value.bindings.transition !== "function" ||
    value.clock === null ||
    typeof value.clock !== "object" ||
    typeof value.clock.now !== "function" ||
    typeof value.createMaterializer !== "function" ||
    value.media === null ||
    typeof value.media !== "object" ||
    typeof value.media.request !== "function" ||
    value.observations === null ||
    typeof value.observations !== "object" ||
    typeof value.observations.observeFailure !== "function" ||
    !Number.isSafeInteger(value.poll_interval_ms) ||
    value.poll_interval_ms <= 0 ||
    value.recovery === null ||
    typeof value.recovery !== "object" ||
    typeof value.recovery.discoverForTaskSnapshot !== "function" ||
    value.resources === null ||
    typeof value.resources !== "object" ||
    typeof value.resources.resolve !== "function" ||
    value.sleeper === null ||
    typeof value.sleeper !== "object" ||
    typeof value.sleeper.sleep !== "function"
  ) {
    throw invalidComposition();
  }
  return Object.freeze({ ...value });
}

function profileFromSnapshot(
  profile: SafeProviderProfileV4,
  snapshot: ReturnType<typeof verifyProviderConfigSnapshot>,
): SafeProviderProfileV4 {
  const selected = snapshot.profiles.filter(
    ({ profile_id }) => profile_id === profile.profile_id,
  );
  if (
    selected.length !== 1 ||
    canonicalProviderJson(selected[0]) !== canonicalProviderJson(profile)
  ) {
    throw invalidComposition();
  }
  return selected[0]!;
}

export function bindingsFor(
  profile: SafeProviderProfileV4,
): readonly DirectMediaModelBinding[] {
  switch (providerIdentity(profile)) {
    case "openai-image@1.0.0":
      return createOpenAiImageBindings(profile);
    case "dashscope@1.0.0":
      return createDashScopeBindings(profile);
    case "volcengine-ark@1.0.0":
      return createVolcengineArkBindings(profile);
    case "volcengine-agent-plan@1.0.0":
      return createArkAgentPlanBindings(profile);
    case "kling@1.0.0":
      return createKlingBindings(profile);
    case "wavespeed@1.0.0":
      return createWaveSpeedBindings(profile);
    case "aliyun-token-plan@1.0.0":
      return [
        ...createTokenPlanVisionBindings(profile),
        ...createTokenPlanImageBindings(profile),
        ...createTokenPlanVideoBindings(profile),
      ];
    default:
      throw invalidComposition();
  }
}

function waveSpeedRecoveryMedia(
  profile: SafeProviderProfileV4,
  recovery: DirectMediaTaskRecovery | undefined,
  media: ProviderMediaHttpTransport,
): ProviderMediaHttpTransport {
  if (recovery === undefined) return media;
  const path = `/api/v3/predictions/${encodeURIComponent(recovery.identity.external_task_ref)}/result`;
  return Object.freeze<ProviderMediaHttpTransport>({
    request(input: Parameters<ProviderMediaHttpTransport["request"]>[0], signal: AbortSignal) {
      if (
        input.method !== "GET" || input.origin !== profile.endpoint.origin || input.path !== path ||
        input.query !== undefined || input.json !== undefined || input.multipart !== undefined ||
        input.klingMediaSubmission !== undefined || input.waveSpeedUploadSource !== undefined || input.waveSpeedUpload !== undefined || input.waveSpeedUploadAuthority !== undefined
      ) throw invalidComposition();
      return media.request(input, signal);
    },
  });
}

function providerIdentity(profile: SafeProviderProfileV4): string {
  return `${profile.provider_id}@${profile.adapter.version}`;
}

function connectionMode(
  profile: SafeProviderProfileV4,
): "local-validation" | "remote-safe" {
  return providerIdentity(profile) === "openai-image@1.0.0"
    ? "remote-safe"
    : "local-validation";
}

function outputPolicyFor(
  bindings: readonly DirectMediaModelBinding[],
): DirectMediaOutputPolicyId {
  const policies = new Set(bindings.map(({ protocol }) =>
    protocol.output_policy
  ));
  policies.delete("none");
  if (policies.size === 0) return "none";
  if (policies.size === 1) return [...policies][0]!;
  if (policies.size === 2 && policies.has("base64-only")) {
    const managed = [...policies].find((policy) => policy !== "base64-only");
    if (managed !== undefined) return managed;
  }
  throw invalidComposition();
}

function validateOutputPolicy(
  profile: SafeProviderProfileV4,
  policyId: DirectMediaOutputPolicyId,
): void {
  if (profile.endpoint.kind !== "https") throw invalidComposition();
  if (policyId === "none") return;
  new DirectMediaOutputDownloadPolicy({
    endpoint_origin: profile.endpoint.origin,
    policy_id: policyId,
    result_origins: profile.result_origins,
  });
}

function recoveryFor(
  value: DirectMediaTaskRecovery | undefined,
  profile: SafeProviderProfileV4,
  snapshot: ReturnType<typeof verifyProviderConfigSnapshot>,
  bindings: readonly DirectMediaModelBinding[],
): DirectMediaTaskRecovery | undefined {
  if (value === undefined || value.identity.profile_id !== profile.profile_id) {
    return undefined;
  }
  const recovery = verifyDirectMediaTaskRecovery(value);
  const binding = bindings.find(
    ({ protocol }) => protocol.digest === recovery.identity.protocol_digest,
  );
  if (
    recovery.identity.snapshot_id !== snapshot.snapshot_id ||
    recovery.registry_snapshot.snapshot_id !== snapshot.snapshot_id ||
    recovery.identity.provider_id !== profile.provider_id ||
    canonicalProviderJson(recovery.profile.value) !==
      canonicalProviderJson(profile) ||
    binding === undefined ||
    binding.protocol.digest !== recovery.protocol.digest ||
    binding.protocol.model_id !== recovery.identity.model_id ||
    binding.protocol.model_version !== recovery.identity.model_version
  ) {
    throw invalidComposition();
  }
  return recovery;
}

function dormantRegistration(
  profile: SafeProviderProfileV4,
  bindings: readonly DirectMediaModelBinding[],
  mode: "local-validation" | "remote-safe",
): ProviderAdapterRegistration {
  const capabilities = (["vision", "image", "video", "speech", "transcription"] as const).filter(
    (capability) => profile.models.some((model) =>
      model.capabilities.includes(capability)
    ),
  );
  const unavailable = (): never => {
    throw invalidComposition();
  };
  return Object.freeze({
    connection: mode === "remote-safe"
      ? Object.freeze({
          mode,
          async probe(): Promise<void> {
            throw invalidComposition();
          },
        })
      : Object.freeze({ mode }),
    ...(capabilities.includes("image") ? { createImage: unavailable } : {}),
    ...(capabilities.includes("speech") ? { createSpeech: unavailable } : {}),
    ...(capabilities.includes("transcription") ? { createTranscription: unavailable } : {}),
    ...(capabilities.includes("video") ? { createVideo: unavailable } : {}),
    ...(capabilities.includes("vision") ? { createVision: unavailable } : {}),
    descriptor: Object.freeze({
      adapter: profile.adapter,
      capabilities,
      config_schema_version: 1 as const,
      display_name: profile.display_name,
      provider_id: profile.provider_id,
      transport_kinds: Object.freeze(["https"] as const),
    }),
    directMediaBindings: bindings,
    dispose() {},
    models: profile.models,
    profile_id: profile.profile_id,
  });
}

function invalidComposition(): TypeError {
  return new TypeError("Direct media provider composition is invalid");
}

function lazyMaterializer(
  create: () => DirectMediaResultMaterializer,
): DirectMediaResultMaterializer {
  let materializer: DirectMediaResultMaterializer | undefined;
  return Object.freeze({
    materialize(
      input: DirectMediaMaterializationRequest,
      signal: AbortSignal,
    ): Promise<DirectMediaMaterializedResult> {
      materializer ??= create();
      return materializer.materialize(input, signal);
    },
  });
}
