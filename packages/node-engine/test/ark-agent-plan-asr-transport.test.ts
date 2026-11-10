import { gzipSync, gunzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { createUtilityArkAgentPlanAsrTransport, type UtilityArkAgentPlanAsrWebSocket, type UtilityArkAgentPlanAsrWebSocketOptions } from "../src/internal/utility/provider/ark-agent-plan-asr.js";

const payload = { result: { text: "你好。", utterances: [{ text: "你好。", start_time: 0, end_time: 1000, definite: true }] } };
function frame(value: unknown, last = false) {
  const body = gzipSync(Buffer.from(JSON.stringify(value)));
  const result = Buffer.alloc(12 + body.length);
  result.set([0x11, last ? 0x93 : 0x91, 0x11, 0]);
  // The official server example carries a positive final serial.
  result.writeInt32BE(last ? 2 : 1, 4);
  result.writeUInt32BE(body.length, 8);
  result.set(body, 12);
  return result;
}
type Listener = (...args: never[]) => void;
class Socket implements UtilityArkAgentPlanAsrWebSocket {
  readonly listeners = new Map<string, Set<{ listener: Listener; once: boolean }>>();
  on(event: string, listener: Listener): this { return this.add(event, listener, false); }
  once(event: string, listener: Listener): this { return this.add(event, listener, true); }
  private add(event: string, listener: Listener, once: boolean): this {
    const entries = this.listeners.get(event) ?? new Set(); entries.add({ listener, once }); this.listeners.set(event, entries); return this;
  }
  off(event: string, listener: Listener): this { for (const entry of this.listeners.get(event) ?? []) if (entry.listener === listener) this.listeners.get(event)?.delete(entry); return this; }
  eventNames(): string[] { return [...this.listeners.entries()].filter(([, entries]) => entries.size > 0).map(([event]) => event); }
  readonly sent: Buffer[] = [];
  terminated = false;
  closed = false;
  emit(event: string, ...args: unknown[]): void {
    if (event === "close") this.closed = true;
    for (const entry of [...(this.listeners.get(event) ?? [])]) { if (entry.once) this.listeners.get(event)?.delete(entry); Reflect.apply(entry.listener, this, args); }
  }
  onSend?: (value: Buffer) => void;
  send(value: Uint8Array, callback: (error?: Error) => void) {
    const owned = Buffer.from(value);
    this.sent.push(owned);
    callback();
    this.onSend?.(owned);
  }
  terminate() { this.terminated = true; if (!this.closed) this.emit("close"); }
}
function setup(socket = new Socket()) {
  let options: UtilityArkAgentPlanAsrWebSocketOptions | undefined;
  let target = "";
  const resolve = vi.fn(async () => ({ async use<T>(consumer: (secret: Uint8Array) => Promise<T>) { return consumer(new TextEncoder().encode("plan-test-key")); } }));
  const transport = createUtilityArkAgentPlanAsrTransport({ credentialResolver: { resolve }, createSocket: (url, value) => { target = url; options = value; queueMicrotask(() => socket.emit("open")); return socket; } });
  return { transport, socket, resolve, options: () => options, target: () => target };
}
function input() {
  return {
    audio: new Uint8Array([1, 2, 3, 4]), connect_timeout_ms: 1000, first_byte_timeout_ms: 1000, idle_timeout_ms: 1000, deadline_at_ms: Date.now() + 2000,
    credential: { credential_ref: "credential_01j80000000000000000000000", purpose: { kind: "provider-http", authorization: "api-key", provider_id: "volcengine-agent-plan", profile_id: "provider_profile_01j80000000000000000000000" }, placements: [{ kind: "header-api-key", name: "x-api-key" }] },
  } as const;
}

describe("controlled Ark Agent Plan ASR transport", () => {
  it.each([1000,1_800_000])("uses a fixed endpoint and lease-authenticated handshake with %ims response timeouts", async timeout => {
    const values = setup();
    values.socket.onSend = value => queueMicrotask(() => values.socket.emit("message", frame(value[1] === 0x11 ? {} : payload, value[1] !== 0x11), true));
    await expect(values.transport.recognize({...input(),first_byte_timeout_ms:timeout,idle_timeout_ms:timeout,deadline_at_ms:Date.now()+timeout}, new AbortController().signal)).resolves.toEqual(payload);
    expect(values.target()).toBe("wss://openspeech.bytedance.com/api/v3/plan/sauc/bigmodel_nostream");
    expect(values.options()).toMatchObject({ headers: { "X-Api-Key": "plan-test-key", "X-Api-Resource-Id": "volc.seedasr.sauc.duration", "X-Api-Sequence": "-1" }, perMessageDeflate: false, followRedirects: false });
    expect(values.options()?.headers["X-Api-Request-Id"]).toMatch(/^[0-9a-f-]{36}$/u);
    expect(values.options()?.headers["X-Api-Connect-Id"]).toBe(values.options()?.headers["X-Api-Request-Id"]);
    expect(values.socket.sent).toHaveLength(2);
    expect([...gunzipSync(values.socket.sent[1]!.subarray(12))]).toEqual([1, 2, 3, 4]);
    expect(values.socket.terminated).toBe(true);
    expect(values.socket.eventNames()).toEqual([]);
  });

  it("rejects close after partial transcript and does not reconnect or replay", async () => {
    const values = setup();
    values.socket.onSend = value => queueMicrotask(() => {
      values.socket.emit("message", frame(value[1] === 0x11 ? {} : payload), true);
      if (value[1] !== 0x11) values.socket.emit("close");
    });
    await expect(values.transport.recognize(input(), new AbortController().signal)).rejects.toMatchObject({ code: "SUBMISSION_UNKNOWN" });
    expect(values.resolve).toHaveBeenCalledTimes(1);
    expect(values.socket.eventNames()).toEqual([]);
    expect(values.socket.terminated).toBe(true);
  });

  it("chunks audio with ordered sequences and a terminal flag only on the final packet", async () => {
    const values = setup();
    values.socket.onSend = value => queueMicrotask(() => values.socket.emit("message", frame(value[1] === 0x23 ? payload : {}, value[1] === 0x23), true));
    const bytes = new Uint8Array(6402).fill(5);
    await expect(values.transport.recognize({ ...input(), audio: bytes }, new AbortController().signal)).resolves.toEqual(payload);
    expect(values.socket.sent.map(value => [value[1], value.readInt32BE(4)])).toEqual([[0x11, 1], [0x21, 2], [0x23, -3]]);
    expect(gunzipSync(values.socket.sent[1]!.subarray(12))).toHaveLength(6400);
    expect(gunzipSync(values.socket.sent[2]!.subarray(12))).toHaveLength(2);
  });

  it("rejects a terminal packet before all audio has been submitted", async () => {
    const values = setup();
    values.socket.onSend = () => queueMicrotask(() => values.socket.emit("message", frame(payload, true), true));
    await expect(values.transport.recognize(input(), new AbortController().signal)).rejects.toMatchObject({ code: "OUTPUT_INVALID" });
  });

  it("rejects undocumented languages before resolving credentials", async () => {
    const values = setup();
    await expect(values.transport.recognize({ ...input(), language: "not-supported" }, new AbortController().signal)).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    expect(values.resolve).not.toHaveBeenCalled();
  });

  it("settles cancellation during handshake and removes listeners", async () => {
    const values = setup();
    const controller = new AbortController();
    const pending = values.transport.recognize(input(), controller.signal);
    await vi.waitFor(() => expect(values.socket.sent).toHaveLength(1));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "CANCELLED" });
    expect(values.socket.terminated).toBe(true);
    expect(values.socket.eventNames()).toEqual([]);
  });

  it("times out stalled responses and rejects text frames instead of accepting transcript-shaped text", async () => {
    const values = setup();
    await expect(values.transport.recognize({ ...input(), first_byte_timeout_ms: 5 }, new AbortController().signal)).rejects.toMatchObject({ code: "TIMEOUT" });
    expect(values.socket.terminated).toBe(true);
    const text = setup();
    text.socket.onSend = () => queueMicrotask(() => text.socket.emit("message", Buffer.from(JSON.stringify(payload)), false));
    await expect(text.transport.recognize(input(), new AbortController().signal)).rejects.toMatchObject({ code: "OUTPUT_INVALID" });
  });
});
