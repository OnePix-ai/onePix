import { partnerBody, partnerCanvasParameters, partnerForId, partnerMediaLimits } from "./partner-video.js";
import { acceptedStatus, requireAcceptedDownload, requireReady } from "../direct-media/accepted-download.js";
import { TemporaryVideoUploadError } from "../direct-media/temporary-video-upload-error.js";
import { safeDirectMediaMaterializationFailureKind } from "../direct-media/materialization.js";
import { happyWanLocalMedia, isValidVideoSourceCombination, videoGenerationMediaUrlSchema, videoSourceRolesForSelection } from "@onepix/domain";
import { supportsHappyWanLocalUpload, uploadHappyWanResource } from "./happywan-upload.js";
import { readReportedModelId } from "../core/reported-model.js";
import { createHash } from "node:crypto";
import { dashScopeVideoTerminalFailureClass, dashScopeVideoSubmitFailureClass, isDashScopeVideoSubmitRefusalBody } from "./video-terminal-failure.js";
import {
  modelDescriptorSchema,
  ProviderOperationError,
  safeProviderProfileV4Schema,
  videoGenerationRequestSchema,
  videoGenerationResultSchema,
  type ModelDescriptor,
  type ProviderConfigSnapshot,
  type ProviderFailure,
  type ProviderFailureCode,
  type ProviderFailurePhase,
  type SafeProviderProfileV4,
  type StrictJsonRecord,
  type VideoGenerationPort,
  type VideoGenerationRequest,
  type VideoGenerationResult,
} from "@onepix/model-ports";

import { canonicalProviderJson } from "../core/canonical-json.js";
import { createProviderFailure, temporaryVideoUploadOperationError } from "../core/failure.js";
import { ProviderConcurrencyRegistry, type ProviderSemaphoreClock } from "../core/semaphore.js";
import { verifyProviderConfigSnapshot } from "../core/snapshot.js";
import {
  DirectMediaMaterializationError,
  directMediaMaterializationRequestSchema,
  directMediaModelBindingMatchesModel,
  executeAsyncDirectMedia,
  verifyDirectMediaMaterializedResult,
  type AsyncDirectMediaFailureObservation,
  type AsyncDirectMediaFailureObservationInput,
  type AsyncDirectMediaPollResult,
  type AsyncDirectMediaRetry,
  type DirectMediaMaterializationRequest,
  type DirectMediaMaterializedResult,
  type DirectMediaModelBinding,
  type DirectMediaResourceResolver,
  type TemporaryVideoUpload,
  type DirectMediaResultMaterializer,
  type DirectMediaTaskBindingStore,
  type DirectMediaTaskRecovery,
} from "../direct-media/index.js";
import type { ProviderHttpResponse } from "../http/contracts.js";
import {
  MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES,
  MAX_PROVIDER_MEDIA_JSON_BODY_BYTES,
  type ProviderMediaHttpRequest,
  type ProviderMediaHttpTransport,
} from "../node/media-http-transport.js";
import { dashScopeVideoProtocol } from "./catalog.js";
import { assertHappyWanRequest, happyWanRequestParameters } from "./happywan.js";
import { isProviderModelAvailableForScope } from "@onepix/model-ports";
import { commonVideoCanvases } from "./production-capability.js";
import {
  dashScopeVideoAsyncAcceptedResponseSchema,
  dashScopeVideoAsyncPollResponseSchema,
  dashScopeVideoCancelResponseSchema,
  dashScopeVideoParameterValidator,
  parseDashScopeProviderJson,
} from "./schemas.js";
import { tokenPlanVideoParameterValidator } from
  "../token-plan/media-parameters.js";
import {
  parseTokenPlanVideoAcceptedResponse,
  parseTokenPlanVideoPollResponse,
} from "../token-plan/video-response.js";

const ADAPTER = { id: "dashscope-media", version: "1.0.0" } as const;
const CORE_ADAPTER = { id: "provider-core", version: "1.0.0" } as const;
const CORE_PROVIDER_ID = "provider-core";
const FALLBACK_CORRELATION_ID = "correlation_00000000000000000000000000";
const SUBMIT_PATH = "/api/v1/services/aigc/video-generation/video-synthesis";
const explicitSubmitRejectionStatuses=new Set([400,401,402,403,404,405,413,415,422,429]);
export interface DashScopeVideoSubmitRejection {
  readonly schema_version:1;readonly kind:"dashscope-video-submit-rejection";
  readonly http_status:number;readonly failure_class:ReturnType<typeof dashScopeVideoTerminalFailureClass>;
  readonly request_digest:string;readonly task_id:VideoGenerationRequest["task_id"];readonly profile_id:string;
  readonly provider_id:string;readonly model_id:string;readonly correlation_id:string;
  readonly adapter:ProviderFailure["adapter"];readonly code:ProviderFailureCode;readonly phase:"submit";readonly retryable:boolean;
}
const submitRejections=new WeakMap<ProviderOperationError,Readonly<DashScopeVideoSubmitRejection>>();
/** Only this adapter's received, pre-acceptance HTTP refusal creates evidence.
 * Serialized error text, another request, and reconstructed errors cannot. */
export function readDashScopeVideoSubmitRejection(error:unknown,request:unknown):Readonly<DashScopeVideoSubmitRejection>|undefined{
  if(!(error instanceof ProviderOperationError))return;
  const proof=submitRejections.get(error);if(!proof)return;
  try{
    const parsed=videoGenerationRequestSchema.parse(request);
    if(createHash("sha256").update(canonicalProviderJson(parsed)).digest("hex")===proof.request_digest)return proof;
  }catch{/* Untrusted input cannot provide submission evidence. */}
  return;
}
const MATERIALIZER_FAILURE_ALLOWLIST = new Set([
  "DOWNLOAD_FAILED:download:false",
  "DOWNLOAD_FAILED:download:true",
  "NETWORK_UNAVAILABLE:download:true",
  "OUTPUT_INVALID:download:false",
  "OUTPUT_REJECTED:download:false",
  "TIMEOUT:download:true",
  "UPSTREAM_UNAVAILABLE:download:true",
]);

type DashScopeVideoProtocol =
  | "token-plan-video-wan3"
  | "dashscope-video-partner"
  | "dashscope-video-wan3"
  | "dashscope-video-happywan"
  | "dashscope-video-edit"
  | "dashscope-video-legacy-first-frame"
  | "dashscope-video-reference"
  | "dashscope-video-text"
  | "dashscope-video-wan-media"
  | "token-plan-video-first-frame"
  | "token-plan-video-reference"
  | "token-plan-video-text";

type PreparedVideoInput = {
  readonly kind: VideoGenerationRequest["inputs"][number]["kind"] | NonNullable<VideoGenerationRequest["source_media"]>[number]["kind"];
  readonly url: string;
};

type DashScopeVideoBuilder = (
  modelId: string,
  prompt: string,
  inputs: readonly PreparedVideoInput[],
  parameters: StrictJsonRecord,
) => StrictJsonRecord;

type DashScopeVideoProviderResult = {
  readonly last_frame_url?: string;
  readonly reported_model_id?: string | undefined;
  readonly url: string;
};

export interface DashScopeVideoHttpTransport {
  request(
    input: Omit<ProviderMediaHttpRequest, "multipart">,
    signal: AbortSignal,
  ): Promise<ProviderHttpResponse>;
}

export interface DashScopeVideoAdapterDependencies {
  readonly clock: ProviderSemaphoreClock;
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly control: DashScopeVideoHttpTransport;
  readonly materializer: DirectMediaResultMaterializer;
  readonly media: ProviderMediaHttpTransport;
  readonly observe_failure: (
    input: AsyncDirectMediaFailureObservationInput,
  ) => Promise<AsyncDirectMediaFailureObservation>;
  readonly poll_interval_ms: number;
  readonly recovery?: DirectMediaTaskRecovery;
  readonly recovery_cancel_mode?: "local-only";
  readonly uploadTemporaryVideo?: TemporaryVideoUpload;
  readonly resources: DirectMediaResourceResolver;
  readonly sleeper: AsyncDirectMediaRetry["sleeper"];
  readonly snapshot: ProviderConfigSnapshot;
  readonly store: DirectMediaTaskBindingStore;
}

export class DashScopeVideoAdapter implements VideoGenerationPort {
  readonly #binding: DirectMediaModelBinding;
  readonly #dependencies: DashScopeVideoAdapterDependencies;
  readonly #model: ModelDescriptor;
  readonly #profile: SafeProviderProfileV4;
  readonly #snapshot: ProviderConfigSnapshot;

