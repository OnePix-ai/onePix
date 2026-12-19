import { TemporaryVideoUploadError } from "../direct-media/temporary-video-upload-error.js";
import { acceptedStatus, requireAcceptedDownload, requireReady } from "../direct-media/accepted-download.js";
import { readReportedModelId } from "../core/reported-model.js";
import { prepareDirectMediaDataUrls, DirectMediaDataUrlStopError } from "../direct-media/data-url.js";
import { createHash } from "node:crypto";
import { z } from "zod";
import { agentPlanDirectVideoCanvases, agentPlanVideoInputRoles, agentPlanVideoModelDefinition, agentPlanVideoParameterValidator } from "../ark-agent-plan/video-contracts.js";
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
  type DirectMediaResultMaterializer,
  type DirectMediaTaskBindingStore,
  type DirectMediaTaskRecovery,
  type TemporaryVideoUpload,
} from "../direct-media/index.js";
import type { ProviderHttpResponse } from "../http/contracts.js";
import {
  MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES,
  MAX_PROVIDER_MEDIA_JSON_BODY_BYTES,
  type ProviderMediaHttpRequest,
} from "../node/media-http-transport.js";
import {
  seedanceVideoAcceptedResponseSchema,
  seedanceVideoPollResponseSchema,
  seedanceVideoCancelResponseSchema,
  parseSeedanceProviderJson,
  seedanceVideoParameterValidator,
  seedanceVideoRequestSchema,
  seedanceMediaUrlSchema,
} from "./schemas.js";

const ADAPTER = { id: "volcengine-ark-media", version: "1.0.0" } as const;
const CORE_ADAPTER = { id: "provider-core", version: "1.0.0" } as const;
const CORE_PROVIDER_ID = "provider-core";
const FALLBACK_CORRELATION_ID = "correlation_00000000000000000000000000";
const MODEL_ID = "doubao-seedance-2-0-260128";
const MODEL_VERSION = "260128";
const PROTOCOL = "ark-video-v3-async";
const SUBMIT_PATH = "/api/v3/contents/generations/tasks";

export const arkVideoRateLimitReasonSchema = z.enum(["plan_quota", "account_quota", "daily_quota", "concurrency", "request_rate", "service_capacity", "usage_cap"]);
type ArkVideoLimitReason = z.infer<typeof arkVideoRateLimitReasonSchema>;
// Public Ark error codes. QuotaExceeded alone describes several different conditions.
const limitReasons = new Map<string, ArkVideoLimitReason>([
  ["QuotaExceeded.AgentPlanQuotaExceeded", "plan_quota"],
  ["AccountQuotaExceeded", "account_quota"],
  ["ModelAccountTpdRateLimitExceeded", "daily_quota"],
  ["ModelAccountConcurrentRequestsLimitExceeded", "concurrency"],
  ["InflightBatchsizeExceeded", "concurrency"],
  ["ModelAccountRpmRateLimitExceeded", "request_rate"],
  ["ModelAccountTpmRateLimitExceeded", "request_rate"],
  ["RateLimitExceeded.EndpointRPMExceeded", "request_rate"],
  ["RateLimitExceeded.EndpointTPMExceeded", "request_rate"],
  ["APIAccountRpmRateLimitExceeded", "request_rate"],
  ["AccountRateLimitExceeded", "request_rate"],
  ["RequestBurstTooFast", "request_rate"],
  ["ServerOverloaded", "service_capacity"],
  ["SetLimitExceeded", "usage_cap"],
]);
type ReceivedLimit = { readonly limit_reason?: ArkVideoLimitReason };
type SubmitRefusal = ReceivedLimit & { readonly failure: ProviderFailure };
type ArkVideoRateLimitRejection = {
  readonly schema_version: 1; readonly kind: "ark-video-submit-rejection"; readonly http_status: 429;
  readonly failure_class: "quota"; readonly retry_after_ms?: number; readonly request_digest: string; readonly task_id: VideoGenerationRequest["task_id"];
  readonly profile_id: string; readonly provider_id: string; readonly model_id: string; readonly correlation_id: string;
  readonly adapter: ProviderFailure["adapter"]; readonly code: "RATE_LIMITED"; readonly phase: "submit"; readonly retryable: true;
} & ReceivedLimit;
const submitRejections = new WeakMap<ProviderOperationError, Readonly<ArkVideoRateLimitRejection>>();
const taskResultFields = new Set(["data", "task", "job", "result", "output", "content"]);
const taskIdFields = new Set(["taskid", "jobid", "generationid", "externaltaskref"]);
const acceptedStates = new Set(["accepted", "submitted", "queued", "pending", "running", "in_progress", "processing", "succeeded", "completed"]);

