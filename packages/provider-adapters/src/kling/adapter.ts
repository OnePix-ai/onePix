import { readReportedModelId } from "../core/reported-model.js";
import { acceptedStatus, requireAcceptedDownload, requireReady } from "../direct-media/accepted-download.js";
import { createHash } from "node:crypto";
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
import { createProviderFailure } from "../core/failure.js";
import {
  ProviderConcurrencyRegistry,
  type ProviderSemaphoreClock,
} from "../core/semaphore.js";
import { verifyProviderConfigSnapshot } from "../core/snapshot.js";
import {
  DirectMediaDataUrlStopError,
  directMediaMaterializationRequestSchema,
  directMediaModelBindingMatchesModel,
  executeAsyncDirectMedia,
  prepareDirectMediaDataUrls,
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
} from "../direct-media/index.js";
import type { ProviderHttpResponse } from "../http/contracts.js";
import type { ProviderMediaHttpRequest } from "../node/media-http-transport.js";
import {
  createKlingExternalTaskId,
  klingVideoAcceptedResponseSchema,
  klingVideoParameterValidator,
  klingVideoPollResponseSchema,
  klingVideoReconcileResponseSchema,
  parseKlingProviderJson,
} from "./schemas.js";
import {
  assertCanonicalKlingJpegBase64,
  issueKlingMediaSubmissionGrant,
  type KlingMediaSubmissionGrant,
} from "./media-submission.js";

const ADAPTER = { id: "kling-video", version: "1.0.0" } as const;
const CORE_ADAPTER = { id: "provider-core", version: "1.0.0" } as const;
const CORE_PROVIDER_ID = "provider-core";
const FALLBACK_CORRELATION_ID = "correlation_00000000000000000000000000";
const MODEL_VERSION = "2026-01-01";
const MAX_PROMPT_CHARACTERS = 2_500;
const MAX_KLING_IMAGE_BYTES = 10 * 1024 * 1024;

type KlingModelId = "kling-v2-5-turbo" | "kling-v2-6" | "kling-v3";
type KlingEndpoint = "image2video" | "text2video";
type KlingVideoParameters = {
  readonly aspect_ratio: "16:9" | "9:16" | "1:1";
  readonly duration: number;
  readonly mode: "std" | "pro";
  readonly negative_prompt: string;
  readonly sound: "on" | "off";
};
type KlingVideoProviderResult = { readonly url: string; readonly reported_model_id?: string | undefined };

export interface KlingVideoHttpTransport {
  request(
    input: Omit<ProviderMediaHttpRequest, "multipart">,
    signal: AbortSignal,
  ): Promise<ProviderHttpResponse>;
}

export interface KlingVideoAdapterDependencies {
  readonly clock: ProviderSemaphoreClock;
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly control: KlingVideoHttpTransport;
  readonly materializer: DirectMediaResultMaterializer;
  readonly media: KlingVideoHttpTransport;
  readonly observe_failure: (
    input: AsyncDirectMediaFailureObservationInput,
  ) => Promise<AsyncDirectMediaFailureObservation>;
  readonly poll_interval_ms: number;
  readonly recovery?: DirectMediaTaskRecovery;
  readonly resources: DirectMediaResourceResolver;
  readonly sleeper: AsyncDirectMediaRetry["sleeper"];
  readonly snapshot: ProviderConfigSnapshot;
  readonly store: DirectMediaTaskBindingStore;
}

export class KlingVideoAdapter implements VideoGenerationPort {
  readonly #binding: DirectMediaModelBinding;
  readonly #dependencies: KlingVideoAdapterDependencies;
  readonly #mediaSubmissionGrant: KlingMediaSubmissionGrant;
  readonly #model: ModelDescriptor;
  readonly #profile: SafeProviderProfileV4;
  readonly #snapshot: ProviderConfigSnapshot;

