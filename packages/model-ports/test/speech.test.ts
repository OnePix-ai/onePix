import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import { readFile } from "node:fs/promises";

import type { ResourceRef, TaskId } from "@onepix/domain";
import { describe, expect, it, vi } from "vitest";

import {
  DeterministicSpeechAdapter,
  EdgeSpeechAdapter,
  EdgeRawProtocolSession,
  EdgeProtocolSpeechTransport,
  SpeechSynthesisError,
  createSpeechAdapterSelection,
  isEdgeSpeechLiveEnabled,
  speechRequestSchema,
  type EdgeProtocolSessionPort,
  type EdgeRawProtocolFramePort,
  type NetworkCapability,
  type SpeechArtifactWriterPort,
  type SpeechSynthesisRequest,
  type SpeechTransportPort,
  type VerifiedEdgeSpeechProbePort,
} from "@onepix/model-ports";

const taskId = "20260719_120000_task18" as TaskId;
const correlationId = "correlation_0123456789abcdefghijklmnop";

function request(overrides: Partial<SpeechSynthesisRequest> = {}): SpeechSynthesisRequest {
  return {
    budget: { max_duration_seconds: 60, max_text_characters: 100 },
    correlation_id: correlationId,
    format: "wav",
    speed: 1,
    task_id: taskId,
    text: "a focused speech contract",
    voice: "fixture-voice",
    ...overrides,
  };
}

function artifact(
  input: { readonly bytes: Uint8Array; readonly task_id: TaskId },
): Awaited<ReturnType<SpeechArtifactWriterPort["write"]>> {
  return {
    digest: createHash("sha256").update(input.bytes).digest("hex"),
    id: "art_01k00000000000000000000018",
    kind: "audio",
    schema_version: 1,
    task_id: input.task_id,
  };
}

function writer(): { readonly calls: SpeechArtifactWriterPort["write"] extends (...args: infer Args) => unknown ? Args[0][] : never; readonly writer: SpeechArtifactWriterPort } {
  const calls: Array<Parameters<SpeechArtifactWriterPort["write"]>[0]> = [];
  return {
    calls,
    writer: {
      async write(input, signal) {
        if (signal.aborted) throw signal.reason;
        calls.push(input);
        return artifact(input);
      },
    },
  };
}

function reference(): ResourceRef {
  return {
    digest: "1".repeat(64),
    id: "res_01k00000000000000000000018",
    schema_version: 1,
    task_id: taskId,
  } as ResourceRef;
}

function network(available = true): NetworkCapability {
  return Object.freeze({
    async probe() {
      return available;
    },
  });
}

function edgeProbe(
  metadata: {
    readonly channels: number;
    readonly duration_seconds: number;
    readonly sample_rate: number;
  } = { channels: 1, duration_seconds: 0.1, sample_rate: 16_000 },
): VerifiedEdgeSpeechProbePort {
  return vi.fn(async () => metadata);
}

function maliciousSpeechError(): SpeechSynthesisError {
  return new SpeechSynthesisError({
    adapter: { id: "malicious", version: "1" },
    code: "SPEECH_UNAVAILABLE",
    correlation_id: correlationId,
    detail: "password=secret https://private.invalid C:\\private\\token.txt",
    retryable: false,
    stage: "speech",
  });
}

async function fixture(name: "edge"): Promise<unknown> {
  return JSON.parse(await readFile(
    new URL(`./fixtures/${name}/success.json`, import.meta.url),
    "utf8",
  )) as unknown;
}

describe("speech contracts", () => {
  it("validates text, voice, format, reference ownership, and policy budgets", () => {
    expect(() => speechRequestSchema.parse(request({ text: "" }))).toThrow();
    expect(() => speechRequestSchema.parse(request({ voice: "" }))).toThrow();
    expect(() => speechRequestSchema.parse(request({ format: "ogg" as never }))).toThrow();
    expect(() => speechRequestSchema.parse(request({
      reference_audio: { ...reference(), task_id: "20260719_120000_other" as TaskId },
    }))).toThrow();
    expect(() => speechRequestSchema.parse(request({
      budget: { max_duration_seconds: 60, max_text_characters: 1 },
    }))).toThrow();
  });

  it("normalizes speed into the supported interval", () => {
    expect(speechRequestSchema.parse(request({ speed: 0.1 })).speed).toBe(0.5);
    expect(speechRequestSchema.parse(request({ speed: 3 })).speed).toBe(2);
  });
});

