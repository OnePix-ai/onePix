import { createHash } from "node:crypto";
import { lookup as resolveHostname } from "node:dns/promises";
import { dirname } from "node:path";

import type { ArtifactStore } from "@onepix/application";
import {
  artifactRecordSchema,
  artifactRefSchema,
  relativeArtifactPathSchema,
  type ArtifactRecord,
  type ArtifactRef,
} from "@onepix/domain";
import {
  intendedArtifactSchema,
  mediaLimits,
  type IntendedArtifact,
} from "@onepix/media";
import {
  DownloadExecutionError,
  FfmpegProbeAdapter,
  MediaProcessSupervisor,
  NodeDownloadHttpPort,
  VerifiedDownloadAdapter,
  MAX_SPEECH_AUDIO_BYTES,
  type DownloadDnsResolver,
  type DownloadImageDecodeContext,
  type DownloadHttpPort,
  type ProviderOutputMaterializationRequest,
  type VerifiedFfmpegRuntime,
} from "@onepix/media/node";
import {
  correlationIdSchema,
  generationArtifactRefSchema,
  generationResourceRefSchema,
  generationTaskIdSchema,
  ProviderOperationError,
  type GenerationResourceRef,
} from "@onepix/model-ports";
import type {
  ComfyUiWorkflowResultMaterializer,
  ResolvedWorkflowResource,
  WorkflowResourceResolver,
  WorkflowResultMaterializer,
} from "@onepix/provider-adapters";
import { comfyUiOutputFileSchema } from "@onepix/provider-adapters";
import type { ComfyUiViewResponse } from "@onepix/provider-adapters/node";
import {
  DirectMediaOutputDownloadPolicy,
  RunningHubOutputDownloadPolicy,
  type DirectMediaOutputPolicyInput,
} from "@onepix/resources";

import type {
  UtilityDirectMediaOutputRetriever,
} from "./direct-media-resources.js";
import type {StandardArtifactManifestRegistry} from "../standard/media-service.js";

const MAX_WORKFLOW_RESOURCE_BYTES = 64 * 1024 * 1024;

export interface UtilityTaskResourceResolution {
  readonly bytes: Uint8Array;
  readonly displayName: string;
  readonly mediaType: string;
  readonly reference: GenerationResourceRef;
  readonly size: number;
}

export interface UtilityTaskResourceStorePort {
  resolve(
    reference: GenerationResourceRef,
    signal: AbortSignal,
  ): Promise<UtilityTaskResourceResolution>;
}

export interface ComfyUiWorkflowResultMaterializerOptions {
  readonly artifactStore: Pick<ArtifactStore, "put"> & Partial<WorkflowArtifactReadStore>;
  readonly artifactManifest?: Pick<StandardArtifactManifestRegistry,"bind">;
  readonly ids: {
    nextArtifactId(): string;
  };
  readonly transport: {
    readView(
      output: ReturnType<typeof comfyUiOutputFileSchema.parse>,
      signal: AbortSignal,
    ): Promise<ComfyUiViewResponse>;
  };
}

export interface RunningHubProviderOutputDownloader {
  materializeOutput(
    input: ProviderOutputMaterializationRequest,
  ): Promise<ReturnType<typeof generationArtifactRefSchema.parse>>;
}

export interface RunningHubWorkflowResultMaterializerOptions {
  readonly artifactStore?: WorkflowArtifactReadStore;
  readonly artifactManifest?: Pick<StandardArtifactManifestRegistry,"bind">;
  readonly createDownloader: (context: {
    readonly correlationId: string;
    readonly signal: AbortSignal;
    readonly taskId: ReturnType<typeof generationTaskIdSchema.parse>;
  }) => RunningHubProviderOutputDownloader;
  readonly ids: {
    nextArtifactId(): string;
    nextCorrelationId(): string;
  };
}

export interface VerifiedProviderOutputDownloaderFactoryOptions {
  readonly artifactStore: ArtifactStore;
  readonly resolveRuntime: () => Promise<VerifiedFfmpegRuntime>;
  readonly timeoutMs?: number;
  readonly utilityRoot: string;
}

export interface VerifiedDirectMediaOutputRetrieverOptions {
  readonly http?: DownloadHttpPort;
  readonly outputPolicy: DirectMediaOutputPolicyInput;
  readonly resolver?: DownloadDnsResolver;
  readonly timeoutMs?: number;
  readonly utilityRoot: string;
}

