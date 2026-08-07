import type { ProviderExecutionLimits, SpeechTransportRequest } from "@onepix/model-ports";
import type { AuthorizedOrigin } from "@onepix/provider-adapters/node";
import { afterEach, describe, expect, it, vi } from "vitest";

type BinaryKind = "array-buffer" | "buffer" | "fragments";
type SocketMode = "close-early" | "invalid-text" | "open-error" | "send-error" | "success";

interface SocketRecord {
  readonly options: {
    readonly agent: unknown;
    readonly headers: Record<string, string>;
    readonly perMessageDeflate: boolean;
  };
  readonly sent: string[];
  readonly url: string;
  closeCalls: number;
}

const socketControl = vi.hoisted(() => ({
  binaryKind: "buffer" as BinaryKind,
  instances: [] as SocketRecord[],
  mode: "success" as SocketMode,
}));

vi.mock("ws", async () => {
  const { EventEmitter } = await import("node:events");
  const audio = Buffer.from(
    "ACRQYXRoOmF1ZGlvDQpDb250ZW50LVR5cGU6YXVkaW8vd2F2DQpSSUZGJgAAAFdBVkVmbXQgEAAAAAEAAQCAPgAAAH0AAAIAEABkYXRhAgAAAAAA",
    "base64",
  );

  class MockWebSocket extends EventEmitter {
    static readonly CLOSED = 3;
    static readonly CLOSING = 2;
    static readonly OPEN = 1;

    readonly options: SocketRecord["options"];
    readonly sent: string[] = [];
    readonly url: string;
    closeCalls = 0;
    readyState = 0;

    constructor(url: string, options: SocketRecord["options"]) {
      super();
      this.url = url;
      this.options = options;
      socketControl.instances.push(this);
      queueMicrotask(() => {
        if (socketControl.mode === "open-error") {
          this.readyState = MockWebSocket.CLOSED;
          this.emit("error", new Error("private handshake failure"));
          return;
        }
        this.readyState = MockWebSocket.OPEN;
        this.emit("open");
      });
    }

    send(body: string, callback: (error?: Error) => void): void {
      this.sent.push(body);
      if (socketControl.mode === "send-error") {
        callback(new Error("private send failure"));
        return;
      }
      callback();
      if (!body.includes("Path:ssml")) return;
      if (socketControl.mode === "invalid-text") {
        this.emit("message", Buffer.from([0xff]), false);
        return;
      }
      this.emit("message", Buffer.from("Path:response\r\n\r\n{}"), false);
      this.emit("message", Buffer.from("Path:turn.start\r\nContent-Type:application/json\r\n\r\n{}"), false);
      if (socketControl.mode === "close-early") {
        this.readyState = MockWebSocket.CLOSED;
        this.emit("close");
        return;
      }
      const binary = socketControl.binaryKind === "array-buffer"
        ? Uint8Array.from(audio).buffer
        : socketControl.binaryKind === "fragments"
          ? [audio.subarray(0, 9), audio.subarray(9)]
          : audio;
      this.emit("message", binary, true);
      this.emit("message", Buffer.from(
        "Path:audio.metadata\r\nContent-Type:application/json\r\n\r\n{\"Metadata\":[]}",
      ), false);
      this.emit("message", Buffer.from("Path:turn.end\r\n\r\n"), false);
    }

    close(): void {
      this.closeCalls += 1;
      this.readyState = MockWebSocket.CLOSED;
      this.emit("close");
    }
  }

  return { default: MockWebSocket };
});

import { createUtilityEdgeSpeechRuntime } from "../src/utility/speech/edge-runtime.js";

const ORIGIN = "https://speech.platform.bing.com";
const LIMITS: ProviderExecutionLimits = {
  concurrency: 1,
  connect_timeout_ms: 100,
  first_byte_timeout_ms: 100,
  idle_timeout_ms: 100,
  max_attempts: 1,
  retry_base_delay_ms: 1,
  retry_max_delay_ms: 10,
  total_timeout_ms: 1_000,
};
const AUTHORIZED: AuthorizedOrigin = {
  addresses: [{ address: "127.0.0.1", family: 4 }],
  origin: ORIGIN,
};

function request(): SpeechTransportRequest {
  return {
    format: "wav",
    speed: 1.25,
    text: `<default & client>`,
    voice: "en-US-AriaNeural",
  };
}

function runtime() {
  return createUtilityEdgeSpeechRuntime({
    authorizeOrigin: async () => AUTHORIZED,
    limits: LIMITS,
  });
}

afterEach(() => {
  socketControl.binaryKind = "buffer";
  socketControl.instances.splice(0);
  socketControl.mode = "success";
});

describe("Utility Edge Speech default WebSocket client", () => {
  it.each(["buffer", "array-buffer", "fragments"] as const)(
    "completes the reviewed protocol with %s binary data",
    async (binaryKind) => {
      socketControl.binaryKind = binaryKind;
      const edge = runtime();

      const result = await edge.transport.synthesize(
        request(),
        new AbortController().signal,
      );

      expect(result.format).toBe("wav");
      expect(result.bytes.slice(0, 4)).toEqual(new Uint8Array([82, 73, 70, 70]));
      expect(socketControl.instances).toHaveLength(1);
      const [socket] = socketControl.instances;
      expect(socket?.url).toMatch(
        /^wss:\/\/speech\.platform\.bing\.com\/consumer\/speech\/synthesize\/readaloud\/edge\/v1\?/u,
      );
      expect(socket?.options).toMatchObject({
        headers: {
          Origin: "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold",
        },
        perMessageDeflate: false,
      });
      expect(socket?.sent).toHaveLength(2);
      expect(socket?.sent[0]).toContain("Path:speech.config");
      expect(socket?.sent[1]).toContain("Path:ssml");
      expect(socket?.sent[1]).toContain("&lt;default &amp; client&gt;");
      expect(socket?.closeCalls).toBe(1);
    },
  );

  it.each([
    ["open-error", "connectionProbe"],
    ["send-error", "connectionProbe"],
    ["invalid-text", "synthesize"],
    ["close-early", "synthesize"],
  ] as const)("fails closed on %s", async (mode, operation) => {
    socketControl.mode = mode;
    const edge = runtime();
    const signal = new AbortController().signal;
    const result = operation === "connectionProbe"
      ? edge.connectionProbe(signal)
      : edge.transport.synthesize(request(), signal);

    await expect(result).rejects.toThrow("Edge Speech runtime failed");
    expect(String(await result.catch((error: unknown) => error))).not.toContain("private");
  });
});
