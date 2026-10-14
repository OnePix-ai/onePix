import { createOnePixUserDataLayoutFromRoot, onePixPathFlavorForPlatform } from "../../packages/node-engine/src/internal/shared/onepix-user-data-layout.js";
import { NativeExecutionOwnership } from "../../packages/node-engine/src/execution-ownership.js";
import { NativeProviderBindingCommitLease } from "../../packages/node-engine/src/internal/utility/provider/binding-commit-lease.js";
import { createHash } from "node:crypto";
import { lookup as resolveHostname } from "node:dns/promises";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { isAbsolute, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import {
  type CredentialResolverPort,
  type SafeProviderProfileV4,
  videoGenerationRequestSchema,
} from "@onepix/model-ports";
import {
  DefaultDirectMediaTaskBindingStore,
  ImmutableProviderRegistrySnapshot,
  ProviderConcurrencyRegistry,
  createProviderConfigSnapshot,
  dashScopeVideoAsyncAcceptedResponseSchema,
  dashScopeVideoParameterValidator,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters";
import {
  ProviderEndpointPolicy,
  type ProviderHttpResponse,
  type ProviderHttpTransport,
  type ProviderMediaHttpRequest,
  type ProviderMediaHttpTransport,
} from "@onepix/provider-adapters/node";
import {
  FfmpegRuntimeResolver,
  MediaProcessSupervisor,
  NodeDownloadHttpPort,
  type DownloadHttpPort,
  type DownloadRequest,
  type MediaProcessResult,
  type MediaProcessRunner,
} from "@onepix/media/node";
import {
  FsArtifactStore,
  FsDirectMediaTaskBindingPersistence,
  FsEventStore,
} from "@onepix/persistence";

import {
  UtilityDirectMediaRecoveryService,
  UtilityDirectMediaTerminalObservationService,
  createUtilityDirectMediaComposition,
  createUtilityDirectMediaResultMaterializer,
  createUtilityProviderMediaHttpBoundary,
  createVerifiedDirectMediaOutputRetriever,
} from "../../apps/desktop/src/utility/provider/index.js";
import {
  ProviderVerificationMediaRcPhaseError,
  runProviderVerificationMediaRc,
  type ProviderVerificationMediaRcExecutionContext,
  type ProviderVerificationMediaRcInput,
  type ProviderVerificationMediaRcOutput,
  type ProviderVerificationMediaRcSubject,
} from "./provider-verification-media-rc.js";

export const RC_PROMPT = "A white square moves slowly across a black background.";
export const PROVIDER_VERIFICATION_DASHSCOPE_RC = Object.freeze({
  adapter: Object.freeze({ id: "dashscope-media", version: "1.0.0" }),
  model_id: "wan2.7-t2v-2026-06-12",
  model_version: "2026-06-12",
  origin: "https://dashscope.aliyuncs.com",
  protocol: "dashscope-video-text",
  provider_id: "dashscope",
  result_origin: "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com",
} as const);

const CREDENTIAL_REF = "credential_01j00000000000000000000000" as const;
const PROFILE_ID = "provider_profile_01j00000000000000000000000" as const;
const TASK_ID = "task_01j00000000000000000000000" as const;
const CORRELATION_ID = "correlation_01j00000000000000000000000" as const;
const ARTIFACT_ID = "art_01j00000000000000000000000" as const;
const repositoryRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const utf8 = new TextDecoder("utf-8", { fatal: true });

export interface ProviderVerificationDashScopeVideoInput extends ProviderVerificationMediaRcInput {
  readonly outputRoot: string;
  readonly signal: AbortSignal;
}

export interface ProviderVerificationDashScopeFixtureEvidence {
  readonly artifactBytes: number;
  readonly artifactDigest: string;
  readonly bindingDocument: unknown;
}

export interface ProviderVerificationDashScopeFixtureOptions {
  readonly endpointOrigin: string;
  readonly endpointPolicy: ProviderEndpointPolicy;
  readonly forwardDownloadOrigin: string;
  readonly inspectBeforeCleanup?: (
    evidence: ProviderVerificationDashScopeFixtureEvidence,
  ) => Promise<void> | void;
}

interface RuntimeAuthority {
  readonly downloadHttp: DownloadHttpPort;
  readonly downloadResolver?: {
    resolve(hostname: string, signal: AbortSignal): Promise<readonly string[]>;
  };
  readonly endpointPolicy: ProviderEndpointPolicy;
  readonly inspectBeforeCleanup?: ProviderVerificationDashScopeFixtureOptions["inspectBeforeCleanup"];
  readonly pollIntervalMs: number;
  readonly providerRequestOrigin?: string;
}

interface CapturedProbe {
  readonly codec: string;
  readonly container: string;
  readonly durationMs: number;
  readonly height: number;
  readonly width: number;
}

export async function executeLiveDashScopeVideo(
  input: ProviderVerificationDashScopeVideoInput,
): Promise<ProviderVerificationMediaRcSubject> {
  const endpointPolicy = new ProviderEndpointPolicy({
    lookup: async (hostname) => {
      const answers = await resolveHostname(hostname, { all: true, verbatim: true });
      return answers.map(({ address, family }) => {
        if (family !== 4 && family !== 6) throw new TypeError("Invalid DNS family");
        return { address, family };
      });
    },
  });
  return executeDashScopeVideo(input, {
    downloadHttp: new NodeDownloadHttpPort(),
    endpointPolicy,
    pollIntervalMs: 1_000,
  });
}

export async function executeDashScopeVideoForFixture(
  input: ProviderVerificationDashScopeVideoInput,
  options: ProviderVerificationDashScopeFixtureOptions,
): Promise<ProviderVerificationMediaRcSubject> {
  return executeDashScopeVideo(input, {
    downloadHttp: createForwardingDownloadPort(options.forwardDownloadOrigin),
    downloadResolver: {
      async resolve(_hostname, signal) {
        if (signal.aborted) throw signal.reason;
        return Object.freeze(["93.184.216.34"]);
      },
    },
    endpointPolicy: options.endpointPolicy,
    inspectBeforeCleanup: options.inspectBeforeCleanup,
    pollIntervalMs: 1,
    providerRequestOrigin: options.endpointOrigin,
  });
}

async function executeDashScopeVideo(
  input: ProviderVerificationDashScopeVideoInput,
  authority: RuntimeAuthority,
): Promise<ProviderVerificationMediaRcSubject> {
  if (!(input.signal instanceof AbortSignal) || !isAbsolute(input.outputRoot)) {
    throw new TypeError("ProviderVerification DashScope runtime input is invalid");
  }
  let runRoot: string | undefined;
  return runProviderVerificationMediaRc(input, {
    async cleanup() {
      if (runRoot !== undefined) {
        const owned = runRoot;
        runRoot = undefined;
        await rm(owned, { force: true, recursive: true });
      }
    },
    async executeDashScope(context) {
      await mkdir(input.outputRoot, { mode: 0o700, recursive: true });
      runRoot = await realpath(await mkdtemp(join(input.outputRoot, "onepix-provider-verification-media-")));
      const output = await executeProductionComposition(
        context,
        input.signal,
        runRoot,
        authority,
      );
      return output;
    },
  });
}

async function executeProductionComposition(
  context: ProviderVerificationMediaRcExecutionContext,
  signal: AbortSignal,
  runRoot: string,
  authority: RuntimeAuthority,
): Promise<ProviderVerificationMediaRcOutput> {
  const tasksRoot = join(runRoot, "tasks");
  const onePixRoot = join(runRoot, ".onepix");
  await mkdir(createOnePixUserDataLayoutFromRoot(onePixRoot, onePixPathFlavorForPlatform(process.platform)).dataRoot, { mode: 0o700, recursive: true });
  await mkdir(tasksRoot, { mode: 0o700, recursive: true });
  const nativeOptions = {
    onePixRoot,
    nativeFsGuardResourcesRoot: join(repositoryRoot, ".cache", "native-fs-guard", `${process.platform}-${process.arch}`),
    executionMode: "development" as const,
  };
  const ownership = new NativeExecutionOwnership(nativeOptions);
  const commitLease = new NativeProviderBindingCommitLease({ tasksRoot, ownership, ...nativeOptions });
  return ownership.withTask(TASK_ID, signal, () =>
    executeProductionCompositionOwned(context, signal, runRoot, authority, commitLease),
  );
}

async function executeProductionCompositionOwned(
  context: ProviderVerificationMediaRcExecutionContext,
  signal: AbortSignal,
  runRoot: string,
  authority: RuntimeAuthority,
  commitLease: NativeProviderBindingCommitLease,
): Promise<ProviderVerificationMediaRcOutput> {
  const tasksRoot = join(runRoot, "tasks");
  const mediaRoot = join(runRoot, "media");
  await mkdir(mediaRoot, { mode: 0o700, recursive: true });

  const clock = { now: () => new Date() };
  const artifactStore = new FsArtifactStore(tasksRoot, clock);
  const eventJournal = new FsEventStore(tasksRoot);
  const observations = new UtilityDirectMediaTerminalObservationService({
    artifactStore,
    clock,
    eventJournal,
  });
  const bindings = new DefaultDirectMediaTaskBindingStore(
    new FsDirectMediaTaskBindingPersistence(tasksRoot, commitLease),
    observations,
  );
  const recovery = new UtilityDirectMediaRecoveryService({ bindings });
  const providerClock = createProviderClock();
  const concurrency = new ProviderConcurrencyRegistry(providerClock);
  const credentialResolver = createCredentialResolver(context.credential);
  const boundary = createUtilityProviderMediaHttpBoundary();
  const productionMedia = boundary.createTransport({
    credentialResolver,
    endpointPolicy: authority.endpointPolicy,
  });
  const countedMedia = createCountedMediaTransport(
    productionMedia,
    context,
    authority.providerRequestOrigin,
  );
  const runtime = await new FfmpegRuntimeResolver().resolve({
    isPackaged: false,
    repositoryRoot,
  });
  let probe: CapturedProbe | undefined;
  const snapshot = createSnapshot();
  const profile = snapshot.profiles[0]!;

  const composition = createUtilityDirectMediaComposition({
    bindings,
    clock: providerClock,
    createMaterializer(selectedProfile, policyId) {
      const rawRetriever = createVerifiedDirectMediaOutputRetriever({
        http: createCountedDownloadPort(authority.downloadHttp, context),
        outputPolicy: {
          endpoint_origin: selectedProfile.endpoint.origin,
          policy_id: policyId,
          result_origins: selectedProfile.result_origins,
        },
        ...(authority.downloadResolver === undefined
          ? {}
          : { resolver: authority.downloadResolver }),
        utilityRoot: mediaRoot,
      });
      const urlRetriever = Object.freeze({
        retrieve: (request: Parameters<typeof rawRetriever.retrieve>[0], retrievalContext: Parameters<typeof rawRetriever.retrieve>[1]) =>
          context.runPhase("download", () => rawRetriever.retrieve(request, retrievalContext)),
      });
      return createUtilityDirectMediaResultMaterializer({
        artifactStore,
        ids: {
          nextArtifactId: () => ARTIFACT_ID,
          nextCorrelationId: () => CORRELATION_ID,
        },
        resolveRuntime: async () => runtime,
        supervisorFactory(workspaceRoot, selectedRuntime) {
          const supervisor = new MediaProcessSupervisor({
            runtime: selectedRuntime,
            workspaceRoot,
          });
          return createDecodeRunner(supervisor, context, (captured) => {
            probe = captured;
          });
        },
        urlRetriever,
        utilityRoot: mediaRoot,
      });
    },
    media: countedMedia,
    observations,
    poll_interval_ms: authority.pollIntervalMs,
    recovery,
    resources: {
      async resolve() {
        throw new TypeError("ProviderVerification text-to-video has no input resource authority");
      },
    },
    sleeper: {
      async sleep(delayMs, sleepSignal) {
        await delay(delayMs, undefined, { signal: sleepSignal });
      },
    },
  });
  composition.validate(profile, snapshot);

  const registryHttp = countedMedia as unknown as ProviderHttpTransport;
  const registration = composition.createRegistration({
    concurrency,
    http: registryHttp,
    profile,
    snapshot,
  });
  const registry = new ImmutableProviderRegistrySnapshot({
    concurrency,
    http: registryHttp,
    invocation_scopes_by_profile: Object.freeze({
      [profile.profile_id]: Object.freeze(["agent-interactive", "direct"] as const),
    }),
    registrations: [registration],
    snapshot,
  });

  let artifactBytes: Uint8Array | undefined;
  try {
    const video = registry.resolveVideo({
      model_id: PROVIDER_VERIFICATION_DASHSCOPE_RC.model_id,
      profile_id: PROFILE_ID,
      provider_id: PROVIDER_VERIFICATION_DASHSCOPE_RC.provider_id,
    });
    const result = await video.generate(videoGenerationRequestSchema.parse({
      correlation_id: CORRELATION_ID,
      height: 720,
      inputs: [],
      parameters: {},
      prompt: RC_PROMPT,
      selection: {
        model_id: PROVIDER_VERIFICATION_DASHSCOPE_RC.model_id,
        profile_id: PROFILE_ID,
        provider_id: PROVIDER_VERIFICATION_DASHSCOPE_RC.provider_id,
      },
      task_id: TASK_ID,
      width: 1_280,
    }), signal);
    if (probe === undefined) {
      throw new ProviderVerificationMediaRcPhaseError("decode");
    }
    const records = await artifactStore.list(TASK_ID);
    const record = records.find(({ sha256 }) => sha256 === result.artifact.digest);
    if (record === undefined) throw new ProviderVerificationMediaRcPhaseError("decode");
    artifactBytes = await artifactStore.get(TASK_ID, record.path);
    if (
      artifactBytes === undefined ||
      artifactBytes.byteLength !== record.size ||
      digest(artifactBytes) !== result.artifact.digest
    ) throw new ProviderVerificationMediaRcPhaseError("decode");
    const bindingDocument = JSON.parse(utf8.decode(await readFile(
      join(tasksRoot, "direct-media-bindings.json"),
    ))) as unknown;
    await authority.inspectBeforeCleanup?.(Object.freeze({
      artifactBytes: artifactBytes.byteLength,
      artifactDigest: result.artifact.digest,
      bindingDocument,
    }));
    return Object.freeze({
      bytes: artifactBytes.byteLength,
      container: probe.container,
      duration_ms: probe.durationMs,
      height: probe.height,
      mime_type: result.mime_type,
      sha256: result.artifact.digest,
      video_codec: probe.codec,
      width: probe.width,
    });
  } finally {
    artifactBytes?.fill(0);
    registry.retire();
  }
}

function createSnapshot() {
  const parameters = dashScopeVideoParameterValidator(
    PROVIDER_VERIFICATION_DASHSCOPE_RC.model_id,
  );
  if (parameters === undefined) throw new TypeError("ProviderVerification DashScope model is unavailable");
  const profile: SafeProviderProfileV4 = {
    adapter: PROVIDER_VERIFICATION_DASHSCOPE_RC.adapter,
    alias: "dashscope-provider-verification",
    config: {},
    credential_kind: "bearer",
    credential_ref: CREDENTIAL_REF,
    display_name: "DashScope ProviderVerification RC",
    enabled: true,
    endpoint: { kind: "https", origin: PROVIDER_VERIFICATION_DASHSCOPE_RC.origin, proxy: null },
    limits: {
      concurrency: 1,
      connect_timeout_ms: 30_000,
      first_byte_timeout_ms: 120_000,
      idle_timeout_ms: 120_000,
      max_attempts: 2,
      retry_base_delay_ms: 500,
      retry_max_delay_ms: 2_000,
      total_timeout_ms: 900_000,
    },
    models: [{
      adapter: PROVIDER_VERIFICATION_DASHSCOPE_RC.adapter,
      capabilities: ["video"],
      input_modalities: ["text", "audio"],
      model_id: PROVIDER_VERIFICATION_DASHSCOPE_RC.model_id,
      output_modalities: ["video"],
      parameter_schema: parameters.parameter_schema,
      provider_id: PROVIDER_VERIFICATION_DASHSCOPE_RC.provider_id,
      verified: true,
      version: PROVIDER_VERIFICATION_DASHSCOPE_RC.model_version,
    }],
    profile_id: PROFILE_ID,
    provider_id: PROVIDER_VERIFICATION_DASHSCOPE_RC.provider_id,
    result_origins: [PROVIDER_VERIFICATION_DASHSCOPE_RC.result_origin],
    template_id: "dashscope-media",
    template_version: 1,
  };
  return createProviderConfigSnapshot({
    defaults: {
      video: {
        model_id: PROVIDER_VERIFICATION_DASHSCOPE_RC.model_id,
        profile_id: PROFILE_ID,
        provider_id: PROVIDER_VERIFICATION_DASHSCOPE_RC.provider_id,
      },
    },
    profiles: [profile],
    revision: 1,
    agent_defaults: {},
    schema_version: 6,
  });
}

function createCredentialResolver(credential: Uint8Array): CredentialResolverPort {
  return Object.freeze({
    async resolve(
      _reference: Parameters<CredentialResolverPort["resolve"]>[0],
      _purpose: Parameters<CredentialResolverPort["resolve"]>[1],
      signal: Parameters<CredentialResolverPort["resolve"]>[2],
    ) {
      if (signal.aborted) throw signal.reason;
      return Object.freeze({
        async use<T>(consumer: (secret: Uint8Array) => Promise<T>): Promise<T> {
          if (signal.aborted) throw signal.reason;
          return consumer(credential);
        },
      });
    },
  });
}

function createProviderClock(): ProviderSemaphoreClock {
  return {
    clearTimeout(handle) {
      clearTimeout(handle as NodeJS.Timeout);
    },
    now: () => Date.now(),
    setTimeout(callback, delayMs) {
      return setTimeout(callback, delayMs);
    },
  };
}

function createCountedMediaTransport(
  source: ProviderMediaHttpTransport,
  context: ProviderVerificationMediaRcExecutionContext,
  requestOrigin?: string,
): ProviderMediaHttpTransport {
  return Object.freeze({
    async request(input: ProviderMediaHttpRequest, signal: AbortSignal) {
      context.recordExternalConnection();
      const forwarded = requestOrigin === undefined
        ? input
        : Object.freeze({ ...input, origin: requestOrigin });
      if (input.method === "POST" && input.operation === "non-idempotent-submit") {
        let response: ProviderHttpResponse | undefined;
        await context.runAcceptedSubmission(async () => {
          response = await source.request(forwarded, signal);
          if (response.status === 401 || response.status === 403) {
            throw new ProviderVerificationMediaRcPhaseError("authentication");
          }
          if (response.status < 200 || response.status >= 300) {
            throw new ProviderVerificationMediaRcPhaseError("submission");
          }
          dashScopeVideoAsyncAcceptedResponseSchema.parse(
            JSON.parse(utf8.decode(response.body)),
          );
        });
        if (response === undefined) throw new ProviderVerificationMediaRcPhaseError("submission");
        return response;
      }
      if (input.method === "GET" && input.path.startsWith("/api/v1/tasks/")) {
        return context.runPhase("polling", () => source.request(forwarded, signal));
      }
      return source.request(forwarded, signal);
    },
  });
}

function createCountedDownloadPort(
  source: DownloadHttpPort,
  context: ProviderVerificationMediaRcExecutionContext,
): DownloadHttpPort {
  return Object.freeze({
    request(input: DownloadRequest) {
      context.recordExternalConnection();
      return source.request(input);
    },
  });
}

function createForwardingDownloadPort(originValue: string): DownloadHttpPort {
  const origin = new URL(originValue);
  if (origin.protocol !== "http:" || origin.hostname !== "127.0.0.1") {
    throw new TypeError("Fixture download origin is invalid");
  }
  const node = new NodeDownloadHttpPort();
  return Object.freeze({
    async request(input: DownloadRequest) {
      const response = await node.request({
        ...input,
        addresses: ["127.0.0.1"],
        hostHeader: origin.host,
        hostname: origin.hostname,
        port: Number(origin.port),
        protocol: "http:",
        requestTarget: new URL(input.requestTarget, "https://fixture.invalid").pathname,
      });
      return Object.freeze({
        ...response,
        connectedAddress: input.addresses[0]!,
        connectedFamily: "IPv4" as const,
      });
    },
  });
}

function createDecodeRunner(
  source: MediaProcessRunner,
  context: ProviderVerificationMediaRcExecutionContext,
  capture: (probe: CapturedProbe) => void,
): MediaProcessRunner {
  return Object.freeze({
    run(request: Parameters<MediaProcessRunner["run"]>[0]) {
      if (request.executable !== "ffprobe") return source.run(request);
      return context.runPhase("decode", async () => {
        const result = await source.run(request);
        captureProbeResult(result, capture);
        return result;
      });
    },
  });
}

function captureProbeResult(
  result: MediaProcessResult,
  capture: (probe: CapturedProbe) => void,
): void {
  if (!result.ok) return;
  const value = JSON.parse(result.stdout) as {
    readonly format?: { readonly duration?: unknown; readonly format_name?: unknown };
    readonly streams?: readonly {
      readonly codec_name?: unknown;
      readonly codec_type?: unknown;
      readonly height?: unknown;
      readonly width?: unknown;
    }[];
  };
  const video = value.streams?.find(({ codec_type }) => codec_type === "video");
  const duration = Number(value.format?.duration);
  const width = video?.width;
  const height = video?.height;
  if (
    value.format?.format_name !== "mov,mp4,m4a,3gp,3g2,mj2" ||
    video?.codec_name !== "h264" ||
    typeof width !== "number" ||
    !Number.isSafeInteger(width) ||
    typeof height !== "number" ||
    !Number.isSafeInteger(height) ||
    !Number.isFinite(duration) ||
    duration <= 0
  ) throw new TypeError("ProviderVerification FFprobe output is invalid");
  capture(Object.freeze({
    codec: video.codec_name,
    container: value.format.format_name,
    durationMs: Math.round(duration * 1_000),
    height,
    width,
  }));
}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