function indicatesAcceptedVideo(value: unknown, taskEnvelope: boolean): boolean {
  if (value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(entry => indicatesAcceptedVideo(entry, taskEnvelope));
  return Object.entries(value).some(([key, child]) => {
    const field = key.toLowerCase().replace(/[_-]/gu, "");
    if (typeof child === "string" && child.trim()) {
      if (taskIdFields.has(field) || field === "id" && (taskEnvelope || child.startsWith("cgt-"))) return true;
      if (field === "videourl" || field === "taskstatus" || field === "status" && acceptedStates.has(child.toLowerCase())) return true;
    }
    if (child === true && ["accepted", "success", "succeeded"].includes(field)) return true;
    return indicatesAcceptedVideo(child, taskResultFields.has(field));
  });
}

function readSubmitLimit(response: ProviderHttpResponse): ReceivedLimit | undefined {
  if (response.status !== 429) return;
  if (response.body.every(byte => byte === 32 || byte === 9 || byte === 10 || byte === 13)) return {};
  try {
    const body = parseSeedanceProviderJson(response.body);
    if (indicatesAcceptedVideo(body, true)) return;
    const error = body && typeof body === "object" && "error" in body ? body.error : undefined;
    const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
    const reason = typeof code === "string" ? limitReasons.get(code) : undefined;
    return reason ? {limit_reason: reason} : {};
  } catch { return; }
}

export function readArkVideoRateLimitRejection(error: unknown, original: unknown): Readonly<ArkVideoRateLimitRejection> | undefined {
  if (!(error instanceof ProviderOperationError)) return;
  const proof = submitRejections.get(error);
  if (!proof) return;
  const request = videoGenerationRequestSchema.safeParse(original);
  if (request.success && createHash("sha256").update(canonicalProviderJson(request.data)).digest("hex") === proof.request_digest) return proof;
}

type PreparedVideoInput = {
  readonly kind: VideoGenerationRequest["inputs"][number]["kind"];
  readonly url: string;
};

type SeedanceVideoProviderResult = {
  readonly reported_model_id?: string | undefined;
  readonly url: string;
};

export interface SeedanceVideoHttpTransport {
  request(
    input: Omit<ProviderMediaHttpRequest, "multipart">,
    signal: AbortSignal,
  ): Promise<ProviderHttpResponse>;
}

export interface SeedanceVideoAdapterDependencies {
  readonly clock: ProviderSemaphoreClock;
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly materializer: DirectMediaResultMaterializer;
  readonly media: SeedanceVideoHttpTransport;
  readonly observe_failure: (
    input: AsyncDirectMediaFailureObservationInput,
  ) => Promise<AsyncDirectMediaFailureObservation>;
  readonly poll_interval_ms: number;
  readonly recovery?: DirectMediaTaskRecovery;
  readonly recovery_cancel_mode?: "local-only";
  readonly recoverable_fresh_submission?: true;
  readonly uploadTemporaryVideo?: TemporaryVideoUpload | undefined;
  readonly resources: DirectMediaResourceResolver;
  readonly sleeper: AsyncDirectMediaRetry["sleeper"];
  readonly snapshot: ProviderConfigSnapshot;
  readonly store: DirectMediaTaskBindingStore;
}

export class SeedanceVideoAdapter implements VideoGenerationPort {
  readonly #binding: DirectMediaModelBinding;
  readonly #plan: boolean;
  readonly #dependencies: SeedanceVideoAdapterDependencies;
  readonly #model: ModelDescriptor;
  readonly #profile: SafeProviderProfileV4;
  readonly #snapshot: ProviderConfigSnapshot;

  constructor(
    profile: SafeProviderProfileV4,
    model: ModelDescriptor,
    binding: DirectMediaModelBinding,
    dependencies: SeedanceVideoAdapterDependencies,
  ) {
    try {
      this.#profile = safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
      this.#model = modelDescriptorSchema.parse(model) as ModelDescriptor;
      this.#binding = binding;
      this.#plan = this.#profile.provider_id === "volcengine-agent-plan";
      this.#dependencies = dependencies;
      this.#snapshot = verifyProviderConfigSnapshot(dependencies.snapshot);
      this.#assertConfiguration();
    } catch {
      throw new TypeError("Seedance Video adapter configuration is invalid");
    }
  }

  async inspectAccepted(signal: AbortSignal) {
    return acceptedStatus((await this.#readAccepted(signal)).poll);
  }

  async #readAccepted(signal: AbortSignal) {
    const {taskId, correlationId, externalTaskRef} = await requireAcceptedDownload(
      this.#dependencies, this.#binding, this.#profile, signal,
    );
    const poll = await this.#poll(
      externalTaskRef, correlationId, signal, this.#deadlineAtMs(correlationId), {count: 0, limit: 1},
    );
    return { taskId, correlationId, poll };
  }

  async downloadAccepted(signal: AbortSignal): Promise<DirectMediaMaterializedResult> {
    const { taskId, correlationId, poll } = await this.#readAccepted(signal);
    const result = requireReady(poll);
    return this.#materializeProviderResult(result, taskId, correlationId, signal);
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
      this.#assertRequest(request);
    } catch {
      throw this.#failure("CONFIG_INVALID", correlationId, "configure", false);
    }
    if (signal.aborted) throw this.#failure("CANCELLED", request.correlation_id, "cancel", false);
    const deadlineAtMs = this.#deadlineAtMs(request.correlation_id);
    let refusal: SubmitRefusal | undefined;
    try {
      return await this.#dependencies.concurrency.run(
        `${this.#snapshot.snapshot_id}:${this.#profile.profile_id}:video`,
        this.#profile.limits.concurrency,
        { deadline_at_ms: deadlineAtMs, signal },
        () => this.#generate(request, parameters, signal, deadlineAtMs, failure => { refusal = failure; }),
      );
    } catch (value) {
      const error = this.#remapFailure(value, request.correlation_id);
      if (refusal && !signal.aborted && canonicalProviderJson(refusal.failure) === canonicalProviderJson(error.failure)) {
        submitRejections.set(error, Object.freeze({
          schema_version: 1, kind: "ark-video-submit-rejection", http_status: 429, failure_class: "quota",
          request_digest: createHash("sha256").update(canonicalProviderJson(request)).digest("hex"),
          task_id: request.task_id, profile_id: request.selection.profile_id, provider_id: request.selection.provider_id, model_id: request.selection.model_id, correlation_id: request.correlation_id,
          ...(refusal.failure.retry_after_ms === undefined ? {} : {retry_after_ms:refusal.failure.retry_after_ms}),
          ...(refusal.limit_reason ? {limit_reason:refusal.limit_reason} : {}),
          adapter: Object.freeze({...error.failure.adapter}), code: "RATE_LIMITED", phase: "submit", retryable: true,
        }));
      }
      throw error;
    }
  }

  async #generate(
    request: VideoGenerationRequest,
    parameters: StrictJsonRecord,
    signal: AbortSignal,
    deadlineAtMs: number,
    receiveRefusal: (refusal: SubmitRefusal) => void,
  ): Promise<VideoGenerationResult> {
    const recovery = this.#dependencies.recovery;
    const recoverableFresh = this.#dependencies.recoverable_fresh_submission === true;
    if (recoverableFresh && (!this.#plan || this.#model.model_id !== "doubao-seedance-2.0" || recovery !== undefined ||
        request.inputs.length !== 1 || request.inputs[0]?.kind !== "reference_image")) {
      throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
    }
    const unknownPolls = {
      count: 0,
      limit: recovery === undefined ? this.#profile.limits.max_attempts : 1,
    };
    if (recovery !== undefined && !this.#recoveryMatches(recovery, request)) {
      throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
    }
    const submitBody = recovery === undefined
      ? await this.#requestBody(request, parameters, signal, deadlineAtMs)
      : undefined;
    const materialized = await executeAsyncDirectMedia<SeedanceVideoProviderResult>({
      execution: recovery === undefined ? {
        bind_input: (accepted) => ({
          request_digest: createHash("sha256").update(canonicalProviderJson(request)).digest("hex"),
          credential_ref: this.#profile.credential_ref!,
          external_task_ref: accepted.external_task_ref,
          model: this.#model,
          profile: this.#profile,
          protocol: this.#binding.protocol,
          snapshot: this.#snapshot,
          task_id: request.task_id,
        }),
        reservation_input: {
          request_digest: createHash("sha256").update(canonicalProviderJson(request)).digest("hex"),
          credential_ref: this.#profile.credential_ref!,
          model: this.#model,
          profile: this.#profile,
          protocol: this.#binding.protocol,
          snapshot: this.#snapshot,
          task_id: request.task_id,
        },
        kind: "new",
      } : {
        kind: "recovery",
        recovery,
      },
      ...(this.#dependencies.recovery_cancel_mode === "local-only" ? { local_cancel_only: true as const } : {}),
      ...(recoverableFresh ? { preserve_accepted_on_interrupt: true as const, preserve_accepted_observation_failures: true as const } : {}),
      failure_context: {
        adapter: this.#model.adapter,
        correlation_id: request.correlation_id,
        model_id: this.#model.model_id,
        provider_id: this.#profile.provider_id,
      },
      materialize: async (result, persisted, operationSignal) => this.#materializeProviderResult(
        result,
        persisted.identity.task_id,
        request.correlation_id,
        operationSignal,
      ),
      observe_failure: this.#dependencies.observe_failure,
      poll_interval_ms: this.#dependencies.poll_interval_ms,
      protocol: {
        submit: async (operationSignal) => {
          if (submitBody === undefined) {
            throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
          }
          const response = await this.#submitWithBackoff(submitBody, request.correlation_id, deadlineAtMs, operationSignal, receiveRefusal);
          this.#throwForStatus(response, request.correlation_id, "submit");
          try {
            const parsed = seedanceVideoAcceptedResponseSchema.parse(parseSeedanceProviderJson(response.body));
            return { external_task_ref: parsed.id };
          } catch {
            throw this.#failure("OUTPUT_INVALID", request.correlation_id, "decode", false);
          }
        },
        poll: async (externalTaskRef, operationSignal) => this.#poll(
          externalTaskRef,
          request.correlation_id,
          operationSignal,
          deadlineAtMs,
          unknownPolls,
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
    }, signal);

    if (materialized.kind !== "video") {
      throw this.#failure("OUTPUT_INVALID", request.correlation_id, "download", false);
    }
    return videoGenerationResultSchema.parse({
      adapter: this.#model.adapter,
      artifact: materialized.artifact,
      ...(materialized.reported_model_id ? {reported_model_id: materialized.reported_model_id} : {}),
      diagnostics: [],
      duration_seconds: materialized.duration_seconds,
      height: materialized.height,
      mime_type: materialized.mime_type,
      task_id: materialized.task_id,
      width: materialized.width,
    });
  }

  async #submitWithBackoff(body: StrictJsonRecord, correlationId: string, deadline: number, signal: AbortSignal, receiveRefusal: (refusal: SubmitRefusal) => void) {
    const policy = this.#retryPolicy(deadline);
    for (let attempt = 1; ; attempt++) {
      if (signal.aborted) throw this.#failure("CANCELLED", correlationId, "cancel", false);
      const response = await this.#request(this.#dependencies.media, this.#httpRequest({
        headers: {accept:"application/json"}, json: body, method: "POST", operation: "non-idempotent-submit", path: this.#submitPath(),
      }, deadline, correlationId), signal, correlationId, "submit");
      const limit = readSubmitLimit(response);
      if (!limit) return response;
      const retryAfterMs = retryAfter(response.headers["retry-after"]);
      const delay = Math.max(retryAfterMs ?? 0, Math.min(policy.max_delay_ms, policy.initial_delay_ms * 2 ** (attempt - 1)));
      if (attempt >= policy.max_attempts || delay >= deadline - this.#dependencies.clock.now()) {
        const error = new ProviderOperationError({
          ...this.#failureValue("RATE_LIMITED", correlationId, "submit", true, retryAfterMs),
          ...(limit.limit_reason ? {detail: `ARK_VIDEO_RATE_LIMIT:${limit.limit_reason}`} : {}),
        });
        receiveRefusal({failure: error.failure, ...limit});
        throw error;
      }
      await this.#dependencies.sleeper.sleep(delay, signal);
    }
  }

  async #poll(
    externalTaskRef: string,
    correlationId: string,
    signal: AbortSignal,
    deadlineAtMs: number,
    unknownPolls: { count: number; limit: number },
  ): Promise<AsyncDirectMediaPollResult<SeedanceVideoProviderResult>> {
    const response = await this.#request(
      this.#dependencies.media,
      this.#httpRequest({
        headers: { accept: "application/json" },
        method: "GET",
        operation: "read",
        path: `${this.#submitPath()}/${encodeURIComponent(externalTaskRef)}`,
      }, deadlineAtMs, correlationId),
      signal,
      correlationId,
      "poll",
    );
    this.#throwForStatus(response, correlationId, "poll");
    try {
      const parsed = seedanceVideoPollResponseSchema.parse(parseSeedanceProviderJson(response.body));
      if (parsed.id !== externalTaskRef) throw new TypeError();
      switch (parsed.status) {
        case "queued": return { kind: "pending", status: "queued" };
        case "running": return { kind: "pending", status: "running" };
        case "succeeded": {
          const url = "content" in parsed ? parsed.content?.video_url : undefined;
          if (url) return { kind: "succeeded", result: { url, reported_model_id: readReportedModelId(parsed.model) } };
          // Agent Plan may publish the job's terminal statistics before exposing its media.
          if (this.#plan) return {kind:"pending",status:"running"};
          throw new TypeError();
        }
        case "cancelled": return { failure: this.#failureValue("CANCELLED", correlationId, "poll", false), kind: "failed" };
        case "expired": return { failure: this.#failureValue("UPSTREAM_REJECTED", correlationId, "poll", false), kind: "failed" };
        case "failed": return { failure: this.#failureValue("UPSTREAM_REJECTED", correlationId, "poll", false), kind: "failed" };
        default:
          unknownPolls.count += 1;
          return unknownPolls.count < unknownPolls.limit
            ? { kind: "pending", status: "running" }
            : { failure: this.#failureValue("OUTPUT_INVALID", correlationId, "decode", false), kind: "failed" };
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
      this.#dependencies.media,
      this.#httpRequest({
        headers: { accept: "application/json" },
        method: "DELETE",
        operation: "non-idempotent-submit",
        path: `${this.#submitPath()}/${encodeURIComponent(externalTaskRef)}`,
      }, deadlineAtMs, correlationId),
      signal,
      correlationId,
      "cancel",
    );
    if (response.status < 200 || response.status >= 300) return "unsafe";
    if (this.#plan && response.status === 204 && response.body.byteLength === 0) return "cancelled";
    try {
      seedanceVideoCancelResponseSchema.parse(parseSeedanceProviderJson(response.body));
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
  ): Promise<StrictJsonRecord> {
    try {
      if (request.source_media || request.inputs.some(item => item.kind === "reference_video")) {
        return await prepareSeedanceSources({
          build_json: urls => this.#providerBody(request, parameters, urls),
          inputs: request.source_media ?? request.inputs, clock: this.#dependencies.clock, deadline_at_ms: deadlineAtMs,
          resources: this.#dependencies.resources, upload: this.#dependencies.uploadTemporaryVideo,
          signal, task_id: request.task_id,
        });
      }
      const buildJson = (dataUrls: readonly string[]) => this.#providerBody(request, parameters, this.#plan
        ? [...dataUrls, ...Array.from({ length: request.inputs.length - dataUrls.length }, () => "")]
        : dataUrls);
      const prepare = this.#plan ? prepareDirectMediaDataUrls : prepareSeedanceVideoDataUrls;
      const dataUrls = await prepare({
        build_json: buildJson,
        clock: this.#dependencies.clock,
        deadline_at_ms: deadlineAtMs,
        inputs: request.inputs.map((entry) => ({ ...entry, expected_kind: inputKind(entry.kind) })),
        resources: this.#dependencies.resources,
        signal,
        task_id: request.task_id,
      });
      return buildJson(dataUrls);
    } catch (value) {
      if (value instanceof TemporaryVideoUploadError) throw temporaryVideoUploadOperationError(value, this.#model, request.correlation_id);
      if (value instanceof SeedanceVideoDataUrlStopError || value instanceof DirectMediaDataUrlStopError) {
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
    const content: StrictJsonRecord[] = [{ text: request.prompt, type: "text" }];
    for (const entry of inputs) {
      const type = entry.kind === "reference_video" ? "video_url" : entry.kind === "reference_audio" ? "audio_url" : "image_url";
      content.push({ [type]: { url: entry.url }, role: entry.kind, type });
    }
    if (this.#plan) {
      const { web_search: webSearch, ...wireParameters } = parameters;
      return { ...wireParameters, content, model: this.#model.model_id, ...(webSearch === true ? { tools: [{type:"web_search"}] } : {}) };
    }
    const body = {
      content,
      ...(parameters.frames === undefined ? { duration: parameters.duration } : { frames: parameters.frames }),
      generate_audio: parameters.generate_audio,
      model: MODEL_ID,
      ratio: parameters.ratio,
      resolution: parameters.resolution,
      return_last_frame: parameters.return_last_frame,
      ...(parameters.seed === undefined ? {} : { seed: parameters.seed }),
      watermark: parameters.watermark,
    };
    return seedanceVideoRequestSchema.parse(body) as StrictJsonRecord;
  }

  async #materializeProviderResult(
    providerResult: SeedanceVideoProviderResult,
    taskId: VideoGenerationRequest["task_id"],
    correlationId: string,
    signal: AbortSignal,
  ) {
    let materializationRequest: DirectMediaMaterializationRequest;
    try {
      materializationRequest = directMediaMaterializationRequestSchema.parse({
        expected_kind: "video",
        source: { kind: "url", url: providerResult.url },
        task_id: taskId,
      });
    } catch {
      throw this.#failure("OUTPUT_INVALID", correlationId, "download", false);
    }

    let materialized: DirectMediaMaterializedResult;
    try {
      if (signal.aborted) throw new TypeError();
      materialized = await this.#dependencies.materializer.materialize(materializationRequest, signal);
      if (signal.aborted) throw new TypeError();
    } catch (value) {
      if (signal.aborted) {
        throw new ProviderOperationError({
          ...this.#failureValue("CANCELLED", correlationId, "cancel", false),
          retryable: true,
        });
      }
      if (value instanceof ProviderOperationError) throw value;
      throw this.#failure("UPSTREAM_UNAVAILABLE", correlationId, "download", true);
    }

    try {
      return verifyDirectMediaMaterializedResult(materializationRequest, {
        ...materialized, ...(providerResult.reported_model_id ? {reported_model_id: providerResult.reported_model_id} : {}),
      });
    } catch {
      throw this.#failure("OUTPUT_INVALID", correlationId, "download", false);
    }
  }

  async #request(
    transport: SeedanceVideoHttpTransport,
    input: Omit<ProviderMediaHttpRequest, "multipart">,
    signal: AbortSignal,
    correlationId: string,
    phase: ProviderFailurePhase,
  ): Promise<ProviderHttpResponse> {
    try {
      return await transport.request(input, signal);
    } catch (value) {
      if (value instanceof ProviderOperationError && value.failure.adapter.id === this.#model.adapter.id) throw value;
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
    if (response.status === 401) throw this.#failure("AUTHENTICATION_FAILED", correlationId, phase, false);
    if (response.status === 403) throw this.#failure("PERMISSION_DENIED", correlationId, phase, false);
    if (response.status === 429) throw this.#failure("RATE_LIMITED", correlationId, phase, true, retryAfter(response.headers["retry-after"]));
    if (response.status >= 500 && response.status < 600) throw this.#failure("UPSTREAM_UNAVAILABLE", correlationId, phase, true);
    throw this.#failure("UPSTREAM_REJECTED", correlationId, phase, false);
  }

  #submitPath(): string { return this.#plan ? "/api/plan/v3/contents/generations/tasks" : SUBMIT_PATH; }

  #assertConfiguration(): void {
    if (this.#plan) { this.#assertPlanConfiguration(); return; }
    if (
      this.#profile.adapter.id !== ADAPTER.id ||
      this.#profile.adapter.version !== ADAPTER.version ||
      this.#profile.provider_id !== "volcengine-ark" ||
      this.#profile.endpoint.kind !== "https" ||
      this.#profile.credential_kind !== "bearer" ||
      this.#profile.credential_ref === undefined ||
      this.#model.adapter.id !== ADAPTER.id ||
      this.#model.adapter.version !== ADAPTER.version ||
      this.#model.provider_id !== this.#profile.provider_id ||
      this.#model.model_id !== MODEL_ID ||
      this.#model.version !== MODEL_VERSION ||
      this.#model.capabilities.length !== 1 ||
      this.#model.capabilities[0] !== "video" ||
      !this.#model.verified ||
      canonicalProviderJson(this.#model.input_modalities) !== canonicalProviderJson(this.#model.input_modalities.includes("video") ? ["text", "image", "video"] : ["text", "image"]) ||
      canonicalProviderJson(this.#model.output_modalities) !== canonicalProviderJson(["video"]) ||
      canonicalProviderJson(this.#model.parameter_schema) !== canonicalProviderJson(seedanceVideoParameterValidator.parameter_schema) ||
      !directMediaModelBindingMatchesModel(
        this.#binding,
        this.#profile.profile_id,
        this.#model,
      ) ||
      this.#binding.protocol.capability !== "video" ||
      this.#binding.protocol.operation !== "ark-video" ||
      this.#binding.protocol.output_policy !== "ark-managed" ||
      this.#binding.protocol.protocol !== PROTOCOL ||
      this.#binding.protocol.submission !== "async-task" ||
      !this.#binding.protocol.supports_cancel ||
      canonicalProviderJson(this.#binding.protocol.input_roles) !== canonicalProviderJson(this.#model.input_modalities.includes("video") ? ["first_frame", "reference_video"] : ["first_frame"]) ||
      !snapshotContainsProfile(this.#snapshot, this.#profile) ||
      !this.#profile.models.some((entry) => canonicalProviderJson(entry) === canonicalProviderJson(this.#model)) ||
      !Number.isSafeInteger(this.#dependencies.poll_interval_ms) ||
      this.#dependencies.poll_interval_ms <= 0
    ) throw new TypeError();
    const durationParameters = this.#binding.parameters.parse({ duration: 5 });
    const framesParameters = this.#binding.parameters.parse({ frames: 29 });
    if (
      canonicalProviderJson(Object.keys(durationParameters).sort()) !== canonicalProviderJson(["duration", "generate_audio", "ratio", "resolution", "return_last_frame", "watermark"]) ||
      canonicalProviderJson(Object.keys(framesParameters).sort()) !== canonicalProviderJson(["frames", "generate_audio", "ratio", "resolution", "return_last_frame", "watermark"]) ||
      !parameterParsingFails(this.#binding, {}) ||
      !parameterParsingFails(this.#binding, { duration: 5, frames: 29 })
    ) throw new TypeError();
    const properties = this.#binding.parameters.parameter_schema.properties;
    if (properties === null || Array.isArray(properties) || typeof properties !== "object") throw new TypeError();
    if (canonicalProviderJson(Object.keys(properties).sort()) !== canonicalProviderJson(["duration", "frames", "generate_audio", "ratio", "resolution", "return_last_frame", "seed", "watermark"])) throw new TypeError();
  }

  #assertPlanConfiguration(): void {
    const manual = this.#model.catalog_status === "available";
    const validator = agentPlanVideoParameterValidator(this.#model.model_id, manual);
    const adapter = { id: "volcengine-agent-plan", version: "1.0.0" };
    if (canonicalProviderJson(this.#profile.adapter) !== canonicalProviderJson(adapter) ||
      canonicalProviderJson(this.#model.adapter) !== canonicalProviderJson(adapter) ||
      this.#profile.endpoint.kind !== "https" || this.#profile.endpoint.origin !== "https://ark.cn-beijing.volces.com" ||
      this.#profile.config.base_path !== "/api/plan/v3" || this.#profile.template_id !== "volcengine-agent-plan" ||
      this.#profile.template_version !== 1 ||
      this.#profile.credential_kind !== "bearer" || this.#profile.credential_ref === undefined ||
      this.#model.provider_id !== this.#profile.provider_id || this.#model.version !== "2026-10-27" || !this.#model.verified ||
      canonicalProviderJson(this.#model.capabilities) !== canonicalProviderJson(["video"]) ||
      canonicalProviderJson(this.#model.input_modalities) !== canonicalProviderJson(manual ? ["text", "image"] : this.#model.input_modalities.includes("video") ? ["text", "image", "video", "audio"] : ["text", "image", "audio"]) ||
      canonicalProviderJson(this.#model.output_modalities) !== canonicalProviderJson(["video"]) ||
      canonicalProviderJson(this.#model.parameter_schema) !== canonicalProviderJson(validator.parameter_schema) ||
      this.#binding.parameters !== validator ||
      !directMediaModelBindingMatchesModel(this.#binding, this.#profile.profile_id, this.#model) ||
      this.#binding.protocol.protocol !== "ark-agent-plan-video-v3-async" || this.#binding.protocol.version !== "1.0.0" ||
      this.#binding.protocol.operation !== "ark-video" ||
      this.#binding.protocol.capability !== "video" || this.#binding.protocol.output_policy !== "ark-managed" ||
      this.#binding.protocol.submission !== "async-task" || !this.#binding.protocol.supports_cancel ||
      canonicalProviderJson(this.#binding.protocol.input_roles) !== canonicalProviderJson(agentPlanVideoInputRoles(manual, this.#model.input_modalities.includes("video"))) ||
      !snapshotContainsProfile(this.#snapshot, this.#profile) ||
      !this.#profile.models.some((entry) => canonicalProviderJson(entry) === canonicalProviderJson(this.#model)) ||
      !Number.isSafeInteger(this.#dependencies.poll_interval_ms) || this.#dependencies.poll_interval_ms <= 0) throw new TypeError();
  }

  #assertPlanRequest(request: VideoGenerationRequest): void {
    const manual = this.#model.catalog_status === "available";
    const model = agentPlanVideoModelDefinition(this.#model.model_id, manual);
    const roles = new Set<string>(agentPlanVideoInputRoles(manual, this.#model.input_modalities.includes("video")));
    const media = request.source_media ?? request.inputs;
    const counts = (kind: string) => media.filter((entry) => entry.kind === kind).length;
    if (request.prompt.length > 20_000 || media.some((entry) => !roles.has(entry.kind))) throw new TypeError();
    const frames = counts("first_frame") + counts("last_frame");
    if (counts("first_frame") > 1 || counts("last_frame") > 1 || (counts("last_frame") > 0 && counts("first_frame") !== 1) ||
      (frames > 0 && counts("reference_image") + counts("reference_video") + counts("reference_audio") > 0) ||
      counts("reference_video") > model.maxVideos || counts("reference_image") > model.maxImages || counts("reference_audio") > model.maxAudio ||
      (!model.modern && counts("reference_audio") > 0 && counts("reference_image") + counts("reference_video") === 0) ||
      (model.modern && frames > 0 && this.#parameters(request).ratio !== "adaptive")) throw new TypeError();
  }

  #assertSelection(request: VideoGenerationRequest): void {
    if (
      request.selection.profile_id !== this.#profile.profile_id ||
      request.selection.provider_id !== this.#profile.provider_id ||
      request.selection.model_id !== this.#model.model_id
    ) throw new TypeError();
  }

  #assertRequest(request: VideoGenerationRequest): void {
    if (this.#plan) { this.#assertPlanRequest(request); return; }
    const media = request.source_media ?? request.inputs;
    const frames = media.filter(item => item.kind === "first_frame").length;
    const videos = media.filter(item => item.kind === "reference_video").length;
    if (request.prompt.length > 20_000 || frames > 1 || videos > 3 || frames + videos !== media.length ||
        (frames > 0 && videos > 0) || (videos > 0 && !this.#model.input_modalities.includes("video"))) throw new TypeError();
    const hasDuration = Object.prototype.hasOwnProperty.call(request.parameters, "duration");
    const hasFrames = Object.prototype.hasOwnProperty.call(request.parameters, "frames");
    if (hasDuration && hasFrames) throw new TypeError();
    // Preserve historical frames bindings for exact recovery. Seedance 2.0 cannot submit them.
    if (hasFrames && this.#model.model_id === MODEL_ID && this.#dependencies.recovery === undefined) {
      throw new TypeError("Seedance 2.0 does not support frames for new tasks");
    }
  }

  #parameters(request: VideoGenerationRequest): StrictJsonRecord {
    const given = request.parameters;
    const planModelId = this.#plan && this.#model.catalog_status !== "available" ? this.#model.model_id : undefined;
    const canvas = agentPlanDirectVideoCanvases(planModelId).find(size => size.width === request.width && size.height === request.height);
    const adaptive = (this.#plan && this.#model.catalog_status === "available") ||
      (request.source_media ?? request.inputs).some(input => input.kind === "first_frame" || input.kind === "last_frame");
    const minimum = request.minimum_duration_seconds;
    const parsed = this.#binding.parameters.parse({
      ...given,
      ...(!this.#plan && minimum === undefined &&
          given.duration === undefined && given.frames === undefined && { duration: 5 }),
      ...(canvas && given.resolution === undefined ? {resolution: canvas.resolution} : {}),
      ...(canvas && !adaptive && given.ratio === undefined ? {ratio: request.width > request.height ? "16:9" : "9:16"} : {}),
      ...(minimum !== undefined && given.duration === undefined && given.frames === undefined
        ? {duration: Math.max(4, Math.ceil(minimum))} : {}),
    });
    if (parsed.frames !== undefined && (!Number.isSafeInteger(parsed.frames) || (Number(parsed.frames) - 1) % 4 !== 0)) throw new TypeError();
    if (minimum !== undefined && this.#dependencies.recovery === undefined &&
      typeof parsed.duration === "number" && parsed.duration < minimum) {
      throw new TypeError("Video duration cannot cover the requested source interval");
    }
    return parsed;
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
      adapter: this.#model.adapter,
      code,
      correlation_id: correlationId,
      detail: "Seedance video operation failed",
      model_id: this.#model.model_id,
      phase,
      provider_id: this.#profile.provider_id,
      retryable,
      ...(retryAfterMs === undefined ? {} : { retry_after_ms: retryAfterMs }),
    });
  }

  #remapFailure(value: unknown, correlationId: string): ProviderOperationError {
    if (value instanceof ProviderOperationError && value.failure.adapter.id === this.#model.adapter.id && value.failure.adapter.version === this.#model.adapter.version) return value;
    if (
      value instanceof ProviderOperationError &&
      value.failure.phase === "download" &&
      ["DOWNLOAD_FAILED", "OUTPUT_REJECTED", "OUTPUT_INVALID"].includes(value.failure.code)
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

function parameterParsingFails(
  binding: DirectMediaModelBinding,
  parameters: StrictJsonRecord,
): boolean {
  try {
    binding.parameters.parse(parameters);
    return false;
  } catch {
    return true;
  }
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

interface PrepareSeedanceVideoDataUrlsInput {
  readonly build_json: (dataUrls: readonly string[]) => StrictJsonRecord;
  readonly clock: ProviderSemaphoreClock;
  readonly deadline_at_ms: number;
  readonly inputs: VideoGenerationRequest["inputs"];
  readonly resources: DirectMediaResourceResolver;
  readonly signal: AbortSignal;
  readonly task_id: VideoGenerationRequest["task_id"];
}

async function prepareSeedanceSources(input: Omit<PrepareSeedanceVideoDataUrlsInput, "inputs"> & {
  readonly inputs: NonNullable<VideoGenerationRequest["source_media"]> | VideoGenerationRequest["inputs"];
  readonly upload: TemporaryVideoUpload | undefined;
}): Promise<StrictJsonRecord> {
  // Reserve the largest issued public locator until the upload has completed.
  const pendingVideo = "https://media.invalid/".padEnd(8192, "x");
  const urls = input.inputs.map(item => "url" in item ? seedanceMediaUrlSchema.parse(item.url) :
    item.kind === "reference_video" ? pendingVideo : "data:image/png;base64,AQ==");
  const scope = createPreparationScope(input);
  type Resource = Awaited<ReturnType<DirectMediaResourceResolver["resolve"]>>;
  const videos: Array<{ index: number; resource: Resource }> = [];
  const inline: Array<{ index: number; resource: VideoGenerationRequest["inputs"][number]["resource"]; expected_kind: "image" | "audio" }> = [];
  try {
    for (const [index, item] of input.inputs.entries()) {
      if ("url" in item) continue;
      const expected_kind = inputKind(item.kind);
      if (expected_kind !== "video") {
        inline.push({ index, resource: item.resource, expected_kind });
        continue;
      }
      if (!input.upload) throw new TemporaryVideoUploadError("disabled");
      if (!input.resources.resolveVideoUpload) throw new TypeError("No resolver for the task video");
      const resource = await racePreparation(scope, () => input.resources.resolveVideoUpload!({
        expected_kind, resource: item.resource, task_id: input.task_id,
      }, scope.signal));
      if (!Number.isSafeInteger(resource.size) || resource.size <= 0 || resource.size > 200 * 1024 * 1024 ||
          resource.size !== resource.grant.byte_length || resource.content_type !== resource.grant.content_type ||
          resource.filename !== resource.grant.filename || !["video/mp4", "video/quicktime"].includes(resource.content_type)) {
        throw new TypeError("Invalid reference video");
      }
      videos.push({ index, resource });
    }
    // The shared routine checks the combined size before reading any inline grant.
    const withInline = (values: readonly string[]): string[] => {
      const result = [...urls];
      for (const [i, entry] of inline.entries()) if (values[i]) result[entry.index] = values[i]!;
      return result;
    };
    const prepared = withInline(await prepareDirectMediaDataUrls({
      clock: input.clock, deadline_at_ms: input.deadline_at_ms, signal: scope.signal, task_id: input.task_id,
      resources: input.resources, inputs: inline,
      build_json: values => input.build_json(withInline(values)),
    }));
    if (videos.length) {
      const sources = videos.map(entry => entry.resource);
      const hosted = await racePreparation(scope, () => input.upload!(sources, scope.signal));
      if (!Array.isArray(hosted) || hosted.length !== sources.length) throw new TypeError("Temporary video upload count mismatch");
      for (const [position, entry] of videos.entries()) prepared[entry.index] = seedanceMediaUrlSchema.parse(hosted[position]);
    }
    const json = input.build_json(prepared);
    assertVideoJsonBudget(json);
    return json;
  } finally {
    scope.cleanup();
  }
}

class SeedanceVideoDataUrlStopError extends Error {
  constructor(readonly reason: "cancel" | "timeout") {
    super("Seedance video data URL operation stopped");
  }
}

async function prepareSeedanceVideoDataUrls(
  input: PrepareSeedanceVideoDataUrlsInput,
): Promise<readonly string[]> {
  if (input.inputs.length === 0) {
    assertVideoJsonBudget(input.build_json([]));
    return Object.freeze([]);
  }
  const scope = createPreparationScope(input);
  const dataUrls: string[] = [];
  try {
    for (const item of input.inputs) {
      const expectedKind = inputKind(item.kind);
      const resolved = await racePreparation(scope, () => input.resources.resolve({
        expected_kind: expectedKind === "audio" ? "video" : expectedKind,
        resource: item.resource,
        task_id: input.task_id,
      }, scope.signal));
      if (!validResolvedInput(expectedKind, resolved)) throw new TypeError();
      const bytes = await readResolvedInput(resolved, scope);
      dataUrls.push(`data:${resolved.content_type};base64,${Buffer.from(bytes).toString("base64")}`);
      const placeholders = Array.from(
        { length: input.inputs.length - dataUrls.length },
        () => "",
      );
      assertVideoJsonBudget(input.build_json([...dataUrls, ...placeholders]));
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
  kind: "audio" | "image" | "video",
  resolved: Awaited<ReturnType<DirectMediaResourceResolver["resolve"]>>,
): boolean {
  const mimeTypes = kind === "audio"
    ? ["audio/aac", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/webm", "audio/x-wav"]
    : kind === "image"
      ? ["image/gif", "image/jpeg", "image/png", "image/webp"]
      : ["video/mp4", "video/quicktime", "video/webm"];
  return Number.isSafeInteger(resolved.size) &&
    resolved.size > 0 &&
    resolved.size <= MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES &&
    resolved.size === resolved.grant.byte_length &&
    resolved.content_type === resolved.grant.content_type &&
    resolved.filename === resolved.grant.filename &&
    mimeTypes.includes(resolved.content_type);
}

async function readResolvedInput(
  resolved: Awaited<ReturnType<DirectMediaResourceResolver["resolve"]>>,
  scope: ReturnType<typeof createPreparationScope>,
): Promise<Uint8Array> {
  const iterable = await racePreparation(scope, () => resolved.grant.open(scope.signal));
  const iterator = iterable[Symbol.asyncIterator]();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const next = await racePreparation(scope, () => iterator.next());
    if (next.done) break;
    if (!(next.value instanceof Uint8Array)) throw new TypeError();
    total += next.value.byteLength;
    if (total > resolved.size) throw new TypeError();
    chunks.push(new Uint8Array(next.value));
  }
  if (total !== resolved.size) throw new TypeError();
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function assertVideoJsonBudget(value: StrictJsonRecord): void {
  if (new TextEncoder().encode(canonicalProviderJson(value)).byteLength > MAX_PROVIDER_MEDIA_JSON_BODY_BYTES) throw new TypeError();
}

function createPreparationScope(input: Pick<PrepareSeedanceVideoDataUrlsInput, "signal" | "clock" | "deadline_at_ms">): {
  cleanup(): void;
  readonly signal: AbortSignal;
  readonly stop: Promise<never>;
} {
  const controller = new AbortController();
  let rejectStop!: (reason: SeedanceVideoDataUrlStopError) => void;
  const stop = new Promise<never>((_resolve, reject) => { rejectStop = reject; });
  void stop.catch(() => undefined);
  let stopped = false;
  const finish = (reason: "cancel" | "timeout") => {
    if (stopped) return;
    stopped = true;
    controller.abort();
    rejectStop(new SeedanceVideoDataUrlStopError(reason));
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
