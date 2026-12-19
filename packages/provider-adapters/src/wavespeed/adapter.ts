import { readReportedModelId } from "../core/reported-model.js";
import { acceptedStatus, requireAcceptedDownload, requireReady } from "../direct-media/accepted-download.js";
import { z } from "zod";
import { createHash } from "node:crypto";
import { ProviderOperationError, videoGenerationRequestSchema, videoGenerationResultSchema, type ModelDescriptor, type ProviderFailure, type ProviderFailureCode, type ProviderFailurePhase, type StrictJsonRecord, type SafeProviderProfileV4, type VideoGenerationPort, type VideoGenerationRequest, type ProviderConfigSnapshot } from "@onepix/model-ports";
import { canonicalProviderJson } from "../core/canonical-json.js";
import { createProviderFailure } from "../core/failure.js";
import { verifyProviderConfigSnapshot } from "../core/snapshot.js";
import type { ProviderConcurrencyRegistry, ProviderSemaphoreClock } from "../core/semaphore.js";
import { executeAsyncDirectMedia, verifyDirectMediaMaterializedResult, type AsyncDirectMediaFailureObservation, type AsyncDirectMediaFailureObservationInput, type AsyncDirectMediaRetry, type AsyncDirectMediaPollResult, type DirectMediaMaterializedResult, type DirectMediaModelBinding, type DirectMediaResourceResolver, type DirectMediaResultMaterializer, type DirectMediaTaskBindingStore, type DirectMediaTaskRecovery } from "../direct-media/index.js";
import type { ProviderHttpResponse } from "../http/contracts.js";
import type { ProviderMediaHttpRequest, ProviderMediaHttpTransport, WaveSpeedUploadAuthority } from "../node/media-http-transport.js";
import { assertWaveSpeedProfile, createWaveSpeedBindings } from "./catalog.js";
import { prepareWaveSpeedInputs } from "./input-preparation.js";
import { waveSpeedAcceptedResponseSchema, waveSpeedParameterValidator, waveSpeedPollResponseSchema, parseWaveSpeedProviderJson } from "./schemas.js";
import { parseWaveSpeedUploadTicket } from "./upload-submission.js";
import { snapshotOwnDataEntries } from "../node/untrusted-snapshot.js";
export interface WaveSpeedVideoSubmitRejection {
  readonly schema_version: 1;
  readonly kind: "wavespeed-video-submit-rejection";
  readonly disposition: "local-unsent" | "generate-not-accepted";
  readonly http_status?: number;
  readonly fallback_reason?: "model-endpoint-post-not-allowed";
  readonly failure_class: "invalid_request" | "permission" | "quota" | "upstream" | "unknown";
  readonly request_digest: string;
  readonly task_id: VideoGenerationRequest["task_id"];
  readonly profile_id: string;
  readonly provider_id: string;
  readonly model_id: string;
  readonly correlation_id: string;
  readonly adapter: ProviderFailure["adapter"];
  readonly code: ProviderFailureCode;
  readonly phase: ProviderFailurePhase;
  readonly retryable: boolean;
}
const NativeWeakMap = WeakMap;
const weakMapGet = WeakMap.prototype.get;
const weakMapSet = WeakMap.prototype.set;
const reflectApply = Reflect.apply;
const stringLowercase = String.prototype.toLowerCase;
const stringUppercase = String.prototype.toUpperCase;
const stringSplit = String.prototype.split;
const stringReplace = String.prototype.replace;
const regexpTest = RegExp.prototype.test;
const allowMethodToken = /^[!#$%&'+.^_`|~0-9A-Za-z-]{1,32}$/u;
const optionalHeaderWhitespace = /^[ \t]+|[ \t]+$/gu;
const submitRejections = new NativeWeakMap<ProviderOperationError, {
  readonly proof: Readonly<WaveSpeedVideoSubmitRejection>;
  readonly failure: string;
}>();
/** A reconstructed error, changed request or serialized supplier message is not evidence. */
export function readWaveSpeedVideoSubmitRejection(error: unknown, originalRequest: unknown): Readonly<WaveSpeedVideoSubmitRejection> | undefined {
  if (!(error instanceof ProviderOperationError)) return;
  const recorded = reflectApply(weakMapGet, submitRejections, [error]) as { readonly proof: Readonly<WaveSpeedVideoSubmitRejection>; readonly failure: string } | undefined;
  if (!recorded) return;
  try {
    const request = videoGenerationRequestSchema.parse(originalRequest);
    if (canonicalProviderJson(error.failure) === recorded.failure && createHash("sha256").update(canonicalProviderJson(request)).digest("hex") === recorded.proof.request_digest) return recorded.proof;
  } catch {/* Only the complete original parsed request can read the proof. */}
  return;
}
function recordSubmitRejection(error: ProviderOperationError, request: VideoGenerationRequest, disposition: WaveSpeedVideoSubmitRejection["disposition"], failureClass: WaveSpeedVideoSubmitRejection["failure_class"], httpStatus?: number, fallbackReason?: WaveSpeedVideoSubmitRejection["fallback_reason"]): void {
  const failure = error.failure;
  const proof = Object.freeze({
    schema_version: 1 as const,
    kind: "wavespeed-video-submit-rejection" as const,
    disposition,
    failure_class: failureClass,
    request_digest: createHash("sha256").update(canonicalProviderJson(request)).digest("hex"),
    task_id: request.task_id,
    profile_id: request.selection.profile_id,
    provider_id: request.selection.provider_id,
    model_id: request.selection.model_id,
    correlation_id: request.correlation_id,
    adapter: Object.freeze({
      ...failure.adapter
    }),
    code: failure.code,
    phase: failure.phase,
    retryable: failure.retryable,
    ...(httpStatus === undefined ? {} : {
      http_status: httpStatus
    }),
    ...(fallbackReason === undefined ? {} : { fallback_reason: fallbackReason })
  });
  reflectApply(weakMapSet, submitRejections, [error, Object.freeze({ proof, failure: canonicalProviderJson(failure) })]);
}
const explicitRefusalSchema = z.object({
  code: z.union([z.literal(400), z.literal(401), z.literal(402), z.literal(403), z.literal(404), z.literal(405), z.literal(413), z.literal(415), z.literal(422), z.literal(429)]),
  message: z.string().max(20_000),
  data: z.null().optional(),
  error_code: z.string().max(128).optional(),
  required_scope: z.string().max(128).optional(),
  key_scope: z.string().max(128).optional()
}).strict();
function allowExplicitlyExcludesPost(headers: ProviderHttpResponse["headers"]): boolean {
  try {
    const entries = snapshotOwnDataEntries(headers);
    let allow: string | undefined;
    for (let index = 0; index < entries.length; index++) {
      const [name, value] = entries[index]!;
      if (reflectApply(stringLowercase, name, []) !== "allow") continue;
      if (allow !== undefined || typeof value !== "string" || value.length === 0 || value.length > 1024) return false;
      allow = value;
    }
    if (allow === undefined) return false;
    const values = reflectApply(stringSplit, allow, [","]) as string[];
    if (values.length === 0 || values.length > 16) return false;
    const methods: string[] = [];
    for (let index = 0; index < values.length; index++) {
      const token = reflectApply(stringReplace, values[index]!, [optionalHeaderWhitespace, ""]) as string;
      // A wildcard is deliberately excluded even though '*' is an RFC token character.
      if (!reflectApply(regexpTest, allowMethodToken, [token])) return false;
      const method = reflectApply(stringUppercase, token, []) as string;
      if (method === "POST") return false;
      for (let previous = 0; previous < methods.length; previous++) if (methods[previous] === method) return false;
      methods[methods.length] = method;
    }
    return true;
  } catch { return false; }
}
function readExplicitRefusal(response: ProviderHttpResponse): { readonly code: number; readonly fallback_reason?: WaveSpeedVideoSubmitRejection["fallback_reason"] } | undefined {
  try {
    const parsed = explicitRefusalSchema.parse(parseWaveSpeedProviderJson(response.body));
    if (response.status !== 200 && response.status !== parsed.code) return;
    const methodNotAllowed = response.status === 405 && parsed.code === 405 &&
      !("error_code" in parsed) && !("required_scope" in parsed) && !("key_scope" in parsed) &&
      allowExplicitlyExcludesPost(response.headers);
    return { code: parsed.code, ...(methodNotAllowed ? { fallback_reason: "model-endpoint-post-not-allowed" as const } : {}) };
  } catch {/* Status alone or a possible accepted ID cannot prove refusal. */}
  return;
}
interface WaveSpeedProviderResult {
  readonly url: string;
  readonly reported_model_id?: string | undefined;
}

export interface WaveSpeedAvatarAdapterDependencies {
  readonly clock: ProviderSemaphoreClock;
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly materializer: DirectMediaResultMaterializer;
  readonly media: ProviderMediaHttpTransport;
  readonly observe_failure: (input: AsyncDirectMediaFailureObservationInput) => Promise<AsyncDirectMediaFailureObservation>;
  readonly poll_interval_ms: number;
  readonly recovery?: DirectMediaTaskRecovery;
  readonly recovery_cancel_mode?: "local-only";
  readonly resources: DirectMediaResourceResolver;
  readonly sleeper: AsyncDirectMediaRetry["sleeper"];
  readonly snapshot: ProviderConfigSnapshot;
  readonly store: DirectMediaTaskBindingStore;
  readonly upload_authority?: WaveSpeedUploadAuthority;
}
export class WaveSpeedAvatarAdapter implements VideoGenerationPort {
  readonly #profile: SafeProviderProfileV4;
  readonly #model: ModelDescriptor;
  readonly #binding: DirectMediaModelBinding;
  readonly #deps: WaveSpeedAvatarAdapterDependencies;
  constructor(profile: SafeProviderProfileV4, model: ModelDescriptor, binding: DirectMediaModelBinding, deps: WaveSpeedAvatarAdapterDependencies) {
    this.#profile = assertWaveSpeedProfile(profile);
    this.#model = model;
    this.#deps = Object.freeze({
      ...deps
    });
    const expected = createWaveSpeedBindings(this.#profile).find(b => b.protocol.model_id === model.model_id);
    const snapshot = verifyProviderConfigSnapshot(deps.snapshot);
    if (!this.#profile.enabled || !this.#profile.models.some(m => canonicalProviderJson(m) === canonicalProviderJson(model)) || !expected || binding.parameters !== expected.parameters || binding.profile_id !== expected.profile_id || canonicalProviderJson(binding.protocol) !== canonicalProviderJson(expected.protocol) || !snapshot.profiles.some(p => canonicalProviderJson(p) === canonicalProviderJson(this.#profile)) || !Number.isSafeInteger(deps.poll_interval_ms) || deps.poll_interval_ms < 2000 || typeof deps.store.reserveSubmission !== "function" || typeof deps.store.acceptSubmission !== "function") throw new TypeError("WaveSpeed adapter configuration is invalid");
    this.#binding = expected;
  }
  async inspectAccepted(signal: AbortSignal) {
    return acceptedStatus((await this.#readAccepted(signal)).poll);
  }

  async #readAccepted(signal: AbortSignal) {
    const {taskId, correlationId, externalTaskRef} = await requireAcceptedDownload(
      this.#deps, this.#binding, this.#profile, signal,
    );
    const deadline = this.#deps.clock.now() + this.#profile.limits.total_timeout_ms;
    if (!Number.isSafeInteger(deadline)) throw this.#failure("CONFIG_INVALID", correlationId, "configure", false);
    const poll = await this.#poll(externalTaskRef, correlationId, deadline, signal);
    return { taskId, correlationId, poll };
  }

  async downloadAccepted(signal: AbortSignal): Promise<DirectMediaMaterializedResult> {
    const { taskId, correlationId, poll } = await this.#readAccepted(signal);
    const result = requireReady(poll);
    signal.throwIfAborted();
    return this.#materialize(result, taskId, correlationId, signal);
  }

  async generate(raw: VideoGenerationRequest, signal: AbortSignal) {
    const correlation = typeof raw?.correlation_id === "string" && /^correlation_[a-z0-9]{26}$/u.test(raw.correlation_id) ? raw.correlation_id : "correlation_00000000000000000000000000";
    let request: VideoGenerationRequest | undefined, parameters: StrictJsonRecord;
    try {
      const parsedRequest = videoGenerationRequestSchema.parse(raw);
      request = parsedRequest;
      parameters = waveSpeedParameterValidator(this.#model.model_id).parse(parsedRequest.parameters);
      if (parsedRequest.selection.profile_id !== this.#profile.profile_id || parsedRequest.selection.provider_id !== this.#profile.provider_id || parsedRequest.selection.model_id !== this.#model.model_id || parsedRequest.inputs.length !== 3 || ["first_frame", "driving_audio_left", "driving_audio_right"].some(role => parsedRequest.inputs.filter(input => input.kind === role).length !== 1)) throw new TypeError();
    } catch {
      const error = this.#failure("CONFIG_INVALID", correlation, "configure", false);
      if (request !== undefined && !this.#deps.recovery && request.selection.profile_id === this.#profile.profile_id && request.selection.provider_id === this.#profile.provider_id && request.selection.model_id === this.#model.model_id) recordSubmitRejection(error, request, "local-unsent", "invalid_request");
      throw error;
    }
    const originalRequest = request;
    const deadline = this.#deps.clock.now() + this.#profile.limits.total_timeout_ms;
    if (!Number.isSafeInteger(deadline)) throw this.#failure("CONFIG_INVALID", correlation, "configure", false);
    return this.#deps.concurrency.run(`${this.#deps.snapshot.snapshot_id}:${this.#profile.profile_id}:video`, this.#profile.limits.concurrency, {
      deadline_at_ms: deadline,
      signal
    }, async () => {
      try {
        return await this.#execute(originalRequest, parameters, deadline, signal);
      } catch (error) {
        if (error instanceof ProviderOperationError && error.failure.adapter.id === this.#model.adapter.id) throw error;
        if (signal.aborted) throw this.#failure("CANCELLED", correlation, "cancel", false);
        if (error instanceof ProviderOperationError) throw this.#failure(error.failure.code, correlation, error.failure.phase, error.failure.retryable, error.failure.retry_after_ms);
        throw this.#failure("UPSTREAM_UNAVAILABLE", correlation, "connect", true);
      }
    });
  }
  async #execute(request: VideoGenerationRequest, parameters: StrictJsonRecord, deadline: number, signal: AbortSignal) {
    const recovery = this.#deps.recovery;
    const request_digest = createHash("sha256").update(canonicalProviderJson(request)).digest("hex");
    if (recovery && (recovery.request_digest !== request_digest || recovery.identity.task_id !== request.task_id || recovery.identity.profile_id !== this.#profile.profile_id || recovery.identity.model_id !== this.#model.model_id || recovery.identity.model_version !== this.#model.version || recovery.identity.provider_id !== this.#profile.provider_id || recovery.identity.snapshot_id !== this.#deps.snapshot.snapshot_id || recovery.identity.protocol_digest !== this.#binding.protocol.digest || recovery.protocol.digest !== this.#binding.protocol.digest)) throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
    const body = recovery ? undefined : await this.#prepare(request, parameters, deadline, signal);
    const bind = {
      request_digest,
      credential_ref: this.#profile.credential_ref!,
      model: this.#model,
      profile: this.#profile,
      protocol: this.#binding.protocol,
      snapshot: this.#deps.snapshot,
      task_id: request.task_id
    };
    let refusal: {
      readonly responseStatus: number;
      readonly providerCode: number;
      readonly failure: string;
      readonly fallback_reason?: WaveSpeedVideoSubmitRejection["fallback_reason"];
    } | undefined;
    let result: DirectMediaMaterializedResult;
    try {
      result = await executeAsyncDirectMedia<WaveSpeedProviderResult>({
        local_cancel_only: true,
        preserve_accepted_observation_failures: true,
        execution: recovery ? {
          kind: "recovery",
          recovery
        } : {
          kind: "new",
          reservation_input: bind,
          bind_input: accepted => ({
            ...bind,
            external_task_ref: accepted.external_task_ref
          })
        },
        failure_context: {
          adapter: this.#model.adapter,
          correlation_id: request.correlation_id,
          model_id: this.#model.model_id,
          provider_id: this.#profile.provider_id
        },
        observe_failure: this.#deps.observe_failure,
        poll_interval_ms: this.#deps.poll_interval_ms,
        protocol: {
          submit: async active => {
            const response = await this.#http({
              ...this.#request("POST", `/api/v3/${this.#model.model_id}`, deadline, request.correlation_id),
              json: body!
            }, active, request.correlation_id, "submit");
            const explicitRefusal = readExplicitRefusal(response);
            if (explicitRefusal !== undefined) {
              const providerCode = explicitRefusal.code;
              const rejected = this.#failure(providerCode === 401 ? "AUTHENTICATION_FAILED" : providerCode === 403 ? "PERMISSION_DENIED" : providerCode === 402 ? "QUOTA_EXCEEDED" : providerCode === 429 ? "RATE_LIMITED" : "UPSTREAM_REJECTED", request.correlation_id, "submit", false);
              refusal = {
                responseStatus: response.status,
                providerCode,
                failure: canonicalProviderJson(rejected.failure),
                ...(explicitRefusal.fallback_reason === undefined ? {} : { fallback_reason: explicitRefusal.fallback_reason })
              };
              throw rejected;
            }
            // No authenticated refusal body and no accepted ID leaves the paid submit unknown.
            if (response.status < 200 || response.status >= 300) throw this.#failure("SUBMISSION_UNKNOWN", request.correlation_id, "submit", false);
            try {
              const accepted = waveSpeedAcceptedResponseSchema.parse(parseWaveSpeedProviderJson(response.body)).data;
              return {
                external_task_ref: accepted.id
              };
            } catch {
              throw this.#failure("OUTPUT_INVALID", request.correlation_id, "decode", false);
            }
          },
          poll: (id, active) => this.#poll(id, request.correlation_id, deadline, active)
        },
        materialize: (output, persisted, active) =>
          this.#materialize(output, persisted.identity.task_id, request.correlation_id, active),
        retry: {
          clock: this.#deps.clock,
          sleeper: this.#deps.sleeper,
          policy: {
            deadline_at_ms: deadline,
            initial_delay_ms: Math.max(2000, this.#profile.limits.retry_base_delay_ms),
            max_delay_ms: Math.max(2000, this.#profile.limits.retry_max_delay_ms),
            max_attempts: this.#profile.limits.max_attempts
          }
        },
        store: this.#deps.store
      }, signal);
    } catch (error) {
      if (refusal && error instanceof ProviderOperationError && !signal.aborted && canonicalProviderJson(error.failure) === refusal.failure) recordSubmitRejection(error, request, "generate-not-accepted", refusal.providerCode === 401 || refusal.providerCode === 403 ? "permission" : refusal.providerCode === 402 || refusal.providerCode === 429 ? "quota" : "invalid_request", refusal.responseStatus, refusal.fallback_reason);
      throw error;
    }
    if (result.kind !== "video") throw this.#failure("OUTPUT_INVALID", request.correlation_id, "download", true);
    return videoGenerationResultSchema.parse({
      adapter: this.#model.adapter,
      artifact: result.artifact,
      ...(result.reported_model_id ? {reported_model_id: result.reported_model_id} : {}),
      diagnostics: [],
      duration_seconds: result.duration_seconds,
      height: result.height,
      width: result.width,
      mime_type: result.mime_type,
      task_id: result.task_id
    });
  }
  async #prepare(request: VideoGenerationRequest, parameters: StrictJsonRecord, deadline: number, signal: AbortSignal): Promise<StrictJsonRecord> {
    let inputs: Awaited<ReturnType<typeof prepareWaveSpeedInputs>>;
    try {
      inputs = await this.#prepareInputs(request, Number(parameters.duration_seconds), deadline, signal);
    } catch (error) {
      const rejected = error instanceof ProviderOperationError ? error : this.#failure(signal.aborted ? "CANCELLED" : "CONFIG_INVALID", request.correlation_id, signal.aborted ? "cancel" : "configure", false);
      recordSubmitRejection(rejected, request, "local-unsent", rejected.failure.code === "CONFIG_INVALID" ? "invalid_request" : "unknown");
      throw rejected;
    }
    const urls = new Map<string, string>();
    for (const [role, value] of inputs) {
      const ticketRequest = {
        ...this.#request("POST", "/api/v3/media/uploads", deadline, request.correlation_id),
        json: {
          filename: value.filename,
          size: value.size,
          content_type: value.content_type
        },
        waveSpeedUploadSource: value.grant,
        ...(this.#deps.upload_authority === undefined ? {} : { waveSpeedUploadAuthority: this.#deps.upload_authority })
      };
      const response = await this.#http(ticketRequest, signal, request.correlation_id, "connect");
      this.#status(response, request.correlation_id, "connect");
      let ticket;
      try {
        ticket = parseWaveSpeedUploadTicket(response.body, {
          size: value.size,
          content_type: value.content_type,
          kind: role === "first_frame" ? "image" : "audio"
        }, this.#deps.clock.now());
      } catch {
        throw this.#failure("OUTPUT_INVALID", request.correlation_id, "connect", false);
      }
      const {
        credential: _credential,
        ...unsigned
      } = this.#request("POST", "/api/v3/media/uploads", deadline, request.correlation_id);
      const uploaded = await this.#http({
        ...unsigned,
        headers: {},
        operation: "idempotent-submit",
        waveSpeedUpload: {
          ticket: response,
          grant: value.grant,
          profile_id: this.#profile.profile_id
        }
      }, signal, request.correlation_id, "connect");
      this.#status(uploaded, request.correlation_id, "connect");
      urls.set(role, ticket.download_url);
    }
    const {
      duration_seconds: _duration,
      ...wire
    } = parameters;
    return {
      ...wire,
      image: urls.get("first_frame")!,
      left_audio: urls.get("driving_audio_left")!,
      right_audio: urls.get("driving_audio_right")!,
      prompt: request.prompt
    };
  }
  async #prepareInputs(request: VideoGenerationRequest, duration: number, deadline: number, signal: AbortSignal) {
    const controller = new AbortController();
    let rejectStop!: (error: ProviderOperationError) => void;
    const stopped = new Promise<never>((_resolve, reject) => {
      rejectStop = reject;
    });
    void stopped.catch(() => undefined);
    let settled = false;
    const stop = (cancel: boolean) => {
      if (settled) return;
      settled = true;
      controller.abort();
      rejectStop(this.#failure(cancel ? "CANCELLED" : "TIMEOUT", request.correlation_id, cancel ? "cancel" : "connect", !cancel));
    };
    const onAbort = () => stop(true);
    signal.addEventListener("abort", onAbort, {
      once: true
    });
    const remaining = deadline - this.#deps.clock.now();
    const timer = remaining > 0 ? this.#deps.clock.setTimeout(() => stop(false), remaining) : undefined;
    if (remaining <= 0) stop(false);
    if (signal.aborted) stop(true);
    try {
      return await Promise.race([stopped, prepareWaveSpeedInputs(request, duration, this.#deps.resources, controller.signal)]);
    } finally {
      settled = true;
      signal.removeEventListener("abort", onAbort);
      if (timer !== undefined) this.#deps.clock.clearTimeout(timer);
      controller.abort();
    }
  }
  async #materialize(
    output: WaveSpeedProviderResult,
    taskId: VideoGenerationRequest["task_id"],
    correlationId: string,
    signal: AbortSignal,
  ): Promise<DirectMediaMaterializedResult> {
    const input = {
      expected_kind: "video" as const,
      source: {kind: "url" as const, url: output.url},
      task_id: taskId,
    };
    let media: DirectMediaMaterializedResult;
    try {
      media = await this.#deps.materializer.materialize(input, signal);
    } catch (error) {
      if (error instanceof ProviderOperationError) throw error;
      throw this.#failure(signal.aborted ? "CANCELLED" : "DOWNLOAD_FAILED", correlationId, "download", true);
    }
    try {
      return verifyDirectMediaMaterializedResult(input, {
        ...media, ...(output.reported_model_id ? {reported_model_id: output.reported_model_id} : {}),
      });
    } catch {
      throw this.#failure("OUTPUT_INVALID", correlationId, "download", false);
    }
  }
  async #poll(id: string, correlation: string, deadline: number, signal: AbortSignal): Promise<AsyncDirectMediaPollResult<WaveSpeedProviderResult>> {
    const response = await this.#http(this.#request("GET", `/api/v3/predictions/${encodeURIComponent(id)}/result`, deadline, correlation), signal, correlation, "poll");
    this.#status(response, correlation, "poll");
    try {
      const task = waveSpeedPollResponseSchema.parse(parseWaveSpeedProviderJson(response.body)).data;
      if (task.id !== id) throw new TypeError();
      if (["failed", "cancelled", "timeout", "deleted"].includes(task.status)) return {
        kind: "failed",
        failure: this.#failure(task.status === "cancelled" ? "CANCELLED" : "UPSTREAM_REJECTED", correlation, "poll", false).failure
      };
      if (task.status !== "completed") return {
        kind: "pending",
        status: task.status === "created" ? "queued" : "running"
      };
      if (task.outputs?.length !== 1 || typeof task.outputs[0] !== "string") throw new TypeError();
      this.#assertOutput(task.outputs[0]);
      return {
        kind: "succeeded",
        result: {
          url: task.outputs[0],
          reported_model_id: readReportedModelId(task.model)
        }
      };
    } catch {
      return {
        kind: "failed",
        failure: this.#failure("DOWNLOAD_FAILED", correlation, "download", true).failure
      };
    }
  }
  #assertOutput(raw: string) {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || url.hash || !(url.hostname === "static.wavespeed.ai" && (url.port === "" || url.port === "443") || this.#profile.result_origins.includes(url.origin))) throw new TypeError("Output origin is unverified");
  }
  #request(method: "GET" | "POST", path: string, deadline: number, correlation: string): ProviderMediaHttpRequest {
    const remaining = deadline - this.#deps.clock.now();
    if (!Number.isSafeInteger(remaining) || remaining <= 0) throw this.#failure("TIMEOUT", correlation, "connect", true);
    const limits = this.#profile.limits;
    return {
      credential: {
        credential_ref: this.#profile.credential_ref!,
        placements: [{
          kind: "bearer"
        }],
        purpose: {
          authorization: "bearer",
          kind: "provider-http",
          profile_id: this.#profile.profile_id,
          provider_id: "wavespeed"
        }
      },
      deadline_at_ms: deadline,
      headers: {
        accept: "application/json"
      },
      limits: {
        connect_timeout_ms: Math.min(limits.connect_timeout_ms, remaining),
        first_byte_timeout_ms: Math.min(limits.first_byte_timeout_ms, remaining),
        idle_timeout_ms: Math.min(limits.idle_timeout_ms, remaining),
        total_timeout_ms: remaining
      },
      method,
      path,
      operation: method === "GET" ? "read" : "non-idempotent-submit",
      origin: this.#profile.endpoint.origin,
      proxy: this.#profile.endpoint.proxy,
      redirectPolicy: "reject"
    };
  }
  async #http(input: ProviderMediaHttpRequest, signal: AbortSignal, correlation: string, phase: ProviderFailurePhase) {
    try {
      return await this.#deps.media.request(input, signal);
    } catch (error) {
      if (phase === "submit") throw this.#failure("SUBMISSION_UNKNOWN", correlation, "submit", false);
      if (signal.aborted) throw this.#failure("CANCELLED", correlation, "cancel", false);
      if (error instanceof ProviderOperationError) throw this.#failure(error.failure.code, correlation, phase, error.failure.retryable);
      throw this.#failure("UPSTREAM_UNAVAILABLE", correlation, phase, true);
    }
  }
  #status(response: ProviderHttpResponse, correlation: string, phase: ProviderFailurePhase) {
    if (response.status >= 200 && response.status < 300) return;
    const status = response.status;
    const retry = response.headers["retry-after"];
    const parsedRetry = retry === undefined ? undefined : /^\d{1,12}$/u.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - this.#deps.clock.now();
    const seconds = parsedRetry !== undefined && Number.isSafeInteger(parsedRetry) && parsedRetry >= 0 ? parsedRetry : undefined;
    throw this.#failure(status === 401 ? "AUTHENTICATION_FAILED" : status === 403 ? "PERMISSION_DENIED" : status === 429 ? "RATE_LIMITED" : status >= 500 ? "UPSTREAM_UNAVAILABLE" : "UPSTREAM_REJECTED", correlation, phase, status === 429 || status >= 500, seconds);
  }
  #failure(code: ProviderFailureCode, correlation: string, phase: ProviderFailurePhase, retryable: boolean, retry_after_ms?: number) {
    return new ProviderOperationError(createProviderFailure({
      adapter: this.#model.adapter,
      provider_id: this.#profile.provider_id,
      model_id: this.#model.model_id,
      correlation_id: correlation,
      code,
      phase,
      retryable,
      detail: "WaveSpeed operation failed",
      ...(retry_after_ms === undefined ? {} : {
        retry_after_ms
      })
    }));
  }
}
