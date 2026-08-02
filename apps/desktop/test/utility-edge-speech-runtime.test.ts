import type { Agent } from "node:https";

import type { ProviderExecutionLimits, SpeechTransportRequest } from "@onepix/model-ports";
import type { AuthorizedOrigin } from "@onepix/provider-adapters/node";
import { describe, expect, it, vi, type Mock } from "vitest";

import {
  createUtilityEdgeSpeechRuntime,
  type EdgeTtsAudioStream,
  type EdgeTtsClient,
  type EdgeTtsClientFactory,
  type EdgeTtsClientFactoryOptions,
} from "../src/utility/speech/edge-runtime.js";

const ORIGIN = "https://speech.platform.bing.com";
const LIMITS: ProviderExecutionLimits = {
  concurrency: 1,
  connect_timeout_ms: 100,
  first_byte_timeout_ms: 100,
  idle_timeout_ms: 100,
  max_attempts: 3,
  retry_base_delay_ms: 1,
  retry_max_delay_ms: 10,
  total_timeout_ms: 1_000,
};

const AUTHORIZED: AuthorizedOrigin = {
  addresses: [
    { address: "13.107.5.88", family: 4 },
    { address: "2620:1ec:21::88", family: 6 },
  ],
  origin: ORIGIN,
};

function request(overrides: Partial<SpeechTransportRequest> = {}): SpeechTransportRequest {
  return {
    format: "wav",
    speed: 1.25,
    text: `<>&"'`,
    voice: "en-US-AriaNeural",
    ...overrides,
  };
}

function audioStream(options: {
  readonly chunks?: readonly Uint8Array[];
  readonly completed?: Promise<void>;
  readonly destroy?: EdgeTtsAudioStream["destroy"];
} = {}): EdgeTtsAudioStream {
  const chunks = options.chunks ?? [new Uint8Array([1, 2]), new Uint8Array([3])];
  return {
    completed: options.completed ?? Promise.resolve(),
    destroy: options.destroy ?? vi.fn<EdgeTtsAudioStream["destroy"]>(),
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk;
    },
  };
}

type TestClient = EdgeTtsClient & {
  readonly close: Mock<EdgeTtsClient["close"]>;
  readonly connect: Mock<EdgeTtsClient["connect"]>;
  readonly stream: Mock<EdgeTtsClient["stream"]>;
};

function client(options: Partial<TestClient> = {}): TestClient {
  return {
    close: options.close ?? vi.fn<EdgeTtsClient["close"]>(),
    connect: options.connect ?? vi.fn<EdgeTtsClient["connect"]>(async () => undefined),
    stream: options.stream ?? vi.fn<EdgeTtsClient["stream"]>(async () => audioStream()),
  };
}

function runtime(input: {
  readonly authorizeOrigin?: (origin: string, signal: AbortSignal) => Promise<AuthorizedOrigin>;
  readonly clientFactory: EdgeTtsClientFactory;
  readonly limits?: ProviderExecutionLimits;
}) {
  return createUtilityEdgeSpeechRuntime({
    authorizeOrigin: input.authorizeOrigin ?? vi.fn(async () => AUTHORIZED),
    clientFactory: input.clientFactory,
    limits: input.limits ?? LIMITS,
  });
}

function lookup(
  agent: Agent,
  hostname: string,
): Promise<{ readonly address: string; readonly family: number }> {
  const value = (agent as Agent & {
    readonly options: {
      readonly lookup: (
        hostname: string,
        options: unknown,
        callback: (error: Error | null, address: string, family: number) => void,
      ) => void;
    };
  }).options.lookup;
  return new Promise((resolve, reject) => {
    value(hostname, {}, (error, address, family) => {
      if (error !== null) reject(error);
      else if (typeof address !== "string" || family === undefined) {
        reject(new TypeError("Expected one DNS address"));
      } else resolve({ address, family });
    });
  });
}

