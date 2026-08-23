import {
  realtimeSpeechAudioChunkSchema,
  realtimeSpeechSessionConfigSchema,
  safeProviderProfileV4Schema,
  type CredentialRequest,
  type ModelDescriptor,
  type RealtimeSpeechAudioChunk,
  type RealtimeSpeechEvent,
  type RealtimeSpeechPort,
  type RealtimeSpeechSessionConfig,
  type RealtimeSpeechSessionPort,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";

import { canonicalProviderJson } from "../core/canonical-json.js";
import { pinLlmModel } from "../llm/runtime-snapshot.js";
import { TOKEN_PLAN_ORIGIN, tokenPlanModelBindingFor } from "./catalog.js";
import {
  decodeTokenPlanRealtimeHandshake,
  decodeTokenPlanRealtimeServerEvent,
  encodeTokenPlanRealtimeAudioAppend,
  encodeTokenPlanRealtimeInputCommit,
  encodeTokenPlanRealtimeSessionUpdate,
} from "./realtime-codec.js";

const REALTIME_PATH = "/api-ws/v1/realtime";
const MAX_BUFFERED_BYTES = 262_144;

export interface TokenPlanRealtimeSocketOpenInput {
  readonly connect_timeout_ms: number;
  readonly credential: CredentialRequest;
  readonly signal: AbortSignal;
  readonly target: URL;
}

export interface TokenPlanRealtimeSocket {
  readonly buffered_amount: number;
  close(): Promise<void>;
  receive(signal: AbortSignal): Promise<string | Uint8Array>;
  send(frame: string, signal: AbortSignal): Promise<void>;
}

export interface TokenPlanRealtimeSocketFactory {
  open(input: TokenPlanRealtimeSocketOpenInput): Promise<TokenPlanRealtimeSocket>;
}

export interface TokenPlanRealtimeAdapterDependencies {
  readonly protocol_verified: boolean;
  readonly socket_factory: TokenPlanRealtimeSocketFactory;
}

export class TokenPlanRealtimeAdapter implements RealtimeSpeechPort {
  readonly #dependencies: TokenPlanRealtimeAdapterDependencies;
  readonly #model: ModelDescriptor;
  readonly #profile: SafeProviderProfileV4;

  constructor(
    profileValue: unknown,
    modelValue: unknown,
    dependenciesValue: TokenPlanRealtimeAdapterDependencies,
  ) {
    try {
      const profile = safeProviderProfileV4Schema.parse(profileValue) as SafeProviderProfileV4;
      const model = pinLlmModel(modelValue);
      const matches = profile.models.filter(({ model_id }) => model_id === model.model_id);
      const binding = tokenPlanModelBindingFor(model.model_id);
      if (
        profile.adapter.id !== "aliyun-token-plan" ||
        profile.adapter.version !== "1.0.0" ||
        profile.provider_id !== "aliyun-token-plan" ||
        profile.template_id !== "aliyun-token-plan-personal" ||
        profile.template_version !== 1 ||
        profile.endpoint.kind !== "https" ||
        profile.endpoint.origin !== TOKEN_PLAN_ORIGIN ||
        profile.endpoint.proxy !== null ||
        matches.length !== 1 ||
        canonicalProviderJson(matches[0]) !== canonicalProviderJson(model) ||
        !model.capabilities.includes("realtime-speech") ||
        !binding.protocols.includes("dashscope-realtime") ||
        typeof dependenciesValue?.protocol_verified !== "boolean" ||
        typeof dependenciesValue.socket_factory?.open !== "function"
      ) throw unavailable();
      this.#profile = profile;
      this.#model = model;
      this.#dependencies = Object.freeze({
        protocol_verified: dependenciesValue.protocol_verified,
        socket_factory: dependenciesValue.socket_factory,
      });
    } catch {
      throw unavailable();
    }
  }

  async openSession(
    configValue: RealtimeSpeechSessionConfig,
    signal: AbortSignal,
  ): Promise<RealtimeSpeechSessionPort> {
    throwIfAborted(signal);
    let socket: TokenPlanRealtimeSocket | undefined;
    try {
      const config = realtimeSpeechSessionConfigSchema.parse(configValue);
      if (
        !this.#dependencies.protocol_verified ||
        !this.#profile.enabled ||
        !this.#model.verified ||
        this.#profile.credential_kind !== "bearer" ||
        this.#profile.credential_ref === undefined ||
        config.selection.profile_id !== this.#profile.profile_id ||
        config.selection.provider_id !== this.#profile.provider_id ||
        config.selection.model_id !== this.#model.model_id
      ) throw unavailable();

      const target = realtimeTarget(this.#model.model_id);
      const credential: CredentialRequest = Object.freeze({
        credential_ref: this.#profile.credential_ref,
        placements: Object.freeze([{ kind: "bearer" as const }]),
        purpose: Object.freeze({
          authorization: "bearer" as const,
          kind: "provider-http" as const,
          profile_id: this.#profile.profile_id,
          provider_id: this.#profile.provider_id,
        }),
      });
      socket = await this.#dependencies.socket_factory.open(Object.freeze({
        connect_timeout_ms: this.#profile.limits.connect_timeout_ms,
        credential,
        signal,
        target,
      }));
      assertSocket(socket);
      decodeTokenPlanRealtimeHandshake(
        await socket.receive(signal),
        "session.created",
        this.#model.model_id,
      );
      await socket.send(encodeTokenPlanRealtimeSessionUpdate(config), signal);
      decodeTokenPlanRealtimeHandshake(
        await socket.receive(signal),
        "session.updated",
        this.#model.model_id,
      );
      throwIfAborted(signal);
      return new TokenPlanRealtimeSession(socket, config, signal);
    } catch (error) {
      try {
        await socket?.close();
      } catch {
        // The fixed public failure below is authoritative.
      }
      if (isAbortError(error)) throw error;
      throw unavailable();
    }
  }
}

