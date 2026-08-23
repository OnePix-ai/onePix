import { describe, expect, it } from "vitest";

import {
  safeProviderProfileV4Schema,
  type ModelDescriptor,
  type RealtimeSpeechEvent,
} from "@onepix/model-ports";

import {
  decodeTokenPlanRealtimeServerEvent,
  encodeTokenPlanRealtimeAudioAppend,
  encodeTokenPlanRealtimeSessionUpdate,
  TokenPlanRealtimeAdapter,
  type TokenPlanRealtimeSocket,
  type TokenPlanRealtimeSocketFactory,
  type TokenPlanRealtimeSocketOpenInput,
} from "@onepix/provider-adapters";

const PROFILE_ID = "provider_profile_01j00000000000000000000000";
const MODEL: ModelDescriptor = {
  adapter: { id: "aliyun-token-plan", version: "1.0.0" },
  capabilities: ["realtime-speech"],
  input_modalities: ["audio", "text"],
  model_id: "qwen-audio-3.0-realtime-plus",
  output_modalities: ["audio", "text"],
  parameter_schema: {},
  provider_id: "aliyun-token-plan",
  verified: true,
  version: "2026-08-23",
};
const PROFILE = safeProviderProfileV4Schema.parse({
  adapter: MODEL.adapter,
  alias: "Token Plan",
  config: {},
  credential_kind: "bearer",
  credential_ref: "credential_01j00000000000000000000000",
  display_name: "Alibaba Cloud Model Studio Token Plan Personal",
  enabled: true,
  endpoint: {
    kind: "https",
    origin: "https://token-plan.cn-beijing.maas.aliyuncs.com",
    proxy: null,
  },
  limits: {
    concurrency: 2,
    connect_timeout_ms: 5_000,
    first_byte_timeout_ms: 30_000,
    idle_timeout_ms: 30_000,
    max_attempts: 3,
    retry_base_delay_ms: 250,
    retry_max_delay_ms: 5_000,
    total_timeout_ms: 60_000,
  },
  models: [MODEL],
  profile_id: PROFILE_ID,
  provider_id: "aliyun-token-plan",
  result_origins: ["https://dashscope-result.oss-cn-hangzhou.aliyuncs.com"],
  template_id: "aliyun-token-plan-personal",
  template_version: 1,
});

const CONFIG = {
  correlation_id: `correlation_${"a".repeat(26)}`,
  input_audio_format: "pcm16",
  input_sample_rate_hz: 16_000,
  max_input_chunk_bytes: 3_200,
  max_session_duration_ms: 300_000,
  output_audio_format: "pcm16",
  output_sample_rate_hz: 24_000,
  selection: {
    model_id: MODEL.model_id,
    profile_id: PROFILE_ID,
    provider_id: MODEL.provider_id,
  },
  task_id: `task_${"b".repeat(26)}`,
  turn_detection: "push_to_talk",
  voice: "longanqian",
} as const;

class FakeSocket implements TokenPlanRealtimeSocket {
  buffered_amount = 0;
  closeCalls = 0;
  readonly sent: string[] = [];
  readonly #frames: (string | Uint8Array)[] = [];
  readonly #waiters: Array<{
    reject(error: unknown): void;
    resolve(frame: string | Uint8Array): void;
  }> = [];

  close(): Promise<void> {
    this.closeCalls += 1;
    while (this.#waiters.length > 0) {
      this.#waiters.shift()!.reject(new DOMException("closed", "AbortError"));
    }
    return Promise.resolve();
  }

  push(value: unknown): void {
    const frame = typeof value === "string" || value instanceof Uint8Array
      ? value
      : JSON.stringify(value);
    const waiter = this.#waiters.shift();
    if (waiter === undefined) this.#frames.push(frame);
    else waiter.resolve(frame);
  }

  receive(signal: AbortSignal): Promise<string | Uint8Array> {
    const frame = this.#frames.shift();
    if (frame !== undefined) return Promise.resolve(frame);
    return new Promise((resolve, reject) => {
      const abort = () => reject(new DOMException("aborted", "AbortError"));
      if (signal.aborted) return abort();
      signal.addEventListener("abort", abort, { once: true });
      this.#waiters.push({
        reject,
        resolve(value) {
          signal.removeEventListener("abort", abort);
          resolve(value);
        },
      });
    });
  }

  send(frame: string, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(new DOMException("aborted", "AbortError"));
    this.sent.push(frame);
    return Promise.resolve();
  }
}

class FakeSocketFactory implements TokenPlanRealtimeSocketFactory {
  readonly calls: TokenPlanRealtimeSocketOpenInput[] = [];

  constructor(readonly socket: FakeSocket) {}

  open(input: TokenPlanRealtimeSocketOpenInput): Promise<TokenPlanRealtimeSocket> {
    this.calls.push(input);
    return Promise.resolve(this.socket);
  }
}

function adapter(socket: FakeSocket, protocolVerified = true) {
  return new TokenPlanRealtimeAdapter(PROFILE, MODEL, {
    protocol_verified: protocolVerified,
    socket_factory: new FakeSocketFactory(socket),
  });
}

async function open(socket: FakeSocket, protocolVerified = true) {
  socket.push({
    event_id: "event-created",
    session: { model: MODEL.model_id, object: "realtime.session" },
    type: "session.created",
  });
  socket.push({
    event_id: "event-updated",
    session: { model: MODEL.model_id, object: "realtime.session" },
    type: "session.updated",
  });
  return adapter(socket, protocolVerified).openSession(
    CONFIG,
    new AbortController().signal,
  );
}