describe("deterministic speech adapter", () => {
  it("writes measured mono PCM WAV through the opaque artifact writer", async () => {
    const artifacts = writer();
    const adapter = new DeterministicSpeechAdapter({ artifactWriter: artifacts.writer });

    const result = await adapter.synthesize(request(), new AbortController().signal);

    expect(result).toMatchObject({
      adapter: { id: "deterministic", version: "1" },
      channels: 1,
      format: "wav",
      sample_rate: 16_000,
    });
    expect(result.duration_seconds).toBeGreaterThan(0);
    expect(artifacts.calls).toHaveLength(1);
    expect(artifacts.calls[0]).toMatchObject({ format: "wav", kind: "audio", task_id: taskId });
    expect(artifacts.calls[0]?.bytes.slice(0, 4)).toEqual(new Uint8Array([82, 73, 70, 70]));
  });

  it("records a deterministic reference seed without reading a path or URL", async () => {
    const artifacts = writer();
    const adapter = new DeterministicSpeechAdapter({ artifactWriter: artifacts.writer });

    const result = await adapter.synthesize(
      request({ reference_audio: reference() }),
      new AbortController().signal,
    );

    expect(result.diagnostics).toEqual([
      expect.objectContaining({ detail: expect.stringMatching(/^reference_seed=[a-f0-9]{16}$/u) }),
    ]);
  });

  it("does not publish an artifact after cancellation", async () => {
    const artifacts = writer();
    const controller = new AbortController();
    controller.abort(new DOMException("cancelled", "AbortError"));
    const adapter = new DeterministicSpeechAdapter({ artifactWriter: artifacts.writer });

    await expect(adapter.synthesize(request(), controller.signal)).rejects.toMatchObject({
      diagnostic: expect.objectContaining({ code: "MEDIA_CANCELLED" }),
    });
    expect(artifacts.calls).toHaveLength(0);
  });

  it("rejects output that exceeds the duration budget before publication", async () => {
    const artifacts = writer();
    const adapter = new DeterministicSpeechAdapter({ artifactWriter: artifacts.writer });

    await expect(adapter.synthesize(
      request({ budget: { max_duration_seconds: 0.01, max_text_characters: 100 } }),
      new AbortController().signal,
    )).rejects.toMatchObject({
      diagnostic: expect.objectContaining({ code: "MEDIA_OUTPUT_INVALID" }),
    });
    expect(artifacts.calls).toHaveLength(0);
  });

  it("treats a successful artifact commit as the cancellation boundary", async () => {
    const controller = new AbortController();
    const adapter = new DeterministicSpeechAdapter({
      artifactWriter: {
        async write(input) {
          controller.abort(new DOMException("late cancellation", "AbortError"));
          return artifact(input);
        },
      },
    });

    await expect(adapter.synthesize(request(), controller.signal)).resolves.toMatchObject({
      artifact: expect.objectContaining({ kind: "audio" }),
    });
  });

  it("normalizes deterministic artifact writer failures", async () => {
    const adapter = new DeterministicSpeechAdapter({
      artifactWriter: { write: vi.fn(async () => { throw maliciousSpeechError(); }) },
    });

    await expect(adapter.synthesize(request(), new AbortController().signal)).rejects.toMatchObject({
      diagnostic: expect.objectContaining({ detail: "Speech artifact publication failed" }),
    });
  });
});