export function createVerifiedDirectMediaOutputRetriever(
  options: VerifiedDirectMediaOutputRetrieverOptions,
): UtilityDirectMediaOutputRetriever {
  const policy = new DirectMediaOutputDownloadPolicy(options.outputPolicy);
  const http = options.http ?? new NodeDownloadHttpPort();
  const resolver = options.resolver ?? {
    async resolve(hostname: string, lookupSignal: AbortSignal) {
      if (lookupSignal.aborted) throw abortReason(lookupSignal);
      const answers = await resolveHostname(hostname, { all: true, verbatim: true });
      if (lookupSignal.aborted) throw abortReason(lookupSignal);
      return Object.freeze(answers.map(({ address }) => address));
    },
  };
  const requestHttp = http.request;
  const resolveDownloadHost = resolver.resolve;
  const timeoutMs = options.timeoutMs ?? 120_000;
  if (
    typeof options.utilityRoot !== "string" ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > 120_000 ||
    typeof requestHttp !== "function" ||
    typeof resolveDownloadHost !== "function"
  ) {
    throw new TypeError("Direct media output retriever options are invalid");
  }
  const retriever: UtilityDirectMediaOutputRetriever = {
    async retrieve(request, context) {
      const taskId = generationTaskIdSchema.parse(context.task_id);
      const correlationId = correlationIdSchema.parse(context.correlation_id);
      if (
        !(context.signal instanceof AbortSignal) ||
        (request.expected_kind !== "audio" &&
          request.expected_kind !== "image" &&
          request.expected_kind !== "video") ||
        typeof request.source !== "string"
      ) {
        throw new TypeError("Direct media output retrieval is invalid");
      }
      const adapter = new VerifiedDownloadAdapter({
        artifactStore: unusedDirectMediaArtifactStore,
        context: {
          correlationId,
          signal: context.signal,
          taskId,
          timeoutMs,
        },
        grantResolver: {
          async resolve() {
            throw new TypeError("Direct media output retrieval has no ResourceRef grant");
          },
        },
        http: {
          request(input) {
            return Reflect.apply(requestHttp, http, [input]);
          },
        },
        imageDecoder: {
          async decodeComplete() {
            throw new TypeError("Direct media output retrieval does not decode paths");
          },
        },
        policy,
        probeAdapter: {
          async probe() {
            throw new TypeError("Direct media output retrieval does not probe paths");
          },
        },
        resolver: {
          async resolve(hostname, lookupSignal) {
            return Reflect.apply(resolveDownloadHost, resolver, [hostname, lookupSignal]);
          },
        },
        timer: {
          start(delayMs, expire) {
            const handle = setTimeout(expire, delayMs);
            handle.unref();
            return Object.freeze({ dispose: () => clearTimeout(handle) });
          },
        },
        utilityRoot: options.utilityRoot,
      });
      const retrieved = await adapter.retrieveOutput({
        mediaKind: request.expected_kind,
        source: request.source,
      });
      return Object.freeze({
        bytes: retrieved.bytes,
        mime_type: retrieved.mimeType,
      });
    },
  };
  return Object.freeze(retriever);
}

const unusedDirectMediaArtifactStore: ArtifactStore = Object.freeze({
  async get() {
    throw new TypeError("Direct media output retrieval cannot read artifacts");
  },
  async list() {
    throw new TypeError("Direct media output retrieval cannot list artifacts");
  },
  async put() {
    throw new TypeError("Direct media output retrieval cannot publish artifacts");
  },
});