  constructor(
    profile: SafeProviderProfileV4,
    model: ModelDescriptor,
    binding: DirectMediaModelBinding,
    dependencies: KlingVideoAdapterDependencies,
  ) {
    try {
      this.#profile = safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
      this.#model = modelDescriptorSchema.parse(model) as ModelDescriptor;
      this.#binding = binding;
      this.#dependencies = dependencies;
      this.#snapshot = verifyProviderConfigSnapshot(dependencies.snapshot);
      this.#assertConfiguration();
      this.#mediaSubmissionGrant = issueKlingMediaSubmissionGrant({
        adapter_id: this.#model.adapter.id,
        adapter_version: this.#model.adapter.version,
        credential_ref: this.#profile.credential_ref!,
        model_id: this.#model.model_id,
        model_version: this.#model.version,
        origin: this.#profile.endpoint.kind === "https"
          ? this.#profile.endpoint.origin
          : "",
        profile_id: this.#profile.profile_id,
        protocol: this.#binding.protocol.protocol,
        protocol_digest: this.#binding.protocol.digest,
        provider_id: this.#profile.provider_id,
      });
    } catch {
      throw new TypeError("Kling Video adapter configuration is invalid");
    }
  }

  async inspectAccepted(signal: AbortSignal) {
    return acceptedStatus((await this.#readAccepted(signal)).poll);
  }

  async #readAccepted(signal: AbortSignal) {
    const {taskId, correlationId, externalTaskRef, recovery} = await requireAcceptedDownload(
      this.#dependencies, this.#binding, this.#profile, signal,
    );
    // A Kling model can submit to either endpoint. Only the saved operation
    // identifies the endpoint that accepted this particular job.
    const {operation} = recovery;
    if (operation !== "kling-image-video" && operation !== "kling-text-video") {
      throw this.#failure("CONFIG_INVALID", correlationId, "configure", false);
    }
    const endpoint = operation === "kling-image-video" ? "image2video" : "text2video";
    const poll = await this.#poll(
      endpoint, externalTaskRef, correlationId, signal, this.#deadlineAtMs(correlationId),
    );
    return { taskId, correlationId, poll };
  }

  async downloadAccepted(signal: AbortSignal): Promise<DirectMediaMaterializedResult> {
    const { taskId, correlationId, poll } = await this.#readAccepted(signal);
    const result = requireReady(poll);
    return this.#materialize(result, taskId, correlationId, signal);
  }

  async generate(
    untrusted: VideoGenerationRequest,
    signal: AbortSignal,
  ): Promise<VideoGenerationResult> {
    const correlationId = safeCorrelationId(untrusted);
    let request: VideoGenerationRequest;
    let parameters: KlingVideoParameters;
    try {
      request = videoGenerationRequestSchema.parse(untrusted);
      this.#assertSelection(request);
      this.#assertRequest(request);
      parameters = this.#parameters(request);
    } catch {
      throw this.#failure("CONFIG_INVALID", correlationId, "configure", false);
    }
    if (signal.aborted) {
      throw this.#failure("CANCELLED", request.correlation_id, "cancel", false);
    }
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
    parameters: KlingVideoParameters,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<VideoGenerationResult> {
    const recovery = this.#dependencies.recovery;
    const endpoint = endpointFor(request);
    const operation = operationFor(endpoint);
    if (
      recovery !== undefined &&
      !this.#recoveryMatches(recovery, request, operation)
    ) {
      throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
    }
    const externalTaskId = createKlingExternalTaskId({
      correlation_id: request.correlation_id,
      operation,
      protocol_digest: this.#binding.protocol.digest,
      task_id: request.task_id,
    });
    let submitBody = recovery === undefined
      ? await this.#submitBody(
        request,
        parameters,
        endpoint,
        externalTaskId,
        signal,
        deadlineAtMs,
      )
      : undefined;

    const materialized = await executeAsyncDirectMedia<KlingVideoProviderResult>({
      execution: recovery === undefined
        ? {
            bind_input: (accepted) => ({
              request_digest: createHash("sha256").update(canonicalProviderJson(request)).digest("hex"),
              credential_ref: this.#profile.credential_ref!,
              external_task_ref: accepted.external_task_ref,
              model: this.#model,
              operation,
              profile: this.#profile,
              protocol: this.#binding.protocol,
              snapshot: this.#snapshot,
              task_id: request.task_id,
            }),
            reservation_input: {
              request_digest: createHash("sha256").update(canonicalProviderJson(request)).digest("hex"),
              credential_ref: this.#profile.credential_ref!,
              model: this.#model,
              operation,
              profile: this.#profile,
              protocol: this.#binding.protocol,
              snapshot: this.#snapshot,
              task_id: request.task_id,
            },
            kind: "new",
          }
        : { kind: "recovery", recovery },
      failure_context: {
        adapter: ADAPTER,
        correlation_id: request.correlation_id,
        model_id: this.#model.model_id,
        provider_id: this.#profile.provider_id,
      },
      materialize: async (result, persisted, operationSignal) =>
        this.#materialize(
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
          const body = submitBody;
          let response: ProviderHttpResponse;
          try {
            response = await this.#request(
              this.#dependencies.media,
              this.#httpRequest({
                headers: { accept: "application/json" },
                json: body,
                ...(endpoint === "image2video"
                  ? { klingMediaSubmission: this.#mediaSubmissionGrant }
                  : {}),
                method: "POST",
                operation: "non-idempotent-submit",
                path: `/v1/videos/${endpoint}`,
              }, deadlineAtMs, request.correlation_id),
              operationSignal,
              request.correlation_id,
              "submit",
            );
          } finally {
            releaseKlingSubmitBody(body);
            submitBody = undefined;
          }
          this.#throwForStatus(response, request.correlation_id, "submit");
          try {
            const parsed = klingVideoAcceptedResponseSchema.parse(
              parseKlingProviderJson(response.body),
            );
            if (parsed.code !== 0) throw new TypeError();
            return { external_task_ref: parsed.data.task_id };
          } catch {
            throw this.#failure("OUTPUT_INVALID", request.correlation_id, "decode", false);
          }
        },
        poll: async (externalTaskRef, operationSignal) => this.#poll(
          endpoint,
          externalTaskRef,
          request.correlation_id,
          operationSignal,
          deadlineAtMs,
        ),
        ...(this.#binding.protocol.submission === "async-external-id"
          ? {
              reconcile: async (operationSignal: AbortSignal) => this.#reconcile(
                endpoint,
                externalTaskId,
                request.correlation_id,
                operationSignal,
                deadlineAtMs,
              ),
            }
          : {}),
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
      adapter: ADAPTER,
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

  async #submitBody(
    request: VideoGenerationRequest,
    parameters: KlingVideoParameters,
    endpoint: KlingEndpoint,
    externalTaskId: string,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<StrictJsonRecord> {
    this.#throwIfStopped(signal, deadlineAtMs, request.correlation_id);
    const modelId = this.#model.model_id as KlingModelId;
    const { width, height, minimum_duration_seconds: minimum } = request;
    const canvasAspect = canvasAspectRatio(width, height);
    const standardCanvas = canvasAspect !== undefined && Math.min(width, height) === 720;
    const mode = request.parameters.mode === undefined && standardCanvas ? "std" : parameters.mode;
    const silentStandard = modelId === "kling-v2-6" && standardCanvas && mode === "std";
    if (silentStandard && request.parameters.sound === "on") {
      throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
    }
    let duration = parameters.duration;
    if (minimum !== undefined && request.parameters.duration === undefined) {
      duration = modelId === "kling-v3" ? Math.ceil(minimum) : minimum <= 5 ? 5 : 10;
    }
    const rules = modelRules(modelId, {
      ...parameters,
      duration,
      mode,
      sound: silentStandard ? "off" : parameters.sound,
    });
    if (minimum !== undefined && Number(rules.duration) < minimum) {
      throw this.#failure("CONFIG_INVALID", request.correlation_id, "configure", false);
    }

    let image: string | undefined;
    if (endpoint === "image2video") {
      try {
        const dataUrls = await prepareDirectMediaDataUrls({
          build_json: (values) => ({ image: values[0]! }),
          clock: this.#dependencies.clock,
          deadline_at_ms: deadlineAtMs,
          inputs: [{
            expected_kind: "image",
            resource: request.inputs[0]!.resource,
          }],
          max_decoded_bytes: MAX_KLING_IMAGE_BYTES,
          resources: this.#dependencies.resources,
          signal,
          task_id: request.task_id,
        });
        const dataUrl = dataUrls[0];
        const prefix = "data:image/jpeg;base64,";
        if (dataUrl === undefined || !dataUrl.startsWith(prefix)) throw new TypeError();
        image = dataUrl.slice(prefix.length);
        if (
          decodedBase64Length(image) > MAX_KLING_IMAGE_BYTES ||
          !isJpegBase64(image)
        ) throw new TypeError();
      } catch (value) {
        if (value instanceof DirectMediaDataUrlStopError) {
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
    this.#throwIfStopped(signal, deadlineAtMs, request.correlation_id);

    return {
      ...(endpoint === "text2video"
        ? { aspect_ratio: request.parameters.aspect_ratio ?? canvasAspect ?? parameters.aspect_ratio }
        : { image: image! }),
      duration: rules.duration,
      external_task_id: externalTaskId,
      mode: rules.mode,
      model_name: this.#model.model_id,
      ...(parameters.negative_prompt === ""
        ? {}
        : { negative_prompt: parameters.negative_prompt }),
      prompt: request.prompt,
      ...(rules.sound === undefined ? {} : { sound: rules.sound }),
    };
  }

  async #poll(
    endpoint: KlingEndpoint,
    externalTaskRef: string,
    correlationId: string,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<AsyncDirectMediaPollResult<KlingVideoProviderResult>> {
    const response = await this.#request(
      this.#dependencies.control,
      this.#httpRequest({
        headers: { accept: "application/json" },
        method: "GET",
        operation: "read",
        path: `/v1/videos/${endpoint}/${encodeURIComponent(externalTaskRef)}`,
      }, deadlineAtMs, correlationId),
      signal,
      correlationId,
      "poll",
    );
    this.#throwForStatus(response, correlationId, "poll");
    try {
      const parsed = klingVideoPollResponseSchema.parse(
        parseKlingProviderJson(response.body),
      );
      if (parsed.code !== 0) throw new TypeError();
      if (
        parsed.data.task_id !== undefined &&
        parsed.data.task_id !== externalTaskRef
      ) throw new TypeError();
      switch (parsed.data.task_status) {
        case "submitted":
          return { kind: "pending", status: "queued" };
        case "processing":
          return { kind: "pending", status: "running" };
        case "failed":
          return {
            failure: this.#failureValue(
              "UPSTREAM_REJECTED",
              correlationId,
              "poll",
              false,
            ),
            kind: "failed",
          };
        case "succeed": {
          const url = parsed.data.task_result?.videos[0]?.url;
          if (url === undefined) throw new TypeError();
          return { kind: "succeeded", result: { url, reported_model_id: readReportedModelId(parsed.data.model_name) } };
        }
      }
    } catch (value) {
      if (value instanceof ProviderOperationError) throw value;
      throw this.#failure("OUTPUT_INVALID", correlationId, "decode", false);
    }
  }

  async #reconcile(
    endpoint: KlingEndpoint,
    externalTaskId: string,
    correlationId: string,
    signal: AbortSignal,
    deadlineAtMs: number,
  ): Promise<{ readonly external_task_ref: string } | "unknown"> {
    const response = await this.#request(
      this.#dependencies.control,
      this.#httpRequest({
        headers: { accept: "application/json" },
        method: "GET",
        operation: "read",
        path: `/v1/videos/${endpoint}`,
        query: { external_task_id: externalTaskId },
      }, deadlineAtMs, correlationId),
      signal,
      correlationId,
      "submit",
    );
    if (response.status === 404) return "unknown";
    this.#throwForStatus(response, correlationId, "submit");
    try {
      const parsed = klingVideoReconcileResponseSchema.parse(
        parseKlingProviderJson(response.body),
      );
      if (parsed.code !== 0) return "unknown";
      return { external_task_ref: parsed.data.task_id };
    } catch {
      return "unknown";
    }
  }

  async #materialize(
    providerResult: KlingVideoProviderResult,
    taskId: VideoGenerationRequest["task_id"],
    correlationId: string,
    signal: AbortSignal,
  ): Promise<DirectMediaMaterializedResult> {
    let request: DirectMediaMaterializationRequest;
    try {
      request = directMediaMaterializationRequestSchema.parse({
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
      materialized = await this.#dependencies.materializer.materialize(request, signal);
      if (signal.aborted) throw new TypeError();
    } catch {
      if (signal.aborted) {
        throw new ProviderOperationError({
          ...this.#failureValue("CANCELLED", correlationId, "cancel", false),
          retryable: true,
        });
      }
      throw this.#failure("UPSTREAM_UNAVAILABLE", correlationId, "download", true);
    }
    try {
      return verifyDirectMediaMaterializedResult(request, {
        ...materialized, ...(providerResult.reported_model_id ? {reported_model_id: providerResult.reported_model_id} : {}),
      });
    } catch {
      throw this.#failure("OUTPUT_INVALID", correlationId, "download", false);
    }
  }

  async #request(
    transport: KlingVideoHttpTransport,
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
        value.failure.adapter.id === ADAPTER.id
      ) throw value;
      if (signal.aborted) {
        throw this.#failure("CANCELLED", correlationId, "cancel", false);
      }
      if (value instanceof ProviderOperationError) {
        throw this.#failure(
          transportFailureCode(value.failure.code),
          correlationId,
          phase,
          value.failure.retryable,
        );
      }
      throw this.#failure("UPSTREAM_UNAVAILABLE", correlationId, phase, true);
    }
  }

  #httpRequest(
    input: Pick<
      ProviderMediaHttpRequest,
      "headers" | "method" | "operation" | "path"
    > & Partial<Pick<
      ProviderMediaHttpRequest,
      "json" | "klingMediaSubmission" | "query"
    >>,
    deadlineAtMs: number,
    correlationId: string,
  ): Omit<ProviderMediaHttpRequest, "multipart"> {
    return {
      credential: {
        credential_ref: this.#profile.credential_ref!,
        placements: [{ kind: "kling-jwt-hs256" }],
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
      ...(input.klingMediaSubmission === undefined
        ? {}
        : { klingMediaSubmission: input.klingMediaSubmission }),
      limits: this.#limits(deadlineAtMs, correlationId),
      method: input.method,
      operation: input.operation,
      origin: this.#profile.endpoint.kind === "https"
        ? this.#profile.endpoint.origin
        : "",
      path: input.path,
      proxy: this.#profile.endpoint.kind === "https"
        ? this.#profile.endpoint.proxy
        : null,
      ...(input.query === undefined ? {} : { query: input.query }),
      redirectPolicy: "reject",
    };
  }

  #throwForStatus(
    response: ProviderHttpResponse,
    correlationId: string,
    phase: ProviderFailurePhase,
  ): void {
    if (response.status >= 200 && response.status < 300) return;
    if (response.status === 401) {
      throw this.#failure("AUTHENTICATION_FAILED", correlationId, phase, false);
    }
    if (response.status === 403) {
      throw this.#failure("PERMISSION_DENIED", correlationId, phase, false);
    }
    if (response.status === 429) {
      throw this.#failure("RATE_LIMITED", correlationId, phase, true);
    }
    if (response.status >= 500 && response.status < 600) {
      throw this.#failure("UPSTREAM_UNAVAILABLE", correlationId, phase, true);
    }
    throw this.#failure("UPSTREAM_REJECTED", correlationId, phase, false);
  }

  #assertConfiguration(): void {
    const expected = protocolFor(this.#model.model_id);
    if (
      this.#profile.adapter.id !== ADAPTER.id ||
      this.#profile.adapter.version !== ADAPTER.version ||
      this.#profile.provider_id !== "kling" ||
      this.#profile.endpoint.kind !== "https" ||
      this.#profile.credential_kind !== "kling-access-secret" ||
      this.#profile.credential_ref === undefined ||
      this.#model.adapter.id !== ADAPTER.id ||
      this.#model.adapter.version !== ADAPTER.version ||
      this.#model.provider_id !== this.#profile.provider_id ||
      this.#model.version !== MODEL_VERSION ||
      this.#model.capabilities.length !== 1 ||
      this.#model.capabilities[0] !== "video" ||
      this.#model.input_modalities.length !== 2 ||
      this.#model.input_modalities[0] !== "text" ||
      this.#model.input_modalities[1] !== "image" ||
      this.#model.output_modalities.length !== 1 ||
      this.#model.output_modalities[0] !== "video" ||
      !this.#model.verified ||
      expected === undefined ||
      !directMediaModelBindingMatchesModel(
        this.#binding,
        this.#profile.profile_id,
        this.#model,
      ) ||
      this.#binding.protocol.capability !== "video" ||
      this.#binding.protocol.operation !== "kling-image-video" ||
      this.#binding.protocol.output_policy !== "kling-managed" ||
      this.#binding.protocol.protocol !== expected.protocol ||
      this.#binding.protocol.submission !== expected.submission ||
      this.#binding.protocol.supports_cancel ||
      this.#binding.protocol.version !== "1.0.0" ||
      canonicalProviderJson(this.#binding.protocol.input_roles) !==
        canonicalProviderJson(["first_frame"]) ||
      canonicalProviderJson(this.#binding.parameters.parameter_schema) !==
        canonicalProviderJson(klingVideoParameterValidator.parameter_schema) ||
      !snapshotContainsProfile(this.#snapshot, this.#profile) ||
      !this.#profile.models.some((entry) =>
        canonicalProviderJson(entry) === canonicalProviderJson(this.#model)
      ) ||
      !(this.#dependencies.concurrency instanceof ProviderConcurrencyRegistry) ||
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

  #assertRequest(request: VideoGenerationRequest): void {
    if (request.prompt.length > MAX_PROMPT_CHARACTERS) throw new TypeError();
    if (
      request.inputs.length > 1 ||
      (request.inputs.length === 1 && request.inputs[0]!.kind !== "first_frame")
    ) throw new TypeError();
  }

  #parameters(request: VideoGenerationRequest): KlingVideoParameters {
    const values = request.parameters as Readonly<Record<string, unknown>>;
    const parsed = this.#binding.parameters.parse(values);
    if (
      typeof parsed.aspect_ratio !== "string" ||
      typeof parsed.duration !== "number" ||
      typeof parsed.mode !== "string" ||
      typeof parsed.negative_prompt !== "string" ||
      typeof parsed.sound !== "string"
    ) throw new TypeError();
    return {
      aspect_ratio: parsed.aspect_ratio as KlingVideoParameters["aspect_ratio"],
      duration: parsed.duration,
      mode: parsed.mode as KlingVideoParameters["mode"],
      negative_prompt: parsed.negative_prompt,
      sound: parsed.sound as KlingVideoParameters["sound"],
    };
  }

  #recoveryMatches(
    recovery: DirectMediaTaskRecovery,
    request: VideoGenerationRequest,
    operation: "kling-image-video" | "kling-text-video",
  ): boolean {
    return recovery.request_digest === createHash("sha256").update(canonicalProviderJson(request)).digest("hex") && recovery.identity.task_id === request.task_id &&
      recovery.identity.model_id === this.#model.model_id &&
      recovery.identity.model_version === this.#model.version &&
      recovery.identity.profile_id === this.#profile.profile_id &&
      recovery.identity.provider_id === this.#profile.provider_id &&
      recovery.identity.snapshot_id === this.#snapshot.snapshot_id &&
      recovery.identity.protocol_digest === this.#binding.protocol.digest &&
      recovery.protocol.digest === this.#binding.protocol.digest &&
      recovery.operation === operation;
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
    if (!Number.isSafeInteger(remainingMs) || remainingMs <= 0) {
      throw this.#failure("TIMEOUT", correlationId, "connect", true);
    }
    return {
      connect_timeout_ms: Math.min(
        this.#profile.limits.connect_timeout_ms,
        remainingMs,
      ),
      first_byte_timeout_ms: Math.min(
        this.#profile.limits.first_byte_timeout_ms,
        remainingMs,
      ),
      idle_timeout_ms: Math.min(
        this.#profile.limits.idle_timeout_ms,
        remainingMs,
      ),
      total_timeout_ms: remainingMs,
    };
  }

  #deadlineAtMs(correlationId: string): number {
    const value = this.#dependencies.clock.now() +
      this.#profile.limits.total_timeout_ms;
    if (!Number.isSafeInteger(value)) {
      throw this.#failure("CONFIG_INVALID", correlationId, "configure", false);
    }
    return value;
  }

  #throwIfStopped(
    signal: AbortSignal,
    deadlineAtMs: number,
    correlationId: string,
  ): void {
    if (signal.aborted) {
      throw this.#failure("CANCELLED", correlationId, "cancel", false);
    }
    if (this.#dependencies.clock.now() >= deadlineAtMs) {
      throw this.#failure("TIMEOUT", correlationId, "connect", true);
    }
  }

  #failure(
    code: ProviderFailureCode,
    correlationId: string,
    phase: ProviderFailurePhase,
    retryable: boolean,
  ): ProviderOperationError {
    return new ProviderOperationError(
      this.#failureValue(code, correlationId, phase, retryable),
    );
  }

  #failureValue(
    code: ProviderFailureCode,
    correlationId: string,
    phase: ProviderFailurePhase,
    retryable: boolean,
  ): ProviderFailure {
    return createProviderFailure({
      adapter: ADAPTER,
      code,
      correlation_id: correlationId,
      detail: "Kling Video operation failed",
      model_id: this.#model.model_id,
      phase,
      provider_id: this.#profile.provider_id,
      retryable,
    });
  }

  #remapFailure(value: unknown, correlationId: string): ProviderOperationError {
    if (
      value instanceof ProviderOperationError &&
      value.failure.adapter.id === ADAPTER.id &&
      value.failure.adapter.version === ADAPTER.version
    ) return value;
    if (
      value instanceof ProviderOperationError &&
      value.failure.adapter.id === CORE_ADAPTER.id &&
      value.failure.adapter.version === CORE_ADAPTER.version &&
      value.failure.provider_id === CORE_PROVIDER_ID
    ) {
      switch (value.failure.code) {
        case "CANCELLED":
        case "CANCEL_UNSAFE":
          return this.#failure(
            value.failure.code,
            correlationId,
            "cancel",
            false,
          );
        case "CONFIG_INVALID":
          return this.#failure("CONFIG_INVALID", correlationId, "configure", false);
        case "SUBMISSION_UNKNOWN":
          return this.#failure("SUBMISSION_UNKNOWN", correlationId, "submit", false);
        case "TIMEOUT":
          return this.#failure("TIMEOUT", correlationId, "connect", true);
        default:
          break;
      }
    }
    return this.#failure("UPSTREAM_UNAVAILABLE", correlationId, "connect", true);
  }
}

