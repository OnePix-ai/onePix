import { createHash } from "node:crypto";

import type { ResourceRef, TaskId } from "@onepix/domain";
import {
  createLocalServiceCapability,
  isLocalServiceCapability,
} from "@onepix/resources/node";
import { describe, expect, it, vi } from "vitest";

import {
  ComfyUiSpeechAdapter,
  DeterministicSpeechAdapter,
  EdgeSpeechAdapter,
  SpeechSynthesisError,
  createSpeechAdapterSelection,
  speechRequestSchema,
  type ComfyUiSpeechTransportPort,
  type NetworkCapability,
  type SpeechArtifactWriterPort,
  type SpeechSynthesisRequest,
  type SpeechTransportPort,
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
});

describe("optional speech adapters", () => {
  it("returns SPEECH_UNAVAILABLE when Edge lacks explicit network capability", async () => {
    const transport: SpeechTransportPort = {
      synthesize: vi.fn(async () => { throw new Error("network transport used"); }),
    };
    const adapter = new EdgeSpeechAdapter({
      artifactWriter: writer().writer,
      network: network(false),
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
      transport,
      retry: { max_attempts: 2 },
    });

    const result = await adapter.synthesize(request(), new AbortController().signal);

    expect(result.adapter.id).toBe("edge");
    expect(transport.synthesize).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(result.diagnostics)).not.toContain("top-secret");
    expect(JSON.stringify(result.diagnostics)).not.toContain("private");
  });

  it("requires an authentic exact LocalServiceCapability for ComfyUI", async () => {
    const transport: ComfyUiSpeechTransportPort = { synthesize: vi.fn() };
    const adapter = new ComfyUiSpeechAdapter({
      artifactWriter: writer().writer,
      localService: { allows: () => true, host: "127.0.0.1", port: 8188, protocol: "http:" } as never,
      localServiceCapability: { isExact: isLocalServiceCapability },
      transport,
    });

    await expect(adapter.synthesize(request(), new AbortController().signal)).rejects.toMatchObject({
      diagnostic: expect.objectContaining({ code: "SPEECH_UNAVAILABLE" }),
    });
    expect(transport.synthesize).not.toHaveBeenCalled();
  });

  it("passes ComfyUI media through injected verified download and probe ports", async () => {
    const artifacts = writer();
    const download = vi.fn(async () => new Uint8Array([1, 2, 3]));
    const probe = vi.fn(async () => ({ channels: 1, duration_seconds: 1.25, sample_rate: 24_000 }));
    const transport: ComfyUiSpeechTransportPort = {
      synthesize: vi.fn(async () => ({
        output_ref: "comfy_output_00000018",
        workflow_id: "workflow_00000018",
      })),
    };
    const adapter = new ComfyUiSpeechAdapter({
      artifactWriter: artifacts.writer,
      download,
      localService: createLocalServiceCapability({ host: "127.0.0.1", port: 8188, protocol: "http:" }),
      localServiceCapability: { isExact: isLocalServiceCapability },
      probe,
      transport,
    });

    const result = await adapter.synthesize(request(), new AbortController().signal);

    expect(result).toMatchObject({ channels: 1, duration_seconds: 1.25, sample_rate: 24_000 });
    expect(download).toHaveBeenCalledWith("comfy_output_00000018", expect.any(AbortSignal));
    expect(probe).toHaveBeenCalledOnce();
  });

  it("keeps the selected adapter and never silently falls back", async () => {
    const selected = createSpeechAdapterSelection({
      deterministic: new DeterministicSpeechAdapter({ artifactWriter: writer().writer }),
      edge: new EdgeSpeechAdapter({
        artifactWriter: writer().writer,
        network: network(false),
        transport: { synthesize: vi.fn() },
      }),
      selected: "edge",
    });

    await expect(selected.synthesize(request(), new AbortController().signal)).rejects.toBeInstanceOf(SpeechSynthesisError);
  });
});