  constructor(
    profile: SafeProviderProfileV4,
    model: ModelDescriptor,
    binding: DirectMediaModelBinding,
    dependencies: DashScopeVideoAdapterDependencies,
  ) {
    try {
      this.#profile = safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
      this.#model = modelDescriptorSchema.parse(model) as ModelDescriptor;
      this.#binding = binding;
      this.#dependencies = dependencies;
      this.#snapshot = verifyProviderConfigSnapshot(dependencies.snapshot);
      this.#assertConfiguration();
    } catch {
      throw new TypeError("DashScope Video adapter configuration is invalid");
    }
  }

  async inspectAccepted(signal: AbortSignal) {
    return acceptedStatus((await this.#readAccepted(signal)).poll);
  }

  async #readAccepted(signal: AbortSignal) {
    const { taskId, correlationId, externalTaskRef } = await requireAcceptedDownload(
      this.#dependencies, this.#binding, this.#profile, signal,
    );
    const deadline = this.#deadlineAtMs(correlationId);
    const poll = await this.#poll(externalTaskRef, correlationId, signal, deadline, "receipt");
    return { taskId, correlationId, poll, deadline };
  }

  async downloadAccepted(signal: AbortSignal) {
    const { taskId, correlationId, poll, deadline } = await this.#readAccepted(signal);
    const result = requireReady(poll);
    return this.#materializeResult(result, taskId, correlationId, signal, deadline, Boolean(result.last_frame_url));
  }

  async #materializeResult(
    result: DashScopeVideoProviderResult,
    taskId: VideoGenerationRequest["task_id"],
    correlationId: string,
    operationSignal: AbortSignal,
    deadlineAtMs: number,
    wantsFrame: boolean,
    expectedMime?: string,
  ) {
    if (wantsFrame && !result.last_frame_url) throw this.#failure("OUTPUT_INVALID", correlationId, "decode", false);
    const video = await this.#materializeAsset("video", result.url, taskId, correlationId, operationSignal, deadlineAtMs);
    if (video.kind !== "video" || (expectedMime && video.mime_type !== expectedMime)) {
      throw this.#failure("OUTPUT_INVALID", correlationId, "download", false);
    }
    const frame = wantsFrame && result.last_frame_url
      ? await this.#materializeAsset("image", result.last_frame_url, taskId, correlationId, operationSignal, deadlineAtMs)
      : undefined;
    if (frame && (frame.kind !== "image" || frame.mime_type !== "image/jpeg" || frame.width !== video.width || frame.height !== video.height || frame.artifact.id === video.artifact.id)) {
      throw this.#failure("OUTPUT_INVALID", correlationId, "download", false);
    }
    return { ...video, ...(frame && { last_frame: frame.artifact }), ...(result.reported_model_id && { reported_model_id: result.reported_model_id }) };
  }