function protocolFor(modelId: string): {
  readonly protocol: string;
  readonly submission: "async-external-id" | "async-task";
} | undefined {
  switch (modelId) {
    case "kling-v3":
      return {
        protocol: "kling-video-v3-external-id",
        submission: "async-external-id",
      };
    case "kling-v2-6":
      return { protocol: "kling-video-v2.6-task", submission: "async-task" };
    case "kling-v2-5-turbo":
      return {
        protocol: "kling-video-v2.5-turbo-task",
        submission: "async-task",
      };
    default:
      return undefined;
  }
}

function endpointFor(request: VideoGenerationRequest): KlingEndpoint {
  return request.inputs.length === 0 ? "text2video" : "image2video";
}

function canvasAspectRatio(width: number, height: number): KlingVideoParameters["aspect_ratio"] | undefined {
  if (width === height) return "1:1";
  if (width * 9 === height * 16) return "16:9";
  if (width * 16 === height * 9) return "9:16";
  return undefined;
}

function operationFor(
  endpoint: KlingEndpoint,
): "kling-image-video" | "kling-text-video" {
  return endpoint === "text2video" ? "kling-text-video" : "kling-image-video";
}

function modelRules(
  modelId: KlingModelId,
  parameters: KlingVideoParameters,
): {
  readonly duration: string;
  readonly mode: "pro" | "std";
  readonly sound?: "off" | "on";
} {
  if (modelId === "kling-v3") {
    return {
      duration: String(Math.min(Math.max(parameters.duration, 3), 15)),
      mode: parameters.mode,
      sound: parameters.sound,
    };
  }
  const duration = parameters.duration >= 8 ? "10" : "5";
  if (modelId === "kling-v2-6") {
    return {
      duration,
      mode: parameters.sound === "on" ? "pro" : parameters.mode,
      sound: parameters.sound,
    };
  }
  return { duration, mode: parameters.mode };
}