class TokenPlanRealtimeSession implements RealtimeSpeechSessionPort {
  readonly #config: RealtimeSpeechSessionConfig;
  readonly #controller = new AbortController();
  readonly #events = new RealtimeEventQueue();
  readonly #parentAbort: () => void;
  readonly #parentSignal: AbortSignal;
  readonly #socket: TokenPlanRealtimeSocket;
  readonly #timer: ReturnType<typeof setTimeout>;
  #closed = false;
  #finished = false;
  #sequence = 0;

  constructor(
    socket: TokenPlanRealtimeSocket,
    config: RealtimeSpeechSessionConfig,
    parentSignal: AbortSignal,
  ) {
    this.#socket = socket;
    this.#config = config;
    this.#parentSignal = parentSignal;
    this.#parentAbort = () => { void this.close(); };
    parentSignal.addEventListener("abort", this.#parentAbort, { once: true });
    this.#timer = setTimeout(() => {
      if (this.#closed) return;
      this.#events.push({ code: "timeout", type: "error" });
      void this.close();
    }, config.max_session_duration_ms);
    this.#timer.unref?.();
    queueMicrotask(() => { void this.#pump(); });
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    clearTimeout(this.#timer);
    this.#parentSignal.removeEventListener("abort", this.#parentAbort);
    this.#controller.abort();
    try {
      await this.#socket.close();
    } finally {
      this.#events.complete();
    }
  }

  events(): AsyncIterable<RealtimeSpeechEvent> {
    return this.#events;
  }

  async finishInput(signal: AbortSignal): Promise<void> {
    this.#assertOpen(signal);
    if (this.#finished) return;
    this.#finished = true;
    if (this.#config.turn_detection !== "push_to_talk") return;
    for (const frame of encodeTokenPlanRealtimeInputCommit()) {
      await this.#socket.send(frame, signal);
    }
  }

  async sendAudio(
    chunkValue: RealtimeSpeechAudioChunk,
    signal: AbortSignal,
  ): Promise<void> {
    this.#assertOpen(signal);
    let chunk: RealtimeSpeechAudioChunk;
    try {
      chunk = realtimeSpeechAudioChunkSchema.parse(chunkValue);
    } catch {
      throw new Error("token_plan_realtime_audio_invalid");
    }
    if (
      this.#finished ||
      chunk.sequence !== this.#sequence ||
      chunk.bytes.byteLength > this.#config.max_input_chunk_bytes
    ) throw new Error("token_plan_realtime_sequence_invalid");
    if (this.#socket.buffered_amount > MAX_BUFFERED_BYTES) {
      throw new Error("token_plan_realtime_backpressure");
    }
    await this.#socket.send(
      encodeTokenPlanRealtimeAudioAppend(chunk.bytes),
      signal,
    );
    this.#sequence += 1;
    this.#events.push({ sequence: chunk.sequence, type: "input.accepted" });
  }

  #assertOpen(signal: AbortSignal): void {
    throwIfAborted(signal);
    if (this.#closed) throw new Error("token_plan_realtime_session_closed");
  }

  async #pump(): Promise<void> {
    try {
      while (!this.#closed) {
        const decoded = decodeTokenPlanRealtimeServerEvent(
          await this.#socket.receive(this.#controller.signal),
        );
        if (decoded !== undefined) this.#events.push(decoded);
      }
    } catch (error) {
      if (!this.#closed && !isAbortError(error)) {
        this.#events.push({ code: "protocol_error", type: "error" });
        await this.close();
      }
    }
  }
}

class RealtimeEventQueue implements AsyncIterable<RealtimeSpeechEvent> {
  readonly #values: RealtimeSpeechEvent[] = [];
  readonly #waiters: Array<(result: IteratorResult<RealtimeSpeechEvent>) => void> = [];
  #completed = false;

  complete(): void {
    if (this.#completed) return;
    this.#completed = true;
    while (this.#values.length === 0 && this.#waiters.length > 0) {
      this.#waiters.shift()!({ done: true, value: undefined });
    }
  }

  push(event: RealtimeSpeechEvent): void {
    if (this.#completed) return;
    const waiter = this.#waiters.shift();
    if (waiter === undefined) this.#values.push(event);
    else waiter({ done: false, value: event });
  }

  [Symbol.asyncIterator](): AsyncIterator<RealtimeSpeechEvent> {
    return {
      next: () => {
        const value = this.#values.shift();
        if (value !== undefined) return Promise.resolve({ done: false, value });
        if (this.#completed) {
          return Promise.resolve({ done: true, value: undefined });
        }
        return new Promise((resolve) => this.#waiters.push(resolve));
      },
    };
  }
}

function realtimeTarget(modelId: string): URL {
  const target = new URL(TOKEN_PLAN_ORIGIN);
  target.protocol = "wss:";
  target.pathname = REALTIME_PATH;
  target.search = "";
  target.searchParams.set("model", modelId);
  return target;
}

function assertSocket(value: TokenPlanRealtimeSocket): void {
  if (
    value === null ||
    typeof value !== "object" ||
    typeof value.close !== "function" ||
    typeof value.receive !== "function" ||
    typeof value.send !== "function" ||
    !Number.isSafeInteger(value.buffered_amount) ||
    value.buffered_amount < 0
  ) throw unavailable();
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException("Realtime speech aborted", "AbortError");
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

function unavailable(): Error {
  return new Error("token_plan_realtime_unavailable");
}
