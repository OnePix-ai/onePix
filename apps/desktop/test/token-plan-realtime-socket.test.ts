import type {
  CredentialLease,
  CredentialResolverPort,
} from "@onepix/model-ports";
import { describe, expect, it, vi } from "vitest";

import {
  createUtilityTokenPlanRealtimeSocketFactory,
  type UtilityTokenPlanWebSocket,
} from "../src/utility/provider/token-plan-realtime-socket.js";

const credential = {
  credential_ref: "credential_01j00000000000000000000000",
  placements: [{ kind: "bearer" as const }],
  purpose: {
    authorization: "bearer" as const,
    kind: "provider-http" as const,
    profile_id: "provider_profile_01j00000000000000000000000",
    provider_id: "aliyun-token-plan",
  },
} as const;
const target = new URL(
  "wss://token-plan.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime?model=qwen-audio-3.0-realtime-plus",
);

class FakeWebSocket implements UtilityTokenPlanWebSocket {
  bufferedAmount = 0;
  closeCalls = 0;
  readonly sent: string[] = [];
  terminateCalls = 0;
  readonly #listeners = new Map<string, Set<(...args: never[]) => void>>();

  close(): void {
    this.closeCalls += 1;
    this.emit("close");
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of [...(this.#listeners.get(event) ?? [])]) {
      Reflect.apply(listener, this, args);
    }
  }

  off(event: string, listener: (...args: never[]) => void): this {
    this.#listeners.get(event)?.delete(listener);
    return this;
  }

  on(event: string, listener: (...args: never[]) => void): this {
    const listeners = this.#listeners.get(event) ?? new Set();
    listeners.add(listener);
    this.#listeners.set(event, listeners);
    return this;
  }

  once(event: string, listener: (...args: never[]) => void): this {
    const once = (...args: never[]) => {
      this.off(event, once);
      Reflect.apply(listener, this, args);
    };
    return this.on(event, once);
  }

  send(frame: string, callback: (error?: Error) => void): void {
    this.sent.push(frame);
    callback();
  }

  terminate(): void {
    this.terminateCalls += 1;
    this.emit("close");
  }
}

function resolver(secret: Uint8Array): CredentialResolverPort {
  return {
    async resolve(reference, purpose, signal): Promise<CredentialLease> {
      expect(reference).toBe(credential.credential_ref);
      expect(purpose).toEqual(credential.purpose);
      expect(signal.aborted).toBe(false);
      return {
        async use(consumer) {
          try {
            return await consumer(secret);
          } finally {
            secret.fill(0);
          }
        },
      };
    },
  };
}

describe("Utility Token Plan realtime socket", () => {
  it("opens the closed Beijing route with a single-use bearer credential", async () => {
    const secret = new TextEncoder().encode("callable-private-token");
    const webSocket = new FakeWebSocket();
    const createSocket = vi.fn((_target: string, options: unknown) => {
      void options;
      queueMicrotask(() => webSocket.emit("open"));
      return webSocket;
    });
    const factory = createUtilityTokenPlanRealtimeSocketFactory({
      createSocket,
      credentialResolver: resolver(secret),
    });

    const socket = await factory.open({
      connect_timeout_ms: 5_000,
      credential,
      signal: new AbortController().signal,
      target,
    });

    expect(createSocket).toHaveBeenCalledWith(target.href, {
      handshakeTimeout: 5_000,
      headers: { Authorization: "Bearer callable-private-token" },
      maxPayload: 4 * 1024 * 1024,
      perMessageDeflate: false,
    });
    expect(secret).toEqual(new Uint8Array(secret.byteLength));

    const text = socket.receive(new AbortController().signal);
    webSocket.emit("message", Buffer.from('{"type":"session.created"}'), false);
    await expect(text).resolves.toBe('{"type":"session.created"}');

    const binary = socket.receive(new AbortController().signal);
    webSocket.emit("message", Buffer.from([0, 1, 2]), true);
    await expect(binary).resolves.toEqual(new Uint8Array([0, 1, 2]));

    await socket.send('{"type":"session.update"}', new AbortController().signal);
    expect(webSocket.sent).toEqual(['{"type":"session.update"}']);
    webSocket.bufferedAmount = 9;
    expect(socket.buffered_amount).toBe(9);
    await socket.close();
    expect(webSocket.closeCalls).toBe(1);
  });

  it("rejects route drift and aborts an in-flight handshake", async () => {
    const createSocket = vi.fn(() => new FakeWebSocket());
    const factory = createUtilityTokenPlanRealtimeSocketFactory({
      createSocket,
      credentialResolver: resolver(new TextEncoder().encode("callable-token")),
    });
    const drift = new URL(target);
    drift.hostname = "example.com";

    await expect(factory.open({
      connect_timeout_ms: 5_000,
      credential,
      signal: new AbortController().signal,
      target: drift,
    })).rejects.toThrow("token_plan_realtime_socket_unavailable");
    expect(createSocket).not.toHaveBeenCalled();

    const controller = new AbortController();
    const opening = factory.open({
      connect_timeout_ms: 5_000,
      credential,
      signal: controller.signal,
      target,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const webSocket = createSocket.mock.results[0]!.value;
    controller.abort();
    await expect(opening).rejects.toMatchObject({ name: "AbortError" });
    expect(webSocket.terminateCalls).toBe(1);
  });
});