function releaseKlingSubmitBody(body: StrictJsonRecord): void {
  if (typeof body.image !== "string") return;
  (body as Record<string, unknown>).image = "";
}

function decodedBase64Length(value: string): number {
  if (value.length === 0 || value.length % 4 !== 0) throw new TypeError();
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  return (value.length / 4) * 3 - padding;
}

function isJpegBase64(value: string): boolean {
  try {
    assertCanonicalKlingJpegBase64(value);
    return true;
  } catch {
    return false;
  }
}

function transportFailureCode(code: ProviderFailureCode): ProviderFailureCode {
  switch (code) {
    case "AUTHENTICATION_FAILED":
    case "CANCELLED":
    case "CONFIG_INVALID":
    case "PERMISSION_DENIED":
    case "RATE_LIMITED":
    case "TIMEOUT":
    case "UPSTREAM_REJECTED":
    case "UPSTREAM_UNAVAILABLE":
      return code;
    default:
      return "UPSTREAM_UNAVAILABLE";
  }
}

function snapshotContainsProfile(
  snapshot: ProviderConfigSnapshot,
  profile: SafeProviderProfileV4,
): boolean {
  return snapshot.profiles.some((entry) =>
    canonicalProviderJson(entry) === canonicalProviderJson(profile)
  );
}

function safeCorrelationId(value: unknown): string {
  if (value !== null && typeof value === "object") {
    const candidate = Reflect.get(value, "correlation_id");
    if (
      typeof candidate === "string" &&
      /^correlation_[a-z0-9]{26}$/u.test(candidate)
    ) return candidate;
  }
  return FALLBACK_CORRELATION_ID;
}
