import {
  ProviderOperationError, speechRequestSchema, speechSynthesisResultSchema,
  type ModelDescriptor, type ProviderFailureCode, type ProviderFailurePhase, type SafeProviderProfileV4,
  type SpeechSynthesisPort, type SpeechSynthesisRequest, type SpeechSynthesisResult,
} from "@onepix/model-ports";
import { createProviderFailure } from "../core/failure.js";
import { type ProviderSemaphoreClock } from "../core/semaphore.js";
import { composeProviderRequestTarget } from "../http/request-target.js";
import { snapshotDirectTtsAdapterDependencies, type DirectTtsAdapterDependencies } from "../tts/adapter.js";
import {
  ARK_AGENT_PLAN_SPEECH_RESOURCE_ID, ARK_AGENT_PLAN_SPEECH_TARGET, ARK_AGENT_PLAN_SPEECH_VOICE_IDS,
  decodeArkAgentPlanSpeechResponse, pinArkAgentPlanSpeechIdentity,
} from "./speech-contracts.js";

export type ArkAgentPlanSpeechAdapterDependencies = Pick<DirectTtsAdapterDependencies, "clock" | "concurrency" | "http" | "finalizer" | "snapshot_id">;

export class ArkAgentPlanSpeechAdapter implements SpeechSynthesisPort {
  readonly #profile: SafeProviderProfileV4;
  readonly #model: ModelDescriptor;
  readonly #dependencies: DirectTtsAdapterDependencies;
  constructor(profile: SafeProviderProfileV4, model: ModelDescriptor, dependencies: ArkAgentPlanSpeechAdapterDependencies) {
    const pinned = pinArkAgentPlanSpeechIdentity(profile, model);
    this.#profile = pinned.profile; this.#model = pinned.model;
    this.#dependencies = snapshotDirectTtsAdapterDependencies(dependencies);
  }

