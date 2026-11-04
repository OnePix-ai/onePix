import {
  audioTranscriptionRequestSchema,
  audioTranscriptionResultSchema,
  modelDescriptorSchema,
  ProviderOperationError,
  safeProviderProfileV4Schema,
  type AudioTranscriptionPort,
  type AudioTranscriptionRequest,
  type AudioTranscriptionResult,
  type ModelDescriptor,
  type ProviderFailureCode,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";

import { canonicalProviderJson } from "../core/canonical-json.js";
import { createProviderFailure } from "../core/failure.js";
import { ProviderConcurrencyRegistry, type ProviderSemaphoreClock } from "../core/semaphore.js";
import { ARK_AGENT_PLAN_ADAPTER, ARK_AGENT_PLAN_ID, ARK_AGENT_PLAN_ORIGIN } from "./catalog.js";
import { arkAgentPlanAsrLanguage, parseArkAgentPlanAsrResult } from "./asr-codec.js";
import { ARK_AGENT_PLAN_ASR_MAX_PCM_BYTES, ARK_AGENT_PLAN_ASR_MODEL, ArkAgentPlanAsrError, type ArkAgentPlanAsrAudioSource, type ArkAgentPlanAsrTransport } from "./asr-contracts.js";

export interface ArkAgentPlanAsrAdapterDependencies {
  readonly audio_source: ArkAgentPlanAsrAudioSource;
  readonly clock: ProviderSemaphoreClock;
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly snapshot_id: ProviderSnapshotId;
  readonly transport: ArkAgentPlanAsrTransport;
}

export class ArkAgentPlanAsrAdapter implements AudioTranscriptionPort {
  readonly #profile: SafeProviderProfileV4;
  readonly #model: ModelDescriptor;
  readonly #dependencies: ArkAgentPlanAsrAdapterDependencies;

  constructor(profileValue: unknown, modelValue: ModelDescriptor, dependencies: ArkAgentPlanAsrAdapterDependencies) {
    const profile = safeProviderProfileV4Schema.parse(profileValue);
    const model = modelDescriptorSchema.parse(modelValue);
    if (profile.provider_id !== ARK_AGENT_PLAN_ID || canonicalProviderJson(profile.adapter) !== canonicalProviderJson(ARK_AGENT_PLAN_ADAPTER) || profile.template_id !== ARK_AGENT_PLAN_ID || profile.template_version !== 1 || profile.endpoint.kind !== "https" || profile.endpoint.origin !== ARK_AGENT_PLAN_ORIGIN || profile.endpoint.proxy !== null || model.model_id !== ARK_AGENT_PLAN_ASR_MODEL || model.provider_id !== ARK_AGENT_PLAN_ID || canonicalProviderJson(model.adapter) !== canonicalProviderJson(profile.adapter) || !model.verified || canonicalProviderJson(model.capabilities) !== '["transcription"]' || canonicalProviderJson(model.input_modalities) !== '["audio"]' || canonicalProviderJson(model.output_modalities) !== '["text"]' || profile.models.filter(value => value.model_id === model.model_id).length !== 1 || !profile.models.some(value => canonicalProviderJson(value) === canonicalProviderJson(model)) || typeof dependencies.audio_source?.prepare !== "function" || typeof dependencies.transport?.recognize !== "function") throw new TypeError("Ark Agent Plan ASR configuration is invalid");
    this.#profile = profile;
    this.#model = model;
    this.#dependencies = Object.freeze({ ...dependencies });
  }

  async transcribe(requestValue: AudioTranscriptionRequest, signal: AbortSignal): Promise<AudioTranscriptionResult> {
    const correlationId = /^correlation_[a-z0-9]{26}$/u.test(requestValue?.correlation_id) ? requestValue.correlation_id : "correlation_00000000000000000000000000";
    const parsed = audioTranscriptionRequestSchema.safeParse(requestValue);
    if (!parsed.success || !this.#profile.enabled || this.#profile.credential_kind !== "bearer" || this.#profile.credential_ref === undefined || parsed.data.selection.profile_id !== this.#profile.profile_id || parsed.data.selection.provider_id !== this.#profile.provider_id || parsed.data.selection.model_id !== this.#model.model_id) throw this.#failure("CAPABILITY_UNAVAILABLE", correlationId, "configure");
    const request = parsed.data;
    try { arkAgentPlanAsrLanguage(request.language_hints); } catch { throw this.#failure("CAPABILITY_UNAVAILABLE", correlationId, "configure"); }
    const deadline = this.#dependencies.clock.now() + this.#profile.limits.total_timeout_ms;
    if (!Number.isSafeInteger(deadline)) throw this.#failure("CONFIG_INVALID", correlationId, "configure");
    try {
      return await this.#dependencies.concurrency.run(`${this.#dependencies.snapshot_id}:${this.#profile.profile_id}:transcription`, this.#profile.limits.concurrency, { deadline_at_ms: deadline, signal }, () => this.#recognize(request, signal, deadline));
    } catch (error) {
      if (error instanceof ProviderOperationError && error.failure.provider_id === this.#profile.provider_id) throw error;
      const code = signal.aborted ? "CANCELLED" : error instanceof ArkAgentPlanAsrError ? error.code : error instanceof ProviderOperationError ? error.failure.code : "UPSTREAM_UNAVAILABLE";
      throw this.#failure(code, correlationId, code === "CANCELLED" ? "cancel" : "submit");
    }
  }

  async #recognize(request: AudioTranscriptionRequest, parent: AbortSignal, deadline: number): Promise<AudioTranscriptionResult> {
    const controller = new AbortController();
    let audio: Uint8Array | undefined;
    let expired = false;
    let rejectStop!: (error: unknown) => void;
    const stopped = new Promise<never>((_resolve, reject) => { rejectStop = reject; });
    const abort = () => { controller.abort(); rejectStop(new ArkAgentPlanAsrError(expired ? "TIMEOUT" : "CANCELLED")); };
    parent.addEventListener("abort", abort, { once: true });
    const remaining = deadline - this.#dependencies.clock.now();
    const timer = this.#dependencies.clock.setTimeout(() => { expired = true; abort(); }, Math.max(0, remaining));
    try {
      if (parent.aborted || remaining <= 0) { expired = remaining <= 0 && !parent.aborted; abort(); }
      const prepared = Promise.resolve().then(() => {
        controller.signal.throwIfAborted();
        return this.#dependencies.audio_source.prepare({ audio: request.audio, task_id: request.task_id, correlation_id: request.correlation_id, deadline_at_ms: deadline }, controller.signal);
      });
      prepared.then(bytes => { if (controller.signal.aborted && bytes instanceof Uint8Array) bytes.fill(0); }, () => undefined);
      try { audio = await Promise.race([prepared, stopped]); }
      catch (error) { if (controller.signal.aborted) throw new ArkAgentPlanAsrError(expired ? "TIMEOUT" : "CANCELLED"); if (error instanceof ArkAgentPlanAsrError) throw error; throw new ArkAgentPlanAsrError("CONFIG_INVALID"); }
      if (!(audio instanceof Uint8Array) || audio.byteLength === 0 || audio.byteLength % 2 !== 0 || audio.byteLength > ARK_AGENT_PLAN_ASR_MAX_PCM_BYTES) throw new ArkAgentPlanAsrError("CONFIG_INVALID");
      const payload = await Promise.race([Promise.resolve().then(() => {
        controller.signal.throwIfAborted();
        return this.#dependencies.transport.recognize({
          audio: audio!,
          ...(request.prompt === undefined ? {} : { context: request.prompt }),
          ...(request.language_hints.length === 0 ? {} : { language: arkAgentPlanAsrLanguage(request.language_hints)! }),
          connect_timeout_ms: Math.min(this.#profile.limits.connect_timeout_ms, remaining),
          first_byte_timeout_ms: Math.min(this.#profile.limits.first_byte_timeout_ms, remaining),
          idle_timeout_ms: Math.min(this.#profile.limits.idle_timeout_ms, remaining),
          deadline_at_ms: deadline,
          credential: { credential_ref: this.#profile.credential_ref!, placements: [{ kind: "header-api-key", name: "x-api-key" }], purpose: { authorization: "api-key", kind: "provider-http", profile_id: this.#profile.profile_id, provider_id: this.#profile.provider_id } },
        }, controller.signal);
      }), stopped]);
      if (parent.aborted || expired || this.#dependencies.clock.now() >= deadline) throw new ArkAgentPlanAsrError(parent.aborted ? "CANCELLED" : "TIMEOUT");
      try {
        return audioTranscriptionResultSchema.parse({ adapter: this.#profile.adapter, diagnostics: [], transcript: parseArkAgentPlanAsrResult(payload).transcript });
      } catch { throw new ArkAgentPlanAsrError("OUTPUT_INVALID"); }
    } finally {
      this.#dependencies.clock.clearTimeout(timer);
      parent.removeEventListener("abort", abort);
      controller.abort();
      audio?.fill(0);
    }
  }

  #failure(code: ProviderFailureCode, correlation_id: string, phase: "configure" | "cancel" | "submit"): ProviderOperationError {
    return new ProviderOperationError(createProviderFailure({ adapter: this.#profile.adapter, provider_id: this.#profile.provider_id, model_id: this.#model.model_id, correlation_id, code, detail: "Provider operation failed", phase, retryable: false }));
  }
}