describe("Utility Edge Speech runtime", () => {
  it("maps formats, escapes source text, preserves voice/speed, copies chunks, and pins DNS", async () => {
    const created: Array<ReturnType<typeof client>> = [];
    const factoryOptions: EdgeTtsClientFactoryOptions[] = [];
    const source = new Uint8Array([1, 2, 3]);
    const clientFactory: EdgeTtsClientFactory = vi.fn((options) => {
      factoryOptions.push(options);
      const next = client({
        stream: vi.fn(async () => ({
          completed: Promise.resolve(),
          destroy: vi.fn(),
          async *[Symbol.asyncIterator]() {
            yield source;
            source.fill(9);
          },
        })),
      });
      created.push(next);
      return next;
    });
    const edge = runtime({ clientFactory });

    await expect(edge.transport.synthesize(request(), new AbortController().signal))
      .resolves.toEqual({ bytes: new Uint8Array([1, 2, 3]), format: "wav" });
    await expect(edge.transport.synthesize(
      request({ format: "mp3", text: "plain" }),
      new AbortController().signal,
    )).resolves.toMatchObject({ format: "mp3" });

    expect(created[0]?.connect).toHaveBeenCalledWith({
      format: "riff-24khz-16bit-mono-pcm",
      voice: "en-US-AriaNeural",
    }, expect.any(AbortSignal));
    expect(created[1]?.connect).toHaveBeenCalledWith({
      format: "audio-24khz-96kbitrate-mono-mp3",
      voice: "en-US-AriaNeural",
    }, expect.any(AbortSignal));
    expect(created[0]?.stream).toHaveBeenCalledWith({
      speed: 1.25,
      text: "&lt;&gt;&amp;&quot;&apos;",
    }, expect.any(AbortSignal));
    expect(created.every(({ close }) => close.mock.calls.length === 1)).toBe(true);
    expect(factoryOptions.every(({ logger }) => logger === false)).toBe(true);
    await expect(lookup(factoryOptions[0]!.agent, "speech.platform.bing.com"))
      .resolves.toEqual({ address: "13.107.5.88", family: 4 });
    await expect(lookup(factoryOptions[0]!.agent, "example.com"))
      .rejects.toThrow("Edge Speech DNS hostname is invalid");
  });

  it("rejects empty, truncated, and oversized streams without leaking raw errors", async () => {
    const cases = [
      audioStream({ chunks: [] }),
      audioStream({
        chunks: [new Uint8Array([1])],
        completed: Promise.reject(new Error("Bearer private-stream-token")),
      }),
      audioStream({ chunks: [new Uint8Array((64 * 1024 * 1024) + 1)] }),
    ];
    const clients = cases.map((stream) => client({
      stream: vi.fn(async () => stream),
    }));
    const edge = runtime({ clientFactory: vi.fn(() => clients.shift()!) });

    for (const untrusted of cases.map(() => request())) {
      const failure = await edge.transport.synthesize(
        untrusted,
        new AbortController().signal,
      ).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(TypeError);
      expect(String(failure)).toContain("Edge Speech runtime failed");
      expect(String(failure)).not.toContain("private-stream-token");
    }
  });

  it("destroys a stalled stream and closes the client once on abort and timeout", async () => {
    const instances: Array<ReturnType<typeof client> & { destroy: ReturnType<typeof vi.fn> }> = [];
    const clientFactory: EdgeTtsClientFactory = vi.fn(() => {
      const destroy = vi.fn();
      const next = client({
        stream: vi.fn(async () => ({
          completed: new Promise<void>(() => undefined),
          destroy,
          [Symbol.asyncIterator]() {
            return { next: () => new Promise<IteratorResult<Uint8Array>>(() => undefined) };
          },
        })),
      });
      instances.push(Object.assign(next, { destroy }));
      return next;
    });
    const edge = runtime({ clientFactory });
    const controller = new AbortController();
    const aborted = edge.transport.synthesize(request(), controller.signal);
    await vi.waitFor(() => expect(instances).toHaveLength(1));
    controller.abort(new DOMException("private abort", "AbortError"));

    await expect(aborted).rejects.toMatchObject({ name: "AbortError" });
    expect(instances[0]?.destroy).toHaveBeenCalledOnce();
    expect(instances[0]?.close).toHaveBeenCalledOnce();

    const timed = runtime({
      clientFactory,
      limits: { ...LIMITS, total_timeout_ms: 5 },
    });
    await expect(timed.transport.synthesize(request(), new AbortController().signal))
      .rejects.toThrow("Edge Speech runtime timed out");
    expect(instances[1]?.destroy).toHaveBeenCalledOnce();
    expect(instances[1]?.close).toHaveBeenCalledOnce();
  });

  it("authorizes the literal origin for network and explicit connection probes", async () => {
    const authorizeOrigin = vi.fn(async () => AUTHORIZED);
    const probeClient = client();
    const clientFactory: EdgeTtsClientFactory = vi.fn(() => probeClient);
    const edge = runtime({ authorizeOrigin, clientFactory });

    await expect(edge.network.probe(new AbortController().signal)).resolves.toBe(true);
    expect(clientFactory).not.toHaveBeenCalled();
    await expect(edge.connectionProbe(new AbortController().signal)).resolves.toBeUndefined();
    expect(clientFactory).toHaveBeenCalledOnce();
    expect(probeClient.connect).toHaveBeenCalledOnce();
    expect(probeClient.stream).not.toHaveBeenCalled();
    expect(probeClient.close).toHaveBeenCalledOnce();
    expect(authorizeOrigin).toHaveBeenNthCalledWith(1, ORIGIN, expect.any(AbortSignal));
    expect(authorizeOrigin).toHaveBeenNthCalledWith(2, ORIGIN, expect.any(AbortSignal));

    edge.dispose();
    expect(() => edge.dispose()).not.toThrow();
  });

  it("stops an active stream exactly once when the runtime is disposed", async () => {
    const destroy = vi.fn<EdgeTtsAudioStream["destroy"]>();
    const activeClient = client({
      stream: vi.fn<EdgeTtsClient["stream"]>(async () => ({
        completed: new Promise<void>(() => undefined),
        destroy,
        [Symbol.asyncIterator]() {
          return { next: () => new Promise<IteratorResult<Uint8Array>>(() => undefined) };
        },
      })),
    });
    const edge = runtime({ clientFactory: vi.fn(() => activeClient) });
    const pending = edge.transport.synthesize(request(), new AbortController().signal);
    await vi.waitFor(() => expect(activeClient.stream).toHaveBeenCalledOnce());

    edge.dispose();

    await expect(pending).rejects.toThrow("Edge Speech runtime failed");
    expect(destroy).toHaveBeenCalledOnce();
    expect(activeClient.close).toHaveBeenCalledOnce();
    await expect(edge.network.probe(new AbortController().signal)).resolves.toBe(false);
  });
});