export function createVerifiedProviderOutputDownloaderFactory(
  options: VerifiedProviderOutputDownloaderFactoryOptions,
): RunningHubWorkflowResultMaterializerOptions["createDownloader"] {
  const http = new NodeDownloadHttpPort();
  const policy = new RunningHubOutputDownloadPolicy();
  const timeoutMs = options.timeoutMs ?? 120_000;
  return ({ correlationId, signal, taskId }) => new VerifiedDownloadAdapter({
    artifactStore: options.artifactStore,
    context: { correlationId, signal, taskId, timeoutMs },
    grantResolver: {
      async resolve() {
        throw new TypeError("Provider output materialization has no ResourceRef grant");
      },
    },
    http,
    imageDecoder: {
      async decodeComplete(_path, context) {
        const supervisor = await mediaSupervisor(options.resolveRuntime, context);
        const result = await supervisor.run({
          argv: ["-v", "error", "-i", context.candidatePath, "-f", "null", "-"],
          candidatePaths: [context.candidatePath],
          candidateRoot: context.candidateRoot,
          correlationId: context.correlationId,
          cwd: context.cwd,
          executable: "ffmpeg",
          logBudgetBytes: mediaLimits.ffmpegLogBytes,
          signal: context.signal,
          timeoutMs: 15_000,
        });
        if (!result.ok) throw new TypeError("Provider image decode failed");
        return Object.freeze({
          height: context.expectedHeight,
          width: context.expectedWidth,
        });
      },
    },
    policy,
    probeAdapter: {
      async probe(path, context) {
        const supervisor = await mediaSupervisor(options.resolveRuntime, {
          candidatePath: context.candidatePath ?? path,
          candidateRoot: context.candidateRoot ?? dirname(path),
          correlationId: context.correlationId,
          cwd: context.cwd,
          expectedHeight: 1,
          expectedWidth: 1,
          mime: "image/jpeg",
          signal: context.signal,
        });
        return new FfmpegProbeAdapter(supervisor).probe(path, context);
      },
    },
    resolver: {
      async resolve(hostname, lookupSignal) {
        if (lookupSignal.aborted) throw abortReason(lookupSignal);
        const answers = await resolveHostname(hostname, { all: true, verbatim: true });
        if (lookupSignal.aborted) throw abortReason(lookupSignal);
        return Object.freeze(answers.map(({ address }) => address));
      },
    },
    timer: {
      start(delayMs, expire) {
        const handle = setTimeout(expire, delayMs);
        handle.unref();
        return Object.freeze({ dispose: () => clearTimeout(handle) });
      },
    },
    utilityRoot: options.utilityRoot,
  });
}

export function createRunningHubWorkflowResultMaterializer(
  options: RunningHubWorkflowResultMaterializerOptions,
): WorkflowResultMaterializer {
  const publish=createWorkflowArtifactPublication(options.artifactStore,options.artifactManifest);
  return Object.freeze({
    async materialize(
      input: Parameters<WorkflowResultMaterializer["materialize"]>[0],
      signal: AbortSignal,
    ) {
      if (!(signal instanceof AbortSignal) || signal.aborted) throw abortReason(signal);
      const taskId = generationTaskIdSchema.parse(input.task_id);
      const extension=extensionForMime(input.content_type, input.kind);
      if (typeof input.url !== "string" || input.url.length < 1 || input.url.length > 4_096) {
        throw new TypeError("RunningHub output URL is invalid");
      }
      const correlationId = correlationIdSchema.parse(options.ids.nextCorrelationId());
      try {
        new RunningHubOutputDownloadPolicy().canonicalize(input.url);
      } catch {
        throw runningHubOutputRejected(correlationId);
      }
      const output = intendedArtifactSchema.parse({
        id: options.ids.nextArtifactId(),
        kind: input.kind,
        schema_version: 1,
        task_id: taskId,
      });
      const downloader = options.createDownloader({ correlationId, signal, taskId });
      let artifactValue: Awaited<ReturnType<RunningHubProviderOutputDownloader["materializeOutput"]>>;
      try {
        artifactValue = await downloader.materializeOutput({
          expectedMime: input.content_type,
          mediaKind: input.kind,
          output,
          source: input.url,
        });
      } catch (error) {
        if (isRunningHubOutputPolicyDenial(error, correlationId)) {
          throw runningHubOutputRejected(correlationId);
        }
        throw error;
      }
      const artifact = generationArtifactRefSchema.parse(artifactValue);
      assertArtifactMatchesOutput(artifact, output);
      await publish?.(artifact,`media/${artifact.id}.${extension}`,signal);
      return artifact;
    },
  });
}

function isRunningHubOutputPolicyDenial(
  error: unknown,
  correlationId: string,
): boolean {
  return error instanceof DownloadExecutionError &&
    error.diagnostic.code === "DOWNLOAD_POLICY_DENIED" &&
    error.diagnostic.correlation_id === correlationId &&
    error.diagnostic.stage === "download";
}