  async synthesize(rawRequest: SpeechSynthesisRequest, signal: AbortSignal): Promise<SpeechSynthesisResult> {
    const correlation = typeof rawRequest?.correlation_id === "string" && /^correlation_[a-z0-9]{26}$/u.test(rawRequest.correlation_id) ? rawRequest.correlation_id : "correlation_00000000000000000000000000";
    const parsed = speechRequestSchema.safeParse(rawRequest);
    if (!parsed.success || !(signal instanceof AbortSignal) || !ARK_AGENT_PLAN_SPEECH_VOICE_IDS.includes(parsed.data.voice) || parsed.data.reference_audio !== undefined) throw this.#failure("CONFIG_INVALID", correlation, "configure");
    const request = parsed.data, deadline = this.#dependencies.clock.now() + this.#profile.limits.total_timeout_ms;
    const target = new URL(ARK_AGENT_PLAN_SPEECH_TARGET);
    if (!Number.isSafeInteger(deadline)) throw this.#failure("CONFIG_INVALID", correlation, "configure");
    const scope = speechStopScope(signal, deadline, this.#dependencies.clock);
    let submitted = false;
    try {
      scope.check();
      return await this.#dependencies.concurrency.run(`${this.#dependencies.snapshot_id}:${this.#profile.profile_id}:speech`, this.#profile.limits.concurrency,
        { signal: scope.signal, deadline_at_ms: deadline }, async () => {
          scope.check();
          const remaining = deadline - this.#dependencies.clock.now();
          let response;
          try {
            submitted = true;
            response = await scope.race(() => this.#dependencies.http.request({
              target: composeProviderRequestTarget(target.origin, "", target.pathname), method: "POST", operation: "non-idempotent-submit", redirectPolicy: "reject", proxy: null,
              credential: { credential_ref: this.#profile.credential_ref!, placements: [{ kind: "header-api-key", name: "x-api-key" }], purpose: { kind: "provider-http", authorization: "api-key", provider_id: this.#profile.provider_id, profile_id: this.#profile.profile_id } },
              headers: { accept: "application/json", "content-type": "application/json", "x-api-resource-id": ARK_AGENT_PLAN_SPEECH_RESOURCE_ID },
              body: new TextEncoder().encode(JSON.stringify({ req_params: { text: request.text, speaker: request.voice, audio_params: { format: "mp3", sample_rate: 24000, speech_rate: Number(((request.speed - 1) * 100).toFixed(10)) } } })),
              limits: { connect_timeout_ms: Math.min(remaining, this.#profile.limits.connect_timeout_ms), first_byte_timeout_ms: Math.min(remaining, this.#profile.limits.first_byte_timeout_ms), idle_timeout_ms: Math.min(remaining, this.#profile.limits.idle_timeout_ms), total_timeout_ms: remaining },
            }, scope.signal));
          } catch (error) {
            scope.check();
            const code = error instanceof ProviderOperationError ? safeTransportCode(error.failure.code) : "SUBMISSION_UNKNOWN";
            throw this.#failure(code, correlation, "submit");
          }
          scope.check();
          if (!Number.isSafeInteger(response.status) || response.status < 100 || response.status > 599) throw this.#failure("OUTPUT_INVALID", correlation, "decode");
          if (response.status < 200 || response.status >= 300) throw this.#failure(response.status === 401 ? "AUTHENTICATION_FAILED" : response.status === 403 ? "PERMISSION_DENIED" : response.status === 429 ? "RATE_LIMITED" : response.status >= 500 ? "UPSTREAM_UNAVAILABLE" : "UPSTREAM_REJECTED", correlation, "submit");
          let bytes: Uint8Array;
          try { bytes = decodeArkAgentPlanSpeechResponse(response.body); }
          catch { throw this.#failure("OUTPUT_INVALID", correlation, "decode"); }
          try {
            scope.check();
            let finalized;
            try { finalized = await scope.race(() => this.#dependencies.finalizer.finalize({ budget: request.budget, bytes, correlation_id: correlation, requested_format: request.format, source_audio_format: "auto", task_id: request.task_id }, scope.signal)); }
            catch { scope.check(); throw this.#failure("OUTPUT_INVALID", correlation, "decode"); }
            scope.check();
            const result = speechSynthesisResultSchema.safeParse({ ...finalized, adapter: this.#profile.adapter, diagnostics: [] });
            if (!result.success || result.data.artifact.task_id !== request.task_id || result.data.format !== request.format || result.data.duration_seconds > request.budget.max_duration_seconds) throw this.#failure("OUTPUT_INVALID", correlation, "decode");
            return Object.freeze(result.data);
          } finally { bytes.fill(0); }
        });
    } catch (error) {
      if (scope.reason()) throw this.#failure(scope.reason() === "cancel" ? "CANCELLED" : "TIMEOUT", correlation, scope.reason() === "cancel" ? "cancel" : submitted ? "submit" : "connect");
      if (error instanceof ProviderOperationError && error.failure.adapter.id === this.#profile.adapter.id && error.failure.provider_id === this.#profile.provider_id && error.failure.model_id === this.#model.model_id && error.failure.correlation_id === correlation) throw error;
      throw this.#failure("CONFIG_INVALID", correlation, "configure");
    } finally { scope.dispose(); }
  }

  #failure(code: ProviderFailureCode, correlation_id: string, phase: ProviderFailurePhase): ProviderOperationError {
    return new ProviderOperationError(createProviderFailure({ adapter: this.#profile.adapter, provider_id: this.#profile.provider_id, model_id: this.#model.model_id, correlation_id, code, phase, retryable: false, detail: "Ark Agent Plan speech operation failed" }));
  }
}

function safeTransportCode(code: ProviderFailureCode): ProviderFailureCode {
  return ["AUTHENTICATION_FAILED", "PERMISSION_DENIED", "RATE_LIMITED", "QUOTA_EXCEEDED", "NETWORK_UNAVAILABLE", "TIMEOUT", "CANCELLED", "SUBMISSION_UNKNOWN"].includes(code) ? code : "SUBMISSION_UNKNOWN";
}

function speechStopScope(parent: AbortSignal, deadline: number, clock: ProviderSemaphoreClock) {
  const controller = new AbortController();
  let reason: "cancel" | "timeout" | undefined;
  const stopped = Promise.withResolvers<never>();
  void stopped.promise.catch(() => undefined);
  const stop = (value: "cancel" | "timeout") => { if (reason) return; reason = value; controller.abort(); stopped.reject(new Error("Ark Agent Plan speech stopped")); };
  const cancel = () => stop("cancel");
  parent.addEventListener("abort", cancel, { once: true });
  const timer = clock.setTimeout(() => stop("timeout"), Math.max(0, deadline - clock.now()));
  const check = () => { if (parent.aborted) stop("cancel"); else if (clock.now() >= deadline) stop("timeout"); if (reason) throw new Error("Ark Agent Plan speech stopped"); };
  return { signal: controller.signal, reason: () => reason, check, async race<T>(operation: () => Promise<T>): Promise<T> { check(); const value = await Promise.race([Promise.resolve().then(() => { check(); return operation(); }), stopped.promise]); check(); return value; }, dispose() { clock.clearTimeout(timer); parent.removeEventListener("abort", cancel); } };
}