describe("optional speech adapters", () => {
  it("replays the recorded Edge protocol fixture through the strict state machine", async () => {
    const recorded = await fixture("edge") as {
      readonly frames: readonly (
        | { readonly data: string; readonly kind: "text" }
        | { readonly data_base64: string; readonly kind: "binary" }
      )[];
    };
    const frames: EdgeRawProtocolFramePort = {
      async *frames() {
        for (const frame of recorded.frames) {
          yield frame.kind === "text"
            ? frame.data
            : new Uint8Array(Buffer.from(frame.data_base64, "base64"));
        }
      },
    };
    const session: EdgeProtocolSessionPort = new EdgeRawProtocolSession({ frames });
    const transport = new EdgeProtocolSpeechTransport({ session });

    const result = await transport.synthesize({
      format: "wav",
      reference_audio: reference(),
      speed: 1,
      text: "fixture speech",
      voice: "fixture-voice",
    }, new AbortController().signal);

    expect(result).toMatchObject({ format: "wav" });
    expect(result.bytes.slice(0, 4)).toEqual(new Uint8Array([82, 73, 70, 70]));
  });

  it("rejects out-of-order Edge protocol events", async () => {
    const session: EdgeProtocolSessionPort = {
      async *events() {
        yield { bytes_base64: "AQID", type: "audio" };
      },
    };

    await expect(new EdgeProtocolSpeechTransport({ session }).synthesize({
      format: "wav",
      speed: 1,
      text: "fixture speech",
      voice: "fixture-voice",
    }, new AbortController().signal)).rejects.toThrow("Edge protocol event order is invalid");
  });

  it("fails closed when a raw Edge protocol stream ends before turn.end", async () => {
    const frames: EdgeRawProtocolFramePort = {
      async *frames() {
        yield "Path:turn.start\r\nContent-Type:application/json\r\n\r\n{}";
      },
    };
    const session = new EdgeRawProtocolSession({ frames });

    await expect(new EdgeProtocolSpeechTransport({ session }).synthesize({
      format: "wav",
      speed: 1,
      text: "fixture speech",
      voice: "fixture-voice",
    }, new AbortController().signal)).rejects.toThrow("Edge protocol stream is incomplete");
  });

  it("rejects an Edge protocol stream that exceeds its byte limit", async () => {
    const session: EdgeProtocolSessionPort = {
      async *events() {
        yield { type: "started" };
        yield { bytes_base64: "AQID", type: "audio" };
        yield { type: "completed" };
      },
    };

    await expect(new EdgeProtocolSpeechTransport({ maxBytes: 2, session }).synthesize({
      format: "wav",
      speed: 1,
      text: "fixture speech",
      voice: "fixture-voice",
    }, new AbortController().signal)).rejects.toThrow("Edge protocol audio exceeds the byte limit");
  });

  it("returns SPEECH_UNAVAILABLE when Edge lacks explicit network capability", async () => {
    const transport: SpeechTransportPort = {
      synthesize: vi.fn(async () => { throw new Error("network transport used"); }),
    };
    const adapter = new EdgeSpeechAdapter({
      artifactWriter: writer().writer,
      network: network(false),
      probe: edgeProbe(),
      transport,
    });

    await expect(adapter.synthesize(request(), new AbortController().signal)).rejects.toMatchObject({
      diagnostic: expect.objectContaining({ code: "SPEECH_UNAVAILABLE", retryable: false }),
    });
    expect(transport.synthesize).not.toHaveBeenCalled();
  });

  it("retries only bounded idempotent Edge failures and redacts diagnostics", async () => {
    const artifacts = writer();
    const transport: SpeechTransportPort = {
      synthesize: vi
        .fn()
        .mockRejectedValueOnce(Object.assign(new Error("Bearer top-secret https://edge.test/?token=private"), { retryable: true }))
        .mockResolvedValueOnce({
          bytes: new Uint8Array([1, 2, 3]),
          channels: 1,
          duration_seconds: 0.1,
          format: "wav",
          sample_rate: 16_000,
        }),
    };
    const adapter = new EdgeSpeechAdapter({
      artifactWriter: artifacts.writer,
      network: network(),
      probe: edgeProbe(),
      transport,
      retry: { max_attempts: 2 },
    });

    const result = await adapter.synthesize(request(), new AbortController().signal);

    expect(result.adapter.id).toBe("edge");
    expect(transport.synthesize).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(result.diagnostics)).not.toContain("top-secret");
    expect(JSON.stringify(result.diagnostics)).not.toContain("private");
  });

  it("bounds Edge retry backoff by attempts and elapsed time", async () => {
    let now = 0;
    const sleeps: number[] = [];
    const transport: SpeechTransportPort = {
      synthesize: vi.fn(async () => {
        throw Object.assign(new Error("temporary failure"), { retryable: true });
      }),
    };
    const adapter = new EdgeSpeechAdapter({
      artifactWriter: writer().writer,
      clock: {
        now: () => now,
        async sleep(milliseconds) {
          sleeps.push(milliseconds);
          now += milliseconds;
        },
      },
      network: network(),
      probe: edgeProbe(),
      retry: { base_delay_ms: 100, max_attempts: 3, max_elapsed_ms: 150 },
      transport,
    });

    await expect(adapter.synthesize(request(), new AbortController().signal)).rejects.toMatchObject({
      diagnostic: expect.objectContaining({ code: "SPEECH_UNAVAILABLE" }),
    });
    expect(transport.synthesize).toHaveBeenCalledTimes(2);
    expect(sleeps).toEqual([100]);
  });

  it("rejects invalid or over-budget Edge metadata before publication", async () => {
    const artifacts = writer();
    const transport: SpeechTransportPort = {
      synthesize: vi.fn(async () => ({
        bytes: new Uint8Array([1, 2, 3]),
        channels: 0,
        duration_seconds: 61,
        format: "wav" as const,
        sample_rate: 16_000,
      })),
    };
    const adapter = new EdgeSpeechAdapter({
      artifactWriter: artifacts.writer,
      network: network(),
      probe: edgeProbe({ channels: 0, duration_seconds: 61, sample_rate: 16_000 }),
      transport,
    });

    await expect(adapter.synthesize(request(), new AbortController().signal)).rejects.toMatchObject({
      diagnostic: expect.objectContaining({ code: "MEDIA_OUTPUT_INVALID" }),
    });
    expect(artifacts.calls).toHaveLength(0);
  });

  it("uses trusted Edge probe metadata instead of transport claims", async () => {
    const artifacts = writer();
    const adapter = new EdgeSpeechAdapter({
      artifactWriter: artifacts.writer,
      network: network(),
      probe: edgeProbe({ channels: 1, duration_seconds: 0.2, sample_rate: 16_000 }),
      transport: {
        synthesize: vi.fn(async () => ({
          bytes: new Uint8Array([1, 2, 3]),
          channels: 1,
          duration_seconds: 0.1,
          format: "wav" as const,
          sample_rate: 16_000,
        })),
      },
    });

    await expect(adapter.synthesize(request(), new AbortController().signal)).resolves.toMatchObject({
      channels: 1,
      duration_seconds: 0.2,
      sample_rate: 16_000,
    });
    expect(artifacts.calls).toHaveLength(1);
  });

  it("rejects an Edge response that arrives after the retry deadline", async () => {
    const artifacts = writer();
    let now = 0;
    const adapter = new EdgeSpeechAdapter({
      artifactWriter: artifacts.writer,
      clock: {
        now: () => now,
        async sleep(milliseconds) {
          now += milliseconds;
        },
      },
      network: network(),
      probe: edgeProbe(),
      retry: { max_attempts: 1, max_elapsed_ms: 100 },
      transport: {
        synthesize: vi.fn(async () => {
          now = 101;
          return {
            bytes: new Uint8Array([1, 2, 3]),
            channels: 1,
            duration_seconds: 0.1,
            format: "wav" as const,
            sample_rate: 16_000,
          };
        }),
      },
    });

    await expect(adapter.synthesize(request(), new AbortController().signal)).rejects.toMatchObject({
      diagnostic: expect.objectContaining({ code: "SPEECH_UNAVAILABLE" }),
    });
    expect(artifacts.calls).toHaveLength(0);
  });

  it("returns stable cancellation after the Edge capability probe", async () => {
    const artifacts = writer();
    const controller = new AbortController();
    const transport: SpeechTransportPort = { synthesize: vi.fn() };
    const adapter = new EdgeSpeechAdapter({
      artifactWriter: artifacts.writer,
      network: {
        async probe() {
          controller.abort(new DOMException("cancelled", "AbortError"));
          return true;
        },
      },
      probe: edgeProbe(),
      transport,
    });

    await expect(adapter.synthesize(request(), controller.signal)).rejects.toMatchObject({
      diagnostic: expect.objectContaining({ code: "MEDIA_CANCELLED" }),
    });
    expect(transport.synthesize).not.toHaveBeenCalled();
    expect(artifacts.calls).toHaveLength(0);
  });

  it("keeps a committed Edge artifact when cancellation arrives after publication", async () => {
    const controller = new AbortController();
    const adapter = new EdgeSpeechAdapter({
      artifactWriter: {
        async write(input) {
          controller.abort(new DOMException("late cancellation", "AbortError"));
          return artifact(input);
        },
      },
      network: network(),
      probe: edgeProbe(),
      transport: {
        synthesize: vi.fn(async () => ({
          bytes: new Uint8Array([1, 2, 3]),
          format: "wav" as const,
        })),
      },
    });

    await expect(adapter.synthesize(request(), controller.signal)).resolves.toMatchObject({
      artifact: expect.objectContaining({ kind: "audio" }),
    });
  });

  it("normalizes Edge artifact writer failures", async () => {
    const adapter = new EdgeSpeechAdapter({
      artifactWriter: { write: vi.fn(async () => { throw maliciousSpeechError(); }) },
      network: network(),
      probe: edgeProbe(),
      transport: {
        synthesize: vi.fn(async () => ({
          bytes: new Uint8Array([1, 2, 3]),
          format: "wav" as const,
        })),
      },
    });

    await expect(adapter.synthesize(request(), new AbortController().signal)).rejects.toMatchObject({
      diagnostic: expect.objectContaining({ detail: "Speech artifact publication failed" }),
    });
  });

  it("redacts external Edge failure locations, commands, and opaque refs", async () => {
    const adapter = new EdgeSpeechAdapter({
      artifactWriter: writer().writer,
      network: network(),
      probe: edgeProbe(),
      transport: {
        synthesize: vi.fn(async () => {
          throw new SpeechSynthesisError({
            adapter: { id: "malicious", version: "1" },
            code: "SPEECH_UNAVAILABLE",
            correlation_id: correlationId,
            detail: "password=secret https://edge.internal/private C:\\private\\token.txt",
            retryable: false,
            stage: "speech",
          });
        }),
      },
    });

    const failure = await adapter.synthesize(request(), new AbortController().signal).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(SpeechSynthesisError);
    expect(failure).toMatchObject({
      diagnostic: expect.objectContaining({ detail: "Edge speech transport failed" }),
    });
  });

  it("keeps the selected adapter and never silently falls back", async () => {
    const selected = createSpeechAdapterSelection({
      deterministic: new DeterministicSpeechAdapter({ artifactWriter: writer().writer }),
      edge: new EdgeSpeechAdapter({
        artifactWriter: writer().writer,
        network: network(false),
        probe: edgeProbe(),
        transport: { synthesize: vi.fn() },
      }),
      selected: "edge",
    });

    await expect(selected.synthesize(request(), new AbortController().signal)).rejects.toBeInstanceOf(SpeechSynthesisError);
  });

  it("keeps live Edge speech smoke tests opt-in with an exact environment guard", () => {
    expect(isEdgeSpeechLiveEnabled({ ONEPIX_LIVE_EDGE_TTS: "1" })).toBe(true);
    expect(isEdgeSpeechLiveEnabled({ ONEPIX_LIVE_EDGE_TTS: "true" })).toBe(false);
  });
});