  async generate(
    untrusted: VideoGenerationRequest,
    signal: AbortSignal,
  ): Promise<VideoGenerationResult> {
    const correlationId = safeCorrelationId(untrusted);
    let request: VideoGenerationRequest;
    let parameters: StrictJsonRecord;
    try {
      request = videoGenerationRequestSchema.parse(untrusted);
      this.#assertSelection(request);
      parameters = this.#parameters(request);
      this.#assertRequest(request, parameters);
    } catch {
      throw this.#failure("CONFIG_INVALID", correlationId, "configure", false);
    }
    if (signal.aborted) throw this.#failure("CANCELLED", request.correlation_id, "cancel", false);
    const deadlineAtMs = this.#deadlineAtMs(request.correlation_id);
    try {
      return await this.#dependencies.concurrency.run(
        `${this.#snapshot.snapshot_id}:${this.#profile.profile_id}:video`,
        this.#profile.limits.concurrency,
        { deadline_at_ms: deadlineAtMs, signal },
        () => this.#generate(request, parameters, signal, deadlineAtMs),
      );
    } catch (value) {
      throw this.#remapFailure(value, request.correlation_id);
    }
  }

  async #generate(
    request: VideoGenerationRequest,
    parameters: StrictJsonRecord,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<VideoGenerationResult> {
    const recovery = this.#dependencies.recovery;
    if (recovery !== undefined && !this.#recoveryMatches(recovery, request)) {
      throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
    }
    const submitBody = recovery === undefined
      ? await this.#requestBody(request, parameters, signal, deadlineAtMs)
      : undefined;
    const happyWan = this.#protocol() === "dashscope-video-happywan";
    const expectedMime = happyWan ? (parameters.output_format === "mov" ? "video/quicktime" : "video/mp4") : undefined;
    const wantsFrame = happyWan && parameters.return_last_frame === true;
    let submitRejection:Readonly<DashScopeVideoSubmitRejection>|undefined,submitFailure:ProviderFailure|undefined;
    const materialized = await executeAsyncDirectMedia<DashScopeVideoProviderResult>({
      // A local download or verification error is not a remote terminal failure.
      // Keep the original task reference so recovery can poll it without submitting again.
      ...(happyWan || this.#protocol() === "dashscope-video-partner" || this.#protocol() === "dashscope-video-wan3"
        ? { preserve_accepted_observation_failures: true as const } : {}),
      ...(recovery !== undefined && this.#dependencies.recovery_cancel_mode === "local-only" ? { local_cancel_only: true as const } : {}),
      execution: recovery === undefined ? {
        bind_input: (accepted) => ({
          credential_ref: this.#profile.credential_ref!,
          external_task_ref: accepted.external_task_ref,
          model: this.#model,
          profile: this.#profile,
          protocol: this.#binding.protocol,
          snapshot: this.#snapshot,
          task_id: request.task_id,
          request_digest: createHash("sha256").update(canonicalProviderJson(request)).digest("hex"),
        }),
        reservation_input: {
          credential_ref: this.#profile.credential_ref!,
          model: this.#model,
          profile: this.#profile,
          protocol: this.#binding.protocol,
          snapshot: this.#snapshot,
          task_id: request.task_id,
          request_digest: createHash("sha256").update(canonicalProviderJson(request)).digest("hex"),
        },
        kind: "new",
      } : {
        kind: "recovery",
        recovery,
      },
      failure_context: {
        adapter: this.#profile.adapter,
        correlation_id: request.correlation_id,
        model_id: this.#model.model_id,
        provider_id: this.#profile.provider_id,
      },
      materialize: (result, persisted, operationSignal) => this.#materializeResult(
        result, persisted.identity.task_id, request.correlation_id, operationSignal, deadlineAtMs, wantsFrame, expectedMime,
      ),
      observe_failure: this.#dependencies.observe_failure,
      poll_interval_ms: this.#dependencies.poll_interval_ms,
      protocol: {
        submit: async (operationSignal) => {
          if (submitBody === undefined) {
            throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
          }
          const response = await this.#request(
            this.#dependencies.media,
            this.#httpRequest({
              headers: { accept: "application/json", "x-dashscope-async": "enable",
                ...(submitBody.resolveOss && { "x-dashscope-ossresourceresolve": "enable" }) },
              json: submitBody.json,
              method: "POST",
              operation: "non-idempotent-submit",
              path: SUBMIT_PATH,
            }, deadlineAtMs, request.correlation_id),
            operationSignal,
            request.correlation_id,
            "submit",
          );
          try{this.#throwForStatus(response, request.correlation_id, "submit");}
          catch(error){
            if(error instanceof ProviderOperationError&&explicitSubmitRejectionStatuses.has(response.status)&&!operationSignal.aborted&&isDashScopeVideoSubmitRefusalBody(response.body)){
              submitFailure=error.failure;
              submitRejection=Object.freeze({schema_version:1,kind:"dashscope-video-submit-rejection",http_status:response.status,
                failure_class:dashScopeVideoSubmitFailureClass(response.body),request_digest:createHash("sha256").update(canonicalProviderJson(request)).digest("hex"),
                task_id:request.task_id,profile_id:this.#profile.profile_id,provider_id:this.#profile.provider_id,model_id:this.#model.model_id,
                correlation_id:request.correlation_id,adapter:Object.freeze({...error.failure.adapter}),code:error.failure.code,phase:"submit",retryable:error.failure.retryable});
            }
            throw error;
          }
          try {
            const parsed = this.#isTokenPlan()
              ? parseTokenPlanVideoAcceptedResponse(response.body)
              : dashScopeVideoAsyncAcceptedResponseSchema.parse(parseDashScopeProviderJson(response.body));
            return { external_task_ref: parsed.output.task_id };
          } catch {
            throw this.#failure("OUTPUT_INVALID", request.correlation_id, "decode", false);
          }
        },
        poll: async (externalTaskRef, operationSignal) => this.#poll(
          externalTaskRef,
          request.correlation_id,
          operationSignal,
          deadlineAtMs,
          parameters.watermark === true ? "watermarked" : "original",
        ),
        cancel: async (externalTaskRef, operationSignal) => this.#cancel(
          externalTaskRef,
          request.correlation_id,
          operationSignal,
          deadlineAtMs,
        ),
      },
      retry: {
        clock: this.#dependencies.clock,
        policy: this.#retryPolicy(deadlineAtMs),
        sleeper: this.#dependencies.sleeper,
      },
      store: this.#dependencies.store,
    }, signal).catch(error=>{
      // The async lifecycle normalizes errors; bind only its exact unchanged
      // refusal, never a timeout, cancellation or ambiguous submission result.
      if(submitRejection&&error instanceof ProviderOperationError&&!signal.aborted&&canonicalProviderJson(error.failure)===canonicalProviderJson(submitFailure))submitRejections.set(error,submitRejection);
      throw error;
    });

    if (materialized.kind !== "video" || (happyWan && (materialized.mime_type !== expectedMime || Boolean(materialized.last_frame) !== wantsFrame))) {
      throw this.#failure("OUTPUT_INVALID", request.correlation_id, "download", false);
    }
    return videoGenerationResultSchema.parse({
      adapter: this.#profile.adapter,
      artifact: materialized.artifact,
      ...(materialized.last_frame && { last_frame: materialized.last_frame }),
      ...(materialized.reported_model_id ? {reported_model_id: materialized.reported_model_id} : {}),
      diagnostics: [],
      duration_seconds: materialized.duration_seconds,
      height: materialized.height,
      mime_type: materialized.mime_type,
      task_id: materialized.task_id,
      width: materialized.width,
    });
  }

  async #poll(
    externalTaskRef: string,
    correlationId: string,
    signal: AbortSignal,
    deadlineAtMs: number,
    variant: "receipt" | "original" | "watermarked",
  ): Promise<AsyncDirectMediaPollResult<DashScopeVideoProviderResult>> {
    const response = await this.#request(
      this.#dependencies.control,
      this.#httpRequest({
        headers: { accept: "application/json" },
        method: "GET",
        operation: "read",
        path: `/api/v1/tasks/${encodeURIComponent(externalTaskRef)}`,
      }, deadlineAtMs, correlationId),
      signal,
      correlationId,
      "poll",
    );
    this.#throwForStatus(response, correlationId, "poll");
    try {
      const parsed = this.#isTokenPlan()
        ? parseTokenPlanVideoPollResponse(response.body)
        : dashScopeVideoAsyncPollResponseSchema.parse(parseDashScopeProviderJson(response.body));
      if (parsed.output.task_id !== externalTaskRef) throw new TypeError();
      switch (parsed.output.task_status) {
        case "PENDING": return { kind: "pending", status: "queued" };
        case "RUNNING": return { kind: "pending", status: "running" };
        case "SUCCEEDED": {
          // Kling returns the marked copy separately, only when requested.
          // A receipt-only recovery has no original request parameters.
          const family = partnerForId(this.#model.model_id)?.family;
          const marked = "watermark_video_url" in parsed.output ? parsed.output.watermark_video_url : undefined;
          const useMarked = (family === "kling3" || family === "kling4") &&
            (variant === "watermarked" || (variant === "receipt" && !!marked));
          const url = useMarked ? marked : parsed.output.video_url;
          if (typeof url !== "string" || !url.length || url.length > 8192) throw new TypeError();
          return { kind: "succeeded", result: {
            url,
            ...(typeof parsed.output.last_frame_url === "string" && { last_frame_url: parsed.output.last_frame_url }),
            reported_model_id: readReportedModelId(parsed.output.model) ?? readReportedModelId(parsed.model),
          } };
        }
        case "CANCELED": return { failure: this.#failureValue("CANCELLED", correlationId, "poll", false), kind: "failed" };
        case "UNKNOWN":
          if (variant === "receipt") throw new TypeError();
          return { failure: this.#failureValue("UPSTREAM_REJECTED", correlationId, "poll", false), kind: "failed" };
        case "FAILED": {
          const category = "failure_class" in parsed.output ? parsed.output.failure_class : dashScopeVideoTerminalFailureClass(parsed.output.code);
          return { failure: { ...this.#failureValue("UPSTREAM_REJECTED", correlationId, "poll", false), detail: `DASHSCOPE_VIDEO_TERMINAL_FAILURE:${category}` }, kind: "failed" };
        }
      }
    } catch (value) {
      if (value instanceof ProviderOperationError) throw value;
      throw this.#failure("OUTPUT_INVALID", correlationId, "decode", false);
    }
  }

  async #cancel(
    externalTaskRef: string,
    correlationId: string,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<"cancelled" | "unsafe"> {
    const response = await this.#request(
      this.#dependencies.control,
      this.#httpRequest({
        headers: { accept: "application/json" },
        method: "POST",
        operation: "non-idempotent-submit",
        path: `/api/v1/tasks/${encodeURIComponent(externalTaskRef)}/cancel`,
      }, deadlineAtMs, correlationId),
      signal,
      correlationId,
      "cancel",
    );
    if (response.status < 200 || response.status >= 300) return "unsafe";
    try {
      dashScopeVideoCancelResponseSchema.parse(parseDashScopeProviderJson(response.body));
      return "cancelled";
    } catch {
      return "unsafe";
    }
  }

  async #requestBody(
    request: VideoGenerationRequest,
    parameters: StrictJsonRecord,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<{ json: StrictJsonRecord; resolveOss: boolean }> {
    try {
      const buildJson = (dataUrls: readonly string[]) => this.#providerBody(request, parameters, dataUrls);
      const dataUrls = await prepareDashScopeVideoDataUrls({
        build_json: buildJson,
        clock: this.#dependencies.clock,
        deadline_at_ms: deadlineAtMs,
        inputs: request.source_media ?? request.inputs,
        ...((this.#protocol() === "dashscope-video-partner" || this.#protocol() === "dashscope-video-happywan" || this.#protocol() === "dashscope-video-wan3") &&
          supportsHappyWanLocalUpload(this.#profile.endpoint.origin) && {
          upload: (resource, active) => uploadHappyWanResource({
            request: this.#httpRequest({ method: "GET", path: "/api/v1/uploads", operation: "read", headers: { accept: "application/json" } }, deadlineAtMs, request.correlation_id),
            model: this.#model.model_id, resource, signal: active,
            send: (input, operationSignal) => this.#dependencies.media.request(input, operationSignal),
          }),
        }),
        modelId: this.#model.model_id,
        protocol: this.#protocol(),
        supportsVideoUrl: videoSourceRolesForSelection(request.selection).length > 0,
        ...(this.#dependencies.uploadTemporaryVideo && { uploadTemporaryVideo: this.#dependencies.uploadTemporaryVideo }),
        resources: this.#dependencies.resources,
        signal,
        task_id: request.task_id,
      });
      return { json: buildJson(dataUrls), resolveOss: dataUrls.some(url => url.startsWith("oss://")) };
    } catch (value) {
      if (value instanceof TemporaryVideoUploadError) throw temporaryVideoUploadOperationError(value, this.#model, request.correlation_id);
      if (value instanceof DashScopeVideoDataUrlStopError) {
        throw this.#failure(
          value.reason === "cancel" ? "CANCELLED" : "TIMEOUT",
          request.correlation_id,
          value.reason === "cancel" ? "cancel" : "connect",
          value.reason !== "cancel",
        );
      }
      throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
    }
  }

  #providerBody(
    request: VideoGenerationRequest,
    parameters: StrictJsonRecord,
    dataUrls: readonly string[],
  ): StrictJsonRecord {
    const media = request.source_media ?? request.inputs;
    if (dataUrls.length !== media.length) throw new TypeError();
    const inputs = media.map((entry, index) => ({ kind: entry.kind, url: dataUrls[index]! }));
    return builders[this.#protocol()](this.#model.model_id, request.prompt, inputs, parameters);
  }

  async #materializeAsset(
    kind: "image" | "video",
    url: string,
    taskId: VideoGenerationRequest["task_id"],
    correlationId: string,
    signal: AbortSignal,
    deadlineAtMs: number,
  ) {
    let materializationRequest: DirectMediaMaterializationRequest;
    try {
      materializationRequest = directMediaMaterializationRequestSchema.parse({
        expected_kind: kind,
        source: { kind: "url", url },
        task_id: taskId,
      });
    } catch {
      throw this.#failure("OUTPUT_INVALID", correlationId, "download", false);
    }

    let materialized: DirectMediaMaterializedResult;
    try {
      const { clock, materializer, sleeper } = this.#dependencies;
      const policy = this.#retryPolicy(deadlineAtMs);
      // Only retrieval failures occur before publication. Do not replay verification,
      // storage, the other asset (e.g. video for a failed last frame), or submission.
      for (let attempt = 1; ; attempt++) {
        if (signal.aborted) throw new TypeError();
        try {
          materialized = await materializer.materialize(materializationRequest, signal);
          break;
        } catch (error) {
          if (signal.aborted || attempt >= policy.max_attempts ||
              !(error instanceof DirectMediaMaterializationError) ||
              (error.kind !== "download-timeout" && error.kind !== "download-unavailable")) throw error;
          const delay = Math.min(policy.max_delay_ms, policy.initial_delay_ms * 2 ** (attempt - 1));
          if (clock.now() + delay >= deadlineAtMs) throw error;
          await sleeper.sleep(delay, signal);
          if (clock.now() >= deadlineAtMs) throw error;
        }
      }
      if (signal.aborted) throw new TypeError();
    } catch (value) {
      if (signal.aborted) {
        throw new ProviderOperationError({
          ...this.#failureValue("CANCELLED", correlationId, "cancel", false),
          retryable: true,
        });
      }
      throw this.#materializerFailure(value, correlationId);
    }

    try {
      return verifyDirectMediaMaterializedResult(materializationRequest, materialized);
    } catch {
      throw this.#failure("OUTPUT_INVALID", correlationId, "download", false);
    }
  }

  async #request(
    transport: DashScopeVideoHttpTransport,
    input: Omit<ProviderMediaHttpRequest, "multipart">,
    signal: AbortSignal,
    correlationId: string,
    phase: ProviderFailurePhase,
  ): Promise<ProviderHttpResponse> {
    try {
      return await transport.request(input, signal);
    } catch (value) {
      if (
        value instanceof ProviderOperationError &&
        value.failure.adapter.id === this.#profile.adapter.id
      ) throw value;
      if (signal.aborted) throw this.#failure("CANCELLED", correlationId, "cancel", false);
      if (value instanceof ProviderOperationError) {
        throw this.#failure(transportFailureCode(value.failure.code), correlationId, phase, value.failure.retryable);
      }
      throw this.#failure("UPSTREAM_UNAVAILABLE", correlationId, phase, true);
    }
  }

  #httpRequest(
    input: Pick<ProviderMediaHttpRequest, "headers" | "method" | "operation" | "path"> &
      Partial<Pick<ProviderMediaHttpRequest, "json">>,
    deadlineAtMs: number,
    correlationId: string,
  ): Omit<ProviderMediaHttpRequest, "multipart"> {
    return {
      credential: {
        credential_ref: this.#profile.credential_ref!,
        placements: [{ kind: "bearer" }],
        purpose: {
          authorization: "bearer",
          kind: "provider-http",
          profile_id: this.#profile.profile_id,
          provider_id: this.#profile.provider_id,
        },
      },
      deadline_at_ms: deadlineAtMs,
      headers: input.headers,
      ...(input.json === undefined ? {} : { json: input.json }),
      limits: this.#limits(deadlineAtMs, correlationId),
      method: input.method,
      operation: input.operation,
      origin: this.#profile.endpoint.origin,
      path: input.path,
      proxy: this.#profile.endpoint.proxy,
      redirectPolicy: "reject",
    };
  }

  #throwForStatus(response: ProviderHttpResponse, correlationId: string, phase: ProviderFailurePhase): void {
    if (response.status >= 200 && response.status < 300) return;
    const error=response.status===401?this.#failure("AUTHENTICATION_FAILED",correlationId,phase,false):
      response.status===403?this.#failure("PERMISSION_DENIED",correlationId,phase,false):
      response.status===429?this.#failure("RATE_LIMITED",correlationId,phase,true,retryAfter(response.headers["retry-after"])):
      response.status>=500&&response.status<600?this.#failure("UPSTREAM_UNAVAILABLE",correlationId,phase,true):this.#failure("UPSTREAM_REJECTED",correlationId,phase,false);
    if(phase==="submit"&&Number.isInteger(response.status)&&response.status>=400&&response.status<600)
      throw new ProviderOperationError({...error.failure,detail:`DASHSCOPE_VIDEO_SUBMIT_REJECTION:${response.status}:${dashScopeVideoSubmitFailureClass(response.body)}`});
    throw error;
  }

  #assertConfiguration(): void {
    const tokenPlan = this.#isTokenPlan();
    const expected = expectedProtocol(this.#model, tokenPlan);
    const expectedParameters = tokenPlan
      ? safeTokenPlanParameters(this.#model)
      : dashScopeVideoParameterValidator(this.#model.model_id, this.#model.parameter_schema);
    const exactIdentity = tokenPlan
      ? this.#profile.adapter.id === "aliyun-token-plan" &&
        this.#profile.adapter.version === "1.0.0" &&
        this.#profile.provider_id === "aliyun-token-plan" &&
        this.#profile.endpoint.origin ===
          "https://token-plan.cn-beijing.maas.aliyuncs.com"
      : this.#profile.adapter.id === ADAPTER.id &&
        this.#profile.adapter.version === ADAPTER.version &&
        this.#profile.provider_id === "dashscope";
    if (
      !exactIdentity ||
      !isProviderModelAvailableForScope(this.#profile, this.#model.model_id, "direct") ||
      this.#profile.endpoint.kind !== "https" ||
      this.#profile.credential_kind !== "bearer" ||
      this.#profile.credential_ref === undefined ||
      this.#model.adapter.id !== this.#profile.adapter.id ||
      this.#model.adapter.version !== this.#profile.adapter.version ||
      this.#model.provider_id !== this.#profile.provider_id ||
      this.#model.capabilities.length !== 1 ||
      this.#model.capabilities[0] !== "video" ||
      !this.#model.verified ||
      expected === undefined ||
      this.#model.version !== expected.version ||
      expectedParameters === undefined ||
      !directMediaModelBindingMatchesModel(
        this.#binding,
        this.#profile.profile_id,
        this.#model,
      ) ||
      this.#binding.protocol.capability !== "video" ||
      this.#binding.protocol.operation !==
        (tokenPlan ? "token-plan-video" : "dashscope-video") ||
      this.#binding.protocol.output_policy !== "dashscope-managed" ||
      this.#binding.protocol.protocol !== expected.protocol ||
      this.#binding.protocol.submission !== "async-task" ||
      !this.#binding.protocol.supports_cancel ||
      canonicalProviderJson(this.#binding.protocol.input_roles) !== canonicalProviderJson(expected.inputRoles) ||
      canonicalProviderJson(this.#model.parameter_schema) !== canonicalProviderJson(expectedParameters.parameter_schema) ||
      canonicalProviderJson(this.#binding.parameters.parameter_schema) !== canonicalProviderJson(expectedParameters.parameter_schema) ||
      !snapshotContainsProfile(this.#snapshot, this.#profile) ||
      !this.#profile.models.some((entry) => canonicalProviderJson(entry) === canonicalProviderJson(this.#model)) ||
      !Number.isSafeInteger(this.#dependencies.poll_interval_ms) ||
      this.#dependencies.poll_interval_ms <= 0
    ) throw new TypeError();
  }

  #assertSelection(request: VideoGenerationRequest): void {
    if (
      request.selection.profile_id !== this.#profile.profile_id ||
      request.selection.provider_id !== this.#profile.provider_id ||
      request.selection.model_id !== this.#model.model_id
    ) throw new TypeError();
  }

  #assertRequest(request: VideoGenerationRequest, parameters: StrictJsonRecord): void {
    if (this.#protocol() === "dashscope-video-happywan") {
      assertHappyWanRequest(request, parameters);
      return;
    }
    const media = request.source_media ?? request.inputs;
    if (this.#protocol() === "dashscope-video-partner") {
      if (!isValidVideoSourceCombination(request.selection, media.map(item => item.kind), parameters)) throw new TypeError();
      return;
    }
    if (this.#protocol() === "dashscope-video-wan3") {
      // file/link are URL-only and deliberately not local resource binding roles.
      if ((!request.prompt.trim() && !media.length) ||
          !isValidVideoSourceCombination(request.selection, media.map(({kind}) => kind), parameters)) throw new TypeError();
      return;
    }
    if (request.prompt.length === 0 ||
      request.prompt.length > (this.#protocol() === "token-plan-video-wan3" ? 20_000 : 5_000)) throw new TypeError();
    if (media.some(({ kind }) =>
      kind === "file" || kind === "link" || !this.#binding.protocol.input_roles.includes(kind)
    )) throw new TypeError();
    const roles = media.map(entry => entry.kind);
    if (videoSourceRolesForSelection(request.selection).length) {
      if (!isValidVideoSourceCombination(request.selection, roles, parameters)) throw new TypeError();
    } else if (this.#model.model_id === "happyhorse-1.1-r2v") {
      if (roles.length < 1 || roles.length > 9 || roles.some(role => role !== "reference_image")) throw new TypeError();
    } else {
      assertOtherVideoInputs(this.#protocol(), roles);
    }
    if (
      (this.#protocol() === "dashscope-video-reference" ||
        this.#protocol() === "token-plan-video-reference") &&
      media.some((entry) => entry.kind === "reference_video") &&
      typeof parameters.duration === "number" &&
      parameters.duration > 10
    ) throw new TypeError();
  }

  #parameters(request: VideoGenerationRequest): StrictJsonRecord {
    const protocol = this.#protocol();
    let parameters = request.parameters;
    switch (protocol) {
      case "dashscope-video-happywan":
        return happyWanRequestParameters(request, this.#dependencies.recovery !== undefined, this.#binding.parameters);
      case "dashscope-video-partner":
        parameters = partnerCanvasParameters(request);
        break;
      case "dashscope-video-wan3": {
        const canvas = dashScopeGenerationCanvases.find(([width, height]) => request.width === width && request.height === height);
        if (canvas) parameters = {
          resolution: canvas[3],
          ...(!(request.source_media ?? request.inputs).length && { ratio: canvas[2] }),
          ...parameters,
        };
        break;
      }
      case "token-plan-video-text":
      case "token-plan-video-reference":
      case "token-plan-video-wan3":
        parameters = tokenPlanCanvasParameters(request);
        break;
      case "token-plan-video-first-frame":
        parameters = { ...parameters, resolution: parameters.resolution ?? (Math.min(request.width, request.height) <= 720 ? "720P" : "1080P") };
        break;
      case "dashscope-video-text":
      case "dashscope-video-reference":
      case "dashscope-video-wan-media":
      case "dashscope-video-legacy-first-frame":
        parameters = dashScopeGenerationCanvasParameters(request, protocol);
        break;
    }
    const parsed = this.#binding.parameters.parse(parameters);
    if (typeof parsed.duration !== "number" || !Number.isSafeInteger(parsed.duration) || typeof parsed.watermark !== "boolean") throw new TypeError();
    if (protocol === "dashscope-video-legacy-first-frame" && !["single", "multi"].includes(parsed.shot_type as string)) throw new TypeError();
    const minimum = request.minimum_duration_seconds;
    // Editing's duration trims the input clip. Recoveries poll the original job.
    if (protocol !== "dashscope-video-edit" && this.#dependencies.recovery === undefined && minimum !== undefined && parsed.duration < minimum) {
      if (request.parameters.duration !== undefined) throw new TypeError("Video duration cannot cover the requested source interval");
      return this.#binding.parameters.parse({ ...parsed, duration: Math.ceil(minimum) });
    }
    return parsed;
  }

  #protocol(): DashScopeVideoProtocol {
    return this.#binding.protocol.protocol as DashScopeVideoProtocol;
  }

  #isTokenPlan(): boolean {
    return this.#profile.adapter.id === "aliyun-token-plan";
  }

  #recoveryMatches(recovery: DirectMediaTaskRecovery, request: VideoGenerationRequest): boolean {
    return recovery.request_digest === createHash("sha256").update(canonicalProviderJson(request)).digest("hex") && recovery.identity.task_id === request.task_id &&
      recovery.identity.model_id === this.#model.model_id &&
      recovery.identity.model_version === this.#model.version &&
      recovery.identity.profile_id === this.#profile.profile_id &&
      recovery.identity.provider_id === this.#profile.provider_id &&
      recovery.identity.snapshot_id === this.#snapshot.snapshot_id &&
      recovery.identity.protocol_digest === this.#binding.protocol.digest &&
      recovery.protocol.digest === this.#binding.protocol.digest;
  }

  #retryPolicy(deadlineAtMs: number) {
    return {
      deadline_at_ms: deadlineAtMs,
      initial_delay_ms: this.#profile.limits.retry_base_delay_ms,
      max_attempts: this.#profile.limits.max_attempts,
      max_delay_ms: this.#profile.limits.retry_max_delay_ms,
    };
  }

  #limits(deadlineAtMs: number, correlationId: string) {
    const remainingMs = deadlineAtMs - this.#dependencies.clock.now();
    if (!Number.isSafeInteger(remainingMs) || remainingMs <= 0) throw this.#failure("TIMEOUT", correlationId, "connect", true);
    return {
      connect_timeout_ms: Math.min(this.#profile.limits.connect_timeout_ms, remainingMs),
      first_byte_timeout_ms: Math.min(this.#profile.limits.first_byte_timeout_ms, remainingMs),
      idle_timeout_ms: Math.min(this.#profile.limits.idle_timeout_ms, remainingMs),
      total_timeout_ms: remainingMs,
    };
  }

  #deadlineAtMs(correlationId: string): number {
    const value = this.#dependencies.clock.now() + this.#profile.limits.total_timeout_ms;
    if (!Number.isSafeInteger(value)) throw this.#failure("CONFIG_INVALID", correlationId, "configure", false);
    return value;
  }

  #failure(
    code: ProviderFailureCode,
    correlationId: string,
    phase: ProviderFailurePhase,
    retryable: boolean,
    retryAfterMs?: number,
  ): ProviderOperationError {
    return new ProviderOperationError(this.#failureValue(code, correlationId, phase, retryable, retryAfterMs));
  }

  #failureValue(
    code: ProviderFailureCode,
    correlationId: string,
    phase: ProviderFailurePhase,
    retryable: boolean,
    retryAfterMs?: number,
  ): ProviderFailure {
    return createProviderFailure({
      adapter: this.#profile.adapter,
      code,
      correlation_id: correlationId,
      detail: "DashScope video operation failed",
      model_id: this.#model.model_id,
      phase,
      provider_id: this.#profile.provider_id,
      retryable,
      ...(retryAfterMs === undefined ? {} : { retry_after_ms: retryAfterMs }),
    });
  }

  #materializerFailure(value: unknown, correlationId: string): ProviderOperationError {
    const kind = safeDirectMediaMaterializationFailureKind(value);
    if (kind !== undefined) {
      return new ProviderOperationError(createProviderFailure({
        ...this.#failureValue("DOWNLOAD_FAILED", correlationId, "download", false),
        detail: `DASHSCOPE_VIDEO_MATERIALIZATION_FAILED:${kind}`,
      }));
    }
    if (value instanceof ProviderOperationError) {
      const key = `${value.failure.code}:${value.failure.phase}:${String(value.failure.retryable)}`;
      if (MATERIALIZER_FAILURE_ALLOWLIST.has(key)) {
        return this.#failure(
          value.failure.code,
          correlationId,
          value.failure.phase,
          value.failure.retryable,
          value.failure.retry_after_ms,
        );
      }
    }
    return this.#failure("DOWNLOAD_FAILED", correlationId, "download", false);
  }

  #remapFailure(value: unknown, correlationId: string): ProviderOperationError {
    if (
      value instanceof ProviderOperationError &&
      value.failure.adapter.id === this.#profile.adapter.id &&
      value.failure.adapter.version === this.#profile.adapter.version
    ) return value;
    if (value instanceof ProviderOperationError && value.failure.adapter.id === CORE_ADAPTER.id && value.failure.provider_id === CORE_PROVIDER_ID) {
      const cancelled = value.failure.code === "CANCELLED";
      return this.#failure(cancelled ? "CANCELLED" : "TIMEOUT", correlationId, cancelled ? "cancel" : "connect", !cancelled);
    }
    return this.#failure("UPSTREAM_UNAVAILABLE", correlationId, "connect", true);
  }
}

function snapshotContainsProfile(snapshot: ProviderConfigSnapshot, profile: SafeProviderProfileV4): boolean {
  const matches = snapshot.profiles.filter((candidate) => candidate.profile_id === profile.profile_id);
  return matches.length === 1 && canonicalProviderJson(matches[0]) === canonicalProviderJson(profile);
}

function safeCorrelationId(value: unknown): string {
  const candidate = value !== null && typeof value === "object" ? (value as { correlation_id?: unknown }).correlation_id : undefined;
  return typeof candidate === "string" && /^correlation_[a-z0-9]{26}$/u.test(candidate) ? candidate : FALLBACK_CORRELATION_ID;
}

function retryAfter(value: string | undefined): number | undefined {
  if (value === undefined || !/^(?:0|[1-9][0-9]{0,14})$/u.test(value)) return undefined;
  const result = Number(value) * 1_000;
  return Number.isSafeInteger(result) ? result : undefined;
}

function transportFailureCode(code: ProviderFailureCode): ProviderFailureCode {
  switch (code) {
    case "AUTHENTICATION_FAILED":
    case "CANCELLED":
    case "CONFIG_INVALID":
    case "NETWORK_UNAVAILABLE":
    case "TIMEOUT":
    case "UPSTREAM_REJECTED": return code;
    default: return "UPSTREAM_UNAVAILABLE";
  }
}

function expectedProtocol(
  model: Pick<ModelDescriptor, "capabilities" | "input_modalities" | "model_id" | "version">,
  tokenPlan: boolean,
): {
  readonly inputRoles: readonly VideoGenerationRequest["inputs"][number]["kind"][];
  readonly protocol: DashScopeVideoProtocol;
  readonly version: string;
} | undefined {
  if (tokenPlan) {
    const authority = tokenPlanVideoParameterValidator(model);
    return { inputRoles: authority.input_roles, protocol: authority.protocol, version: model.version };
  }
  return dashScopeVideoProtocol(model.model_id);
}

const buildBailianVideo: DashScopeVideoBuilder = (modelId, prompt, inputs, parameters) => providerBody(modelId, {
  ...(prompt.trim() && { prompt }),
  ...(inputs.length > 0 && { media: inputs.map(({ kind, url }) => ({ type: kind, url })) }),
}, parameters);

const builders: Readonly<Record<DashScopeVideoProtocol, DashScopeVideoBuilder>> = Object.freeze({
  "dashscope-video-partner": partnerBody,
  "dashscope-video-happywan": buildBailianVideo,
  "dashscope-video-wan3": buildBailianVideo,
  "token-plan-video-wan3": (modelId,prompt,inputs,parameters)=>providerBody(modelId,{prompt,...(inputs.length?{media:inputs.map(({kind,url})=>({type:kind,url}))}:{})},parameters),
  "dashscope-video-edit": buildVideoEdit,
  "dashscope-video-legacy-first-frame": buildLegacyFirstFrame,
  "dashscope-video-reference": buildReferenceVideo,
  "dashscope-video-text": buildTextVideo,
  "dashscope-video-wan-media": buildWanMedia,
  "token-plan-video-first-frame": buildTokenPlanFirstFrame,
  "token-plan-video-reference": buildReferenceVideo,
  "token-plan-video-text": buildTokenPlanTextVideo,
});

function buildTokenPlanTextVideo(
  modelId: string,
  prompt: string,
  inputs: readonly PreparedVideoInput[],
  parameters: StrictJsonRecord,
): StrictJsonRecord {
  if (inputs.length !== 0) throw new TypeError();
  return providerBody(modelId, { prompt }, parameters);
}

function buildTextVideo(
  modelId: string,
  prompt: string,
  inputs: readonly PreparedVideoInput[],
  parameters: StrictJsonRecord,
): StrictJsonRecord {
  const audio = items(inputs, "reference_audio");
  if (inputs.length !== audio.length || audio.length > 1) throw new TypeError();
  return providerBody(modelId, {
    ...(audio.length === 0 ? {} : { audio_url: audio[0]!.url }),
    prompt,
  }, parameters);
}

function buildTokenPlanFirstFrame(
  modelId: string,
  prompt: string,
  inputs: readonly PreparedVideoInput[],
  parameters: StrictJsonRecord,
): StrictJsonRecord {
  const frame = exactlyOne(inputs, "first_frame");
  if (inputs.length !== 1) throw new TypeError();
  return providerBody(modelId, { media: [{ type: "first_frame", url: frame.url }], prompt }, parameters);
}

function buildLegacyFirstFrame(
  modelId: string,
  prompt: string,
  inputs: readonly PreparedVideoInput[],
  parameters: StrictJsonRecord,
): StrictJsonRecord {
  const frame = exactlyOne(inputs, "first_frame");
  if (inputs.length !== 1) throw new TypeError();
  const resolution = parameters.resolution;
  return providerBody(modelId, { img_url: frame.url, prompt }, {
    ...parameters,
    ...(typeof resolution === "string" ? { resolution: resolution.toUpperCase() } : {}),
  });
}

function buildWanMedia(
  modelId: string,
  prompt: string,
  inputs: readonly PreparedVideoInput[],
  parameters: StrictJsonRecord,
): StrictJsonRecord {
  const media = [
    ...items(inputs, "first_clip").map(({ url }) => ({ type: "first_clip", url })),
    ...items(inputs, "first_frame").map(({ url }) => ({ type: "first_frame", url })),
    ...items(inputs, "last_frame").map(({ url }) => ({ type: "last_frame", url })),
    ...items(inputs, "driving_audio").map(({ url }) => ({ type: "driving_audio", url })),
  ];
  return providerBody(modelId, { media, prompt }, parameters);
}

function buildReferenceVideo(
  modelId: string,
  prompt: string,
  inputs: readonly PreparedVideoInput[],
  parameters: StrictJsonRecord,
): StrictJsonRecord {
  const media: StrictJsonRecord[] = [];
  for (let index = 0; index < inputs.length; index += 1) {
    const reference = inputs[index]!;
    if (reference.kind === "first_frame") {
      media.push({ type: "first_frame", url: reference.url });
      continue;
    }
    if (reference.kind !== "reference_image" && reference.kind !== "reference_video") throw new TypeError();
    const voice = inputs[index + 1];
    const referenceVoice = voice?.kind === "reference_audio" ? voice.url : undefined;
    if (referenceVoice !== undefined) index += 1;
    media.push({
      ...(referenceVoice === undefined ? {} : { reference_voice: referenceVoice }),
      type: reference.kind,
      url: reference.url,
    });
  }
  return providerBody(modelId, { media, prompt }, parameters);
}

function buildVideoEdit(
  modelId: string,
  prompt: string,
  inputs: readonly PreparedVideoInput[],
  parameters: StrictJsonRecord,
): StrictJsonRecord {
  const media = [
    ...items(inputs, "first_clip").map(({ url }) => ({ type: "video", url })),
    ...items(inputs, "reference_image").map(({ url }) => ({ type: "reference_image", url })),
  ];
  return providerBody(modelId, { media, prompt }, parameters);
}

function providerBody(
  modelId: string,
  input: StrictJsonRecord,
  parameters: StrictJsonRecord,
): StrictJsonRecord {
  const { negative_prompt: negativePrompt, ...providerParameters } = parameters;
  if (negativePrompt !== undefined && typeof negativePrompt !== "string") throw new TypeError();
  return {
    input: negativePrompt === undefined ? input : { ...input, negative_prompt: negativePrompt },
    model: modelId,
    parameters: providerParameters,
  };
}

function items(
  inputs: readonly PreparedVideoInput[],
  kind: PreparedVideoInput["kind"],
): readonly PreparedVideoInput[] {
  return inputs.filter((entry) => entry.kind === kind);
}

function exactlyOne(inputs: readonly PreparedVideoInput[], kind: PreparedVideoInput["kind"]): PreparedVideoInput {
  const matches = items(inputs, kind);
  if (matches.length !== 1) throw new TypeError();
  return matches[0]!;
}

function assertOtherVideoInputs(protocol: DashScopeVideoProtocol, roles: readonly PreparedVideoInput["kind"][]): void {
  switch (protocol) {
    case "token-plan-video-text":
      if (roles.length !== 0) throw new TypeError();
      return;
    case "token-plan-video-first-frame":
    case "dashscope-video-legacy-first-frame":
      if (roles.length !== 1 || roles[0] !== "first_frame") throw new TypeError();
      return;
    case "token-plan-video-reference":
      if (roles.length < 1 || roles.length > 5 || roles.some(role => role !== "reference_image" && role !== "reference_video")) throw new TypeError();
      return;
    case "dashscope-video-text":
      if (roles.length > 1 || roles.some(role => role !== "reference_audio")) throw new TypeError();
      return;
    default:
      throw new TypeError("Unrecognized video input policy");
  }
}

interface PrepareDashScopeVideoDataUrlsInput {
  readonly modelId: string;
  readonly build_json: (dataUrls: readonly string[]) => StrictJsonRecord;
  readonly clock: ProviderSemaphoreClock;
  readonly deadline_at_ms: number;
  readonly inputs: VideoGenerationRequest["inputs"] | NonNullable<VideoGenerationRequest["source_media"]>;
  readonly supportsVideoUrl: boolean;
  readonly uploadTemporaryVideo?: TemporaryVideoUpload;
  readonly upload?: (resource: Awaited<ReturnType<DirectMediaResourceResolver["resolve"]>>, signal: AbortSignal) => Promise<string>;
  readonly protocol: DashScopeVideoProtocol;
  readonly resources: DirectMediaResourceResolver;
  readonly signal: AbortSignal;
  readonly task_id: VideoGenerationRequest["task_id"];
}

class DashScopeVideoDataUrlStopError extends Error {
  constructor(readonly reason: "cancel" | "timeout") {
    super("DashScope video data URL operation stopped");
  }
}

async function prepareDashScopeVideoDataUrls(
  input: PrepareDashScopeVideoDataUrlsInput,
): Promise<readonly string[]> {
  if (input.inputs.length === 0) {
    assertVideoJsonBudget(input.build_json([]));
    return Object.freeze([]);
  }
  const scope = createPreparationScope(input);
  const dataUrls = input.inputs.map(item => "url" in item ? item.url : "");
  type Resource = Awaited<ReturnType<DirectMediaResourceResolver["resolve"]>>;
  const inline: Array<{ index: number; role: PreparedVideoInput["kind"]; resource: Resource }> = [];
  const uploads: Array<{ index: number; resource: Resource; native: boolean }> = [];
  const partner = input.protocol === "dashscope-video-partner" ? partnerForId(input.modelId) : undefined;
  let partnerBytes = 0;
  const happyWan = input.protocol === "dashscope-video-happywan";
  const wan3 = input.protocol === "dashscope-video-wan3";
  try {
    let jsonBytes = Buffer.byteLength(canonicalProviderJson(input.build_json(dataUrls)));
    for (const [index, item] of input.inputs.entries()) {
      if ("url" in item) {
        if (!input.supportsVideoUrl) throw new TypeError("Unsupported media locator");
        continue;
      }
      const expectedKind = inputKind(item.kind);
      const hostedVideo = input.supportsVideoUrl && expectedKind === "video";
      // Wan 3.0 accepts Base64 for images only. Never send audio to the temporary video host.
      const hostedAudio = wan3 && expectedKind === "audio";
      if (hostedAudio && !input.upload) throw new TypeError("Wan3 reference audio requires a provider-readable URL");
      const resolve = hostedVideo
        ? input.resources.resolveVideoUpload ?? input.resources.resolveHappyWan ?? input.resources.resolve
        : partner || happyWan || wan3 ? input.resources.resolveHappyWan ?? input.resources.resolve : input.resources.resolve;
      const resource = await racePreparation(scope, () => resolve.call(input.resources, {
        expected_kind: expectedKind, resource: item.resource, task_id: input.task_id,
      }, scope.signal));
      // Partner APIs require locators even for small images. Validate every grant
      // before requesting a scoped upload policy or publishing any file.
      const limits = partner && partnerMediaLimits(partner, expectedKind);
      if (!validResolvedInput(input.protocol, item.kind, resource, hostedVideo, limits)) throw new TypeError();
      if (partner) {
        partnerBytes += resource.size;
        if (!input.upload || (partner.family === "vidu" && partnerBytes > 50 * 1024 ** 2)) throw new TypeError();
      }
      const dataUrlBytes = `data:${resource.content_type};base64,`.length + 4 * Math.ceil(resource.size / 3);
      const native = input.upload !== undefined && (!!partner || hostedVideo || hostedAudio || (happyWan || wan3) && (
        resource.size > 8 * 1024 * 1024 || jsonBytes + dataUrlBytes > MAX_PROVIDER_MEDIA_JSON_BODY_BYTES - 512 * 1024
      ));
      if (hostedVideo || native) {
        if (!native && !input.uploadTemporaryVideo) throw new TemporaryVideoUploadError("disabled");
        uploads.push({ index, resource, native });
        // The media locator schema permits up to 8192 characters. Both uploaders issue ASCII URLs.
        jsonBytes += 8192;
      } else {
        inline.push({ index, role: item.kind, resource });
        jsonBytes += dataUrlBytes;
      }
      if (jsonBytes > MAX_PROVIDER_MEDIA_JSON_BODY_BYTES) throw new TypeError("Media exceeds request size");
    }
    // Read and validate every inline grant, including measured Wan3 audio, before publishing any input.
    let referenceSamples = 0;
    for (const { index, role, resource } of inline) {
      const bytes = await readResolvedInput(resource, scope);
      if (input.protocol === "token-plan-video-wan3" && role === "reference_audio") {
        referenceSamples += wan3CanonicalReferenceSamples(bytes);
        if (referenceSamples > 15 * 48000) throw new TypeError("Wan3 reference audio exceeds fifteen measured seconds");
      }
      dataUrls[index] = `data:${resource.content_type};base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64")}`;
    }
    const temporary = uploads.filter(entry => !entry.native);
    if (temporary.length) {
      const sources = temporary.map(entry => entry.resource);
      const urls = await racePreparation(scope, () => input.uploadTemporaryVideo!(sources, scope.signal));
      if (!Array.isArray(urls) || urls.length !== sources.length) throw new TypeError("Temporary video upload count mismatch");
      for (const [position, entry] of temporary.entries()) {
        const url = videoGenerationMediaUrlSchema.parse(urls[position]);
        if (!url.startsWith("https://")) throw new TypeError("Invalid hosted video URL");
        dataUrls[entry.index] = url;
      }
    }
    for (const { index, resource, native } of uploads) {
      if (native) dataUrls[index] = await racePreparation(scope, () => input.upload!(resource, scope.signal));
    }
    assertVideoJsonBudget(input.build_json(dataUrls));
    return Object.freeze(dataUrls);
  } finally {
    scope.cleanup();
  }
}

function inputKind(kind: PreparedVideoInput["kind"]): "audio" | "image" | "video" {
  if (kind === "driving_audio" || kind === "reference_audio") return "audio";
  if (kind === "first_clip" || kind === "reference_video") return "video";
  return "image";
}

function validResolvedInput(
  protocol: DashScopeVideoProtocol,
  role: PreparedVideoInput["kind"],
  resolved: Awaited<ReturnType<DirectMediaResourceResolver["resolve"]>>,
  hostedVideo: boolean,
  partnerLimits?: ReturnType<typeof partnerMediaLimits>,
): boolean {
  const constraints = partnerLimits ?? (hostedVideo && protocol !== "dashscope-video-happywan"
    ? { maxBytes: 100 * 1024 * 1024, mimeTypes: WAN27_VIDEO_MIME_TYPES }
    : mediaConstraints(protocol, role));
  if (constraints === undefined) return false;
  return Number.isSafeInteger(resolved.size) &&
    resolved.size > 0 &&
    resolved.size <= (partnerLimits || hostedVideo || protocol === "dashscope-video-happywan" ? constraints.maxBytes : Math.min(MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES, constraints.maxBytes)) &&
    resolved.size === resolved.grant.byte_length &&
    resolved.content_type === resolved.grant.content_type &&
    resolved.filename === resolved.grant.filename &&
    constraints.mimeTypes.has(resolved.content_type);
}

const WAN27_IMAGE_MIME_TYPES = new Set(["image/bmp", "image/jpeg", "image/png", "image/webp"]);
const WAN27_AUDIO_MIME_TYPES = new Set(["audio/mpeg", "audio/wav", "audio/x-wav"]);
const WAN27_VIDEO_MIME_TYPES = new Set(["video/mp4", "video/quicktime"]);
const LEGACY_IMAGE_MIME_TYPES = new Set(["image/gif", "image/jpeg", "image/png", "image/webp"]);
const T2V_AUDIO_MAX_BYTES = 15 * 1024 * 1024;

function mediaConstraints(
  protocol: DashScopeVideoProtocol,
  role: PreparedVideoInput["kind"],
): { readonly maxBytes: number; readonly mimeTypes: ReadonlySet<string> } | undefined {
  if (protocol === "dashscope-video-happywan") {
    const kind = inputKind(role);
    if (role === "first_clip" || role === "driving_audio") return undefined;
    return { maxBytes: happyWanLocalMedia[kind].maxBytes, mimeTypes:new Set(happyWanLocalMedia[kind].mediaTypes as readonly string[]) };
  }
  if (protocol === "dashscope-video-wan3") {
    if (role === "reference_audio") return { maxBytes: T2V_AUDIO_MAX_BYTES, mimeTypes: WAN27_AUDIO_MIME_TYPES };
    if (["first_frame", "last_frame", "reference_image"].includes(role)) return { maxBytes: 20 * 1024 * 1024, mimeTypes: WAN27_IMAGE_MIME_TYPES };
    return undefined;
  }
  if(protocol==="token-plan-video-wan3"){
    // Inline reference audio is measured from the canonical WAV payload.
    if(role==="reference_audio")return{maxBytes:15*1024*1024,mimeTypes:new Set(["audio/wav","audio/x-wav"])};
    if(["first_frame","last_frame","reference_image"].includes(role))return{maxBytes:MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES,mimeTypes:WAN27_IMAGE_MIME_TYPES};
    return undefined;
  }
  if (protocol === "token-plan-video-first-frame") {
    return role === "first_frame"
      ? { maxBytes: MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES, mimeTypes: WAN27_IMAGE_MIME_TYPES }
      : undefined;
  }
  if (protocol === "token-plan-video-reference") {
    if (role === "reference_image") {
      return { maxBytes: MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES, mimeTypes: WAN27_IMAGE_MIME_TYPES };
    }
    return role === "reference_video"
      ? { maxBytes: MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES, mimeTypes: WAN27_VIDEO_MIME_TYPES }
      : undefined;
  }
  if (protocol === "token-plan-video-text") return undefined;
  if (protocol === "dashscope-video-text") {
    return role === "reference_audio"
      ? { maxBytes: T2V_AUDIO_MAX_BYTES, mimeTypes: WAN27_AUDIO_MIME_TYPES }
      : undefined;
  }
  if (protocol === "dashscope-video-legacy-first-frame") {
    return role === "first_frame"
      ? { maxBytes: MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES, mimeTypes: LEGACY_IMAGE_MIME_TYPES }
      : undefined;
  }
  if (protocol === "dashscope-video-wan-media") {
    if (role === "first_frame" || role === "last_frame") {
      return { maxBytes: MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES, mimeTypes: WAN27_IMAGE_MIME_TYPES };
    }
    if (role === "first_clip") {
      return { maxBytes: MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES, mimeTypes: WAN27_VIDEO_MIME_TYPES };
    }
    return role === "driving_audio"
      ? { maxBytes: MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES, mimeTypes: WAN27_AUDIO_MIME_TYPES }
      : undefined;
  }
  if (protocol === "dashscope-video-reference") {
    if (role === "first_frame" || role === "reference_image") {
      return { maxBytes: MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES, mimeTypes: WAN27_IMAGE_MIME_TYPES };
    }
    if (role === "reference_video") {
      return { maxBytes: MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES, mimeTypes: WAN27_VIDEO_MIME_TYPES };
    }
    return role === "reference_audio"
      ? { maxBytes: MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES, mimeTypes: WAN27_AUDIO_MIME_TYPES }
      : undefined;
  }
  if (role === "reference_image") {
    return { maxBytes: MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES, mimeTypes: WAN27_IMAGE_MIME_TYPES };
  }
  return role === "first_clip"
    ? { maxBytes: MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES, mimeTypes: WAN27_VIDEO_MIME_TYPES }
    : undefined;
}

const dashScopeGenerationCanvases = [
  ...commonVideoCanvases,
  [1440, 1440, "1:1", "1080P"],
  [1648, 1248, "4:3", "1080P"],
  [1248, 1648, "3:4", "1080P"],
  [960, 960, "1:1", "720P"],
  [1104, 832, "4:3", "720P"],
  [832, 1104, "3:4", "720P"],
] as const;

function dashScopeGenerationCanvasParameters(request: VideoGenerationRequest, protocol: DashScopeVideoProtocol): StrictJsonRecord {
  const canvas = dashScopeGenerationCanvases.find(([width, height]) => request.width === width && request.height === height);
  if (!canvas) return request.parameters;
  const [, , ratio, resolution] = canvas;
  const legacy = protocol === "dashscope-video-legacy-first-frame";
  return {
    ...request.parameters,
    resolution: request.parameters.resolution ?? (legacy ? resolution.toLowerCase() : resolution),
    ...(protocol === "dashscope-video-text" || protocol === "dashscope-video-reference"
      ? { ratio: request.parameters.ratio ?? ratio } : {}),
  };
}

function tokenPlanCanvasParameters(request: VideoGenerationRequest): StrictJsonRecord {
  if (request.source_media) return request.parameters;
  const canvas = commonVideoCanvases.find(([width, height]) => request.width === width && request.height === height);
  if (canvas === undefined) {
    // Other aspect ratios have model-specific pixel budgets rather than fixed short edges.
    if (request.parameters.ratio === undefined || request.parameters.resolution === undefined) {
      throw new TypeError("Token Plan video canvas requires an explicit ratio and resolution tier");
    }
    return request.parameters;
  }
  const [, , ratio, resolution] = canvas;
  if (
    (request.parameters.ratio !== undefined && request.parameters.ratio !== ratio) ||
    (request.parameters.resolution !== undefined && request.parameters.resolution !== resolution)
  ) throw new TypeError("Token Plan video parameters conflict with the requested canvas");
  return { ...request.parameters, ratio, resolution };
}

function safeTokenPlanParameters(model: ModelDescriptor) {
  try {
    return tokenPlanVideoParameterValidator(model).parameters;
  } catch {
    return undefined;
  }
}

async function readResolvedInput(
  resolved: Awaited<ReturnType<DirectMediaResourceResolver["resolve"]>>,
  scope: ReturnType<typeof createPreparationScope>,
): Promise<Uint8Array> {
  const iterable = await racePreparation(scope, () => resolved.grant.open(scope.signal));
  const iterator = iterable[Symbol.asyncIterator]();
  const bytes = new Uint8Array(resolved.size);
  let offset = 0;
  let finished = false;
  try {
    for (;;) {
      const next = await racePreparation(scope, () => iterator.next());
      if (next.done) {
        finished = true;
        break;
      }
      if (!(next.value instanceof Uint8Array) || next.value.byteLength > bytes.length - offset) throw new TypeError();
      bytes.set(next.value, offset);
      offset += next.value.byteLength;
    }
    if (offset !== bytes.length) throw new TypeError();
    return bytes;
  } finally {
    if (!finished && iterator.return) void Promise.resolve().then(() => iterator.return!()).catch(() => {});
  }
}

function assertVideoJsonBudget(value: StrictJsonRecord): void {
  if (new TextEncoder().encode(canonicalProviderJson(value)).byteLength > MAX_PROVIDER_MEDIA_JSON_BODY_BYTES) throw new TypeError();
}

function createPreparationScope(input: PrepareDashScopeVideoDataUrlsInput): {
  cleanup(): void;
  readonly signal: AbortSignal;
  readonly stop: Promise<never>;
} {
  const controller = new AbortController();
  let rejectStop!: (reason: DashScopeVideoDataUrlStopError) => void;
  const stop = new Promise<never>((_resolve, reject) => { rejectStop = reject; });
  void stop.catch(() => undefined);
  let stopped = false;
  const finish = (reason: "cancel" | "timeout") => {
    if (stopped) return;
    stopped = true;
    controller.abort();
    rejectStop(new DashScopeVideoDataUrlStopError(reason));
  };
  const abort = () => finish("cancel");
  input.signal.addEventListener("abort", abort, { once: true });
  const remaining = input.deadline_at_ms - input.clock.now();
  if (!Number.isSafeInteger(remaining) || remaining <= 0) finish("timeout");
  let timer: unknown;
  if (!stopped) timer = input.clock.setTimeout(() => finish("timeout"), remaining);
  if (input.signal.aborted) abort();
  return {
    signal: controller.signal,
    stop,
    cleanup() {
      input.signal.removeEventListener("abort", abort);
      if (timer !== undefined) input.clock.clearTimeout(timer);
    },
  };
}

function racePreparation<T>(
  scope: ReturnType<typeof createPreparationScope>,
  operation: () => T | Promise<T>,
): Promise<T> {
  return Promise.race([scope.stop, Promise.resolve().then(operation)]);
}

/** Parse a bounded canonical WAV before spending; compressed input duration must be measured upstream. */
function wan3CanonicalReferenceSamples(bytes:Uint8Array):number{
 const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),tag=(at:number)=>String.fromCharCode(...bytes.subarray(at,at+4));
 if(bytes.length<44||tag(0)!=="RIFF"||tag(8)!=="WAVE"||view.getUint32(4,true)+8!==bytes.length)throw new TypeError("Wan3 canonical reference audio required");
 let at=12,format=false,samples=0;
 while(at+8<=bytes.length){
  const kind=tag(at),size=view.getUint32(at+4,true),start=at+8,end=start+size;
  if(end>bytes.length)throw new TypeError("Wan3 WAV range invalid");
  if(kind==="fmt "){
   if(format||size<16||view.getUint16(start,true)!==1||view.getUint16(start+2,true)!==1||view.getUint32(start+4,true)!==48000||view.getUint32(start+8,true)!==96000||view.getUint16(start+12,true)!==2||view.getUint16(start+14,true)!==16)throw new TypeError("Wan3 canonical PCM required");
   format=true;
  }else if(kind==="data"){
   if(samples||!size||size%2)throw new TypeError("Wan3 PCM data invalid");samples=size/2;
  }
  at=end+size%2;
 }
 if(at!==bytes.length||!format||!samples||samples>15*48000)throw new TypeError("Wan3 reference duration unavailable");
 return samples;
}