function runningHubOutputRejected(correlationId: string): ProviderOperationError {
  return new ProviderOperationError({
    adapter: { id: "runninghub", version: "1.0.0" },
    code: "OUTPUT_REJECTED",
    correlation_id: correlationId,
    detail: "RunningHub output rejected",
    phase: "download",
    provider_id: "runninghub",
    retryable: false,
  });
}

export function createComfyUiWorkflowResultMaterializer(
  options: ComfyUiWorkflowResultMaterializerOptions,
): ComfyUiWorkflowResultMaterializer {
  const publish=createWorkflowArtifactPublication(options.artifactStore,options.artifactManifest);
  return Object.freeze({
    async materialize(
      input: Parameters<ComfyUiWorkflowResultMaterializer["materialize"]>[0],
      signal: AbortSignal,
    ) {
      if (!(signal instanceof AbortSignal) || signal.aborted) throw abortReason(signal);
      const taskId = generationTaskIdSchema.parse(input.task_id);
      const output = comfyUiOutputFileSchema.parse(input.output);
      const extension = extensionForMime(input.content_type, input.kind);
      const artifact = intendedArtifactSchema.parse({
        id: options.ids.nextArtifactId(),
        kind: input.kind,
        schema_version: 1,
        task_id: taskId,
      });
      const response = await options.transport.readView(output, signal);
      if (
        signal.aborted ||
        !(response.body instanceof Uint8Array) ||
        response.body.byteLength === 0 ||
        response.content_type !== input.content_type
      ) {
        throw signal.aborted
          ? abortReason(signal)
          : new TypeError("ComfyUI output response is invalid");
      }
      const bytes = new Uint8Array(response.body);
      const digest = createHash("sha256").update(bytes).digest("hex");
      const path = relativeArtifactPathSchema.parse(
        `workflow/${artifact.id}.${extension}`,
      );
      const record = artifactRecordSchema.parse(await options.artifactStore.put({
        bytes,
        kind: artifact.kind,
        path,
        task_id: taskId,
      }));
      if (
        record.kind !== artifact.kind ||
        record.path !== path ||
        record.sha256 !== digest ||
        record.size !== bytes.byteLength ||
        record.task_id !== taskId
      ) throw new TypeError("ComfyUI artifact publication is invalid");
      const published=artifactRefSchema.parse({ ...artifact, digest });
      await publish?.(published,path,signal,record);
      return published;
    },
  });
}

type WorkflowArtifactReadStore=Pick<ArtifactStore,"list"|"get"|"getVerified">;

/** A raw workflow output is bound only to its exact current native publication. */
function createWorkflowArtifactPublication(
  store:Partial<WorkflowArtifactReadStore>|undefined,
  manifest:Pick<StandardArtifactManifestRegistry,"bind">|undefined,
){
  if(manifest===undefined)return undefined;
  if(!store||typeof store.list!=="function"||typeof store.get!=="function"||
    store.getVerified!==undefined&&typeof store.getVerified!=="function"||
    !manifest||typeof manifest.bind!=="function")throw new TypeError("Workflow artifact publication dependencies are invalid");
  const list=store.list,get=store.get,getVerified=store.getVerified,bind=manifest.bind;
  return async(artifact:ArtifactRef,path:string,signal:AbortSignal,expected?:ArtifactRecord)=>{
    if(signal.aborted)throw abortReason(signal);
    const records=(await list.call(store,artifact.task_id)).map(record=>artifactRecordSchema.parse(record));
    if(signal.aborted)throw abortReason(signal);
    const matches=records.filter(record=>record.path===path),record=matches[0];
    if(matches.length!==1||!record||record.task_id!==artifact.task_id||record.kind!==artifact.kind||
      record.sha256!==artifact.digest||record.size<=0||record.size>(artifact.kind==="audio"?MAX_SPEECH_AUDIO_BYTES:mediaLimits.downloadBytes)||
      expected!==undefined&&JSON.stringify(record)!==JSON.stringify(expected))throw new TypeError("Workflow artifact publication is invalid");
    const bytes=getVerified?await getVerified.call(store,record):await get.call(store,artifact.task_id,record.path);
    if(signal.aborted)throw abortReason(signal);
    if(!(bytes instanceof Uint8Array)||bytes.byteLength!==record.size||
      createHash("sha256").update(bytes).digest("hex")!==artifact.digest)throw new TypeError("Workflow artifact publication is invalid");
    bind.call(manifest,artifact,record);
  };
}