describe("Alibaba Token Plan realtime speech", () => {
  it("encodes only the documented closed client frames and safe server events", () => {
    expect(JSON.parse(encodeTokenPlanRealtimeSessionUpdate(CONFIG))).toEqual({
      session: {
        input_audio_format: "pcm",
        modalities: ["text", "audio"],
        output_audio_format: "pcm",
        turn_detection: null,
        voice: "longanqian",
      },
      type: "session.update",
    });
    expect(JSON.parse(encodeTokenPlanRealtimeAudioAppend(
      new Uint8Array([0, 1, 2, 3]),
    ))).toEqual({
      audio: "AAECAw==",
      type: "input_audio_buffer.append",
    });
    expect(decodeTokenPlanRealtimeServerEvent(JSON.stringify({
      delta: "你好",
      event_id: "event-delta",
      raw_provider_payload: "discarded",
      type: "response.audio_transcript.delta",
    }))).toEqual({ text: "你好", type: "transcript.delta" });
    expect(decodeTokenPlanRealtimeServerEvent(JSON.stringify({
      delta: "AAE=",
      event_id: "event-audio",
      type: "response.audio.delta",
    }))).toEqual({ bytes: new Uint8Array([0, 1]), type: "audio.delta" });
    expect(() => decodeTokenPlanRealtimeServerEvent("not-json"))
      .toThrow("token_plan_realtime_protocol_invalid");
    expect(() => decodeTokenPlanRealtimeServerEvent(JSON.stringify({
      event_id: "event-unknown",
      type: "provider.private.event",
    }))).toThrow("token_plan_realtime_protocol_invalid");
  });

  it("opens the exact Beijing endpoint and streams only sanitized model events", async () => {
    const socket = new FakeSocket();
    const factory = new FakeSocketFactory(socket);
    const realtime = new TokenPlanRealtimeAdapter(PROFILE, MODEL, {
      protocol_verified: true,
      socket_factory: factory,
    });
    socket.push({
      event_id: "event-created",
      session: { model: MODEL.model_id, object: "realtime.session" },
      type: "session.created",
    });
    socket.push({
      event_id: "event-updated",
      session: { model: MODEL.model_id, object: "realtime.session" },
      type: "session.updated",
    });
    const session = await realtime.openSession(CONFIG, new AbortController().signal);

    expect(factory.calls).toHaveLength(1);
    expect(factory.calls[0]?.target.href).toBe(
      "wss://token-plan.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime?model=qwen-audio-3.0-realtime-plus",
    );
    expect(factory.calls[0]?.target.searchParams.getAll("model"))
      .toEqual([MODEL.model_id]);
    expect(factory.calls[0]?.target.href).not.toContain("credential");
    expect(factory.calls[0]?.credential).toMatchObject({
      credential_ref: PROFILE.credential_ref,
      placements: [{ kind: "bearer" }],
    });
    expect(JSON.parse(socket.sent[0]!)).toMatchObject({ type: "session.update" });

    const events = session.events()[Symbol.asyncIterator]();
    await session.sendAudio({
      bytes: new Uint8Array([0, 1, 2, 3]),
      sequence: 0,
    }, new AbortController().signal);
    await expect(events.next()).resolves.toEqual({
      done: false,
      value: { sequence: 0, type: "input.accepted" },
    });
    socket.push({
      event_id: "event-transcript",
      text: "你好",
      type: "conversation.item.input_audio_transcription.delta",
    });
    socket.push({
      event_id: "event-completed",
      transcript: "你好世界",
      type: "conversation.item.input_audio_transcription.completed",
    });
    socket.push({
      delta: "AAE=",
      event_id: "event-audio",
      type: "response.audio.delta",
    });
    socket.push({
      event_id: "event-done",
      response: { status: "completed" },
      type: "response.done",
    });
    const received: RealtimeSpeechEvent[] = [];
    for (let index = 0; index < 4; index += 1) {
      received.push((await events.next()).value!);
    }
    expect(received).toEqual([
      { text: "你好", type: "transcript.delta" },
      { text: "你好世界", type: "transcript.completed" },
      { bytes: new Uint8Array([0, 1]), type: "audio.delta" },
      { type: "response.completed" },
    ]);

    await session.finishInput(new AbortController().signal);
    expect(socket.sent.slice(-2).map((frame) => JSON.parse(frame))).toEqual([
      { type: "input_audio_buffer.commit" },
      { type: "response.create" },
    ]);
    await session.close();
    await session.close();
    expect(socket.closeCalls).toBe(1);
  });

  it("fails closed before I/O without protocol evidence and on sequence/backpressure drift", async () => {
    const disabledSocket = new FakeSocket();
    await expect(adapter(disabledSocket, false).openSession(
      CONFIG,
      new AbortController().signal,
    )).rejects.toThrow("token_plan_realtime_unavailable");

    const socket = new FakeSocket();
    const session = await open(socket);
    await expect(session.sendAudio({
      bytes: new Uint8Array([0, 1]),
      sequence: 1,
    }, new AbortController().signal)).rejects.toThrow("token_plan_realtime_sequence_invalid");
    socket.buffered_amount = 262_145;
    await expect(session.sendAudio({
      bytes: new Uint8Array([0, 1]),
      sequence: 0,
    }, new AbortController().signal)).rejects.toThrow("token_plan_realtime_backpressure");
    await session.close();
  });

  it("maps malformed provider frames to one sanitized protocol error and closes", async () => {
    const socket = new FakeSocket();
    const session = await open(socket);
    const events = session.events()[Symbol.asyncIterator]();
    socket.push("Authorization: Bearer sk-sp-private-value");

    await expect(events.next()).resolves.toEqual({
      done: false,
      value: { code: "protocol_error", type: "error" },
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(socket.closeCalls).toBe(1);
  });
});