export function createUtilityWorkflowResourceResolver(
  store: UtilityTaskResourceStorePort,
): WorkflowResourceResolver {
  return Object.freeze({
    async resolve(
      input: Parameters<WorkflowResourceResolver["resolve"]>[0],
      signal: AbortSignal,
    ): Promise<ResolvedWorkflowResource> {
      if (!(signal instanceof AbortSignal) || signal.aborted) throw abortReason(signal);
      const taskId = generationTaskIdSchema.parse(input.task_id);
      const reference = generationResourceRefSchema.parse(input.ref);
      if (reference.task_id !== taskId) throw new TypeError("Workflow resource is not owned by the requesting task");
      const resolution = await store.resolve(reference, signal);
      if (signal.aborted) throw abortReason(signal);
      const returned = generationResourceRefSchema.parse(resolution.reference);
      const contentType = parseMimeEssence(resolution.mediaType);
      if (
        returned.id !== reference.id ||
        returned.digest !== reference.digest ||
        returned.schema_version !== reference.schema_version ||
        returned.task_id !== taskId ||
        !(resolution.bytes instanceof Uint8Array) ||
        !Number.isSafeInteger(resolution.size) ||
        resolution.size < 0 ||
        resolution.size > MAX_WORKFLOW_RESOURCE_BYTES ||
        resolution.bytes.byteLength !== resolution.size ||
        !validFilename(resolution.displayName) ||
        contentType === undefined ||
        contentType !== resolution.mediaType
      ) {
        throw new TypeError("Workflow resource resolution is invalid");
      }
      const bytes = new Uint8Array(resolution.bytes);
      return Object.freeze({
        content_type: contentType,
        filename: resolution.displayName,
        size: bytes.byteLength,
        stream: (async function* () {
          if (signal.aborted) throw abortReason(signal);
          yield new Uint8Array(bytes);
        })(),
      });
    },
  });
}

function validFilename(value: string): boolean {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= 255 &&
    value !== "." &&
    value !== ".." &&
    !/[\\/\0]/u.test(value);
}

function parseMimeEssence(value: string): string | undefined {
  if (
    typeof value !== "string" ||
    value !== value.toLowerCase() ||
    !/^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/u.test(value)
  ) return undefined;
  return value;
}

function extensionForMime(
  contentType: string,
  kind: "audio" | "image" | "video",
): string {
  const values: Readonly<Record<string, readonly ["audio" | "image" | "video", string]>> = {
    "audio/flac": ["audio", "flac"],
    "audio/mpeg": ["audio", "mp3"],
    "audio/ogg": ["audio", "ogg"],
    "audio/wav": ["audio", "wav"],
    "image/gif": ["image", "gif"],
    "image/jpeg": ["image", "jpg"],
    "image/png": ["image", "png"],
    "image/webp": ["image", "webp"],
    "video/mp4": ["video", "mp4"],
    "video/webm": ["video", "webm"],
  };
  const value = values[contentType];
  if (value === undefined || value[0] !== kind) {
    throw new TypeError("Workflow output content type is invalid");
  }
  return value[1];
}

function assertArtifactMatchesOutput(
  artifact: ReturnType<typeof generationArtifactRefSchema.parse>,
  output: IntendedArtifact,
): void {
  if (
    artifact.id !== output.id ||
    artifact.kind !== output.kind ||
    artifact.schema_version !== output.schema_version ||
    artifact.task_id !== output.task_id
  ) throw new TypeError("Workflow artifact identity is invalid");
}

async function mediaSupervisor(
  resolveRuntime: () => Promise<VerifiedFfmpegRuntime>,
  context: DownloadImageDecodeContext,
): Promise<MediaProcessSupervisor> {
  const workspaceRoot = dirname(context.cwd);
  if (dirname(context.candidateRoot) !== workspaceRoot) {
    throw new TypeError("Provider output workspace correlation is invalid");
  }
  return new MediaProcessSupervisor({
    runtime: await resolveRuntime(),
    workspaceRoot,
  });
}

function abortReason(signal: AbortSignal): unknown {
  return signal instanceof AbortSignal && signal.reason !== undefined
    ? signal.reason
    : new DOMException("The operation was aborted", "AbortError");
}
