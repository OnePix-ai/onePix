import {providerRequestTimeoutPolicy} from "@onepix/model-ports";
import { randomUUID } from "node:crypto";
import { credentialPlacementSchema, credentialPurposeSchema, credentialRefSchema, type CredentialResolverPort } from "@onepix/model-ports";
import {
  ARK_AGENT_PLAN_ASR_MAX_PCM_BYTES,
  ARK_AGENT_PLAN_ASR_RESOURCE,
  ARK_AGENT_PLAN_ASR_URL,
  ArkAgentPlanAsrError,
  type ArkAgentPlanAsrTransport,
  type ArkAgentPlanAsrTransportInput,
} from "@onepix/provider-adapters";
import { decodeArkAgentPlanAsrFrame, encodeArkAgentPlanAsrAudio, encodeArkAgentPlanAsrRequest } from "@onepix/provider-adapters/node";
import WebSocket from "ws";

type Listener = (...args: never[]) => void;
export interface UtilityArkAgentPlanAsrWebSocket {
  off(event: string, listener: Listener): this;
  on(event: string, listener: Listener): this;
  once(event: string, listener: Listener): this;
  send(frame: Uint8Array, callback: (error?: Error) => void): void;
  terminate(): void;
}
export interface UtilityArkAgentPlanAsrWebSocketOptions {
  readonly followRedirects: false;
  readonly handshakeTimeout: number;
  readonly headers: Readonly<Record<"X-Api-Key" | "X-Api-Resource-Id" | "X-Api-Request-Id" | "X-Api-Connect-Id" | "X-Api-Sequence", string>>;
  readonly maxPayload: number;
  readonly perMessageDeflate: false;
}
export interface UtilityArkAgentPlanAsrTransportDependencies {
  readonly createSocket?: (target: string, options: UtilityArkAgentPlanAsrWebSocketOptions) => UtilityArkAgentPlanAsrWebSocket;
  readonly credentialResolver: CredentialResolverPort;
}

export function createUtilityArkAgentPlanAsrTransport(dependencies: UtilityArkAgentPlanAsrTransportDependencies): ArkAgentPlanAsrTransport {
  if (typeof dependencies.credentialResolver?.resolve !== "function") throw new TypeError("Ark ASR credential authority is invalid");
  const createSocket = dependencies.createSocket ?? ((target, options) => new WebSocket(target, options) as unknown as UtilityArkAgentPlanAsrWebSocket);
  return Object.freeze({
    async recognize(input: ArkAgentPlanAsrTransportInput, signal: AbortSignal): Promise<unknown> {
      validate(input, signal);
      const startRequest = encodeArkAgentPlanAsrRequest(input);
      try {
        const lease = await dependencies.credentialResolver.resolve(input.credential.credential_ref, input.credential.purpose, signal);
        signal.throwIfAborted();
        return await lease.use(async secret => {
          const key = new TextDecoder("utf-8", { fatal: true }).decode(secret);
          if (key.length === 0 || key.length > 8192 || !/^[\x21-\x7e]+$/u.test(key)) throw new ArkAgentPlanAsrError("AUTHENTICATION_FAILED");
          const requestId = randomUUID();
          signal.throwIfAborted();
          return await execute(input, signal, startRequest, () => createSocket(ARK_AGENT_PLAN_ASR_URL, {
            followRedirects: false, handshakeTimeout: Math.min(input.connect_timeout_ms, input.deadline_at_ms - Date.now()),
            headers: { "X-Api-Key": key, "X-Api-Resource-Id": ARK_AGENT_PLAN_ASR_RESOURCE, "X-Api-Request-Id": requestId, "X-Api-Connect-Id": requestId, "X-Api-Sequence": "-1" }, maxPayload: 1024 * 1024, perMessageDeflate: false,
          }));
        });
      } catch (error) {
        if (signal.aborted) throw new ArkAgentPlanAsrError("CANCELLED");
        if (error instanceof ArkAgentPlanAsrError) throw error;
        throw new ArkAgentPlanAsrError("UPSTREAM_UNAVAILABLE");
      }
    },
  });
}

function execute(input: ArkAgentPlanAsrTransportInput, signal: AbortSignal, startRequest: Uint8Array, createSocket: () => UtilityArkAgentPlanAsrWebSocket): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let socket: UtilityArkAgentPlanAsrWebSocket;
    try { socket = createSocket(); } catch { reject(new ArkAgentPlanAsrError("UPSTREAM_UNAVAILABLE")); return; }
    let settled = false;
    let submitted = false;
    let closed = false;
    let acknowledged = false;
    let lastSubmitted = false;
    let sendComplete = false;
    let terminal: { readonly value: unknown } | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let sendTimer: ReturnType<typeof setTimeout> | undefined;
    let offset = 0;
    let sequence = 2;
    const totalTimer = setTimeout(() => finish(new ArkAgentPlanAsrError("TIMEOUT")), Math.max(0, input.deadline_at_ms - Date.now()));
    const listeners: ReadonlyArray<readonly [string, Listener]> = [
      ["open", onOpen as Listener], ["message", onMessage as Listener], ["error", onError as Listener], ["close", onClose as Listener], ["unexpected-response", onRejected as Listener],
    ];
    function finish(error?: ArkAgentPlanAsrError, value?: unknown) {
      if (settled) return;
      settled = true;
      clearTimeout(totalTimer);
      clearTimeout(timer);
      clearTimeout(sendTimer);
      signal.removeEventListener("abort", onAbort);
      for (const [event, listener] of listeners) socket.off(event, listener);
      // ws may emit an asynchronous error when a connecting socket is terminated.
      const ignored = (() => undefined) as Listener;
      if (!closed) {
        socket.once("error", ignored);
        socket.once("close", (() => { socket.off("error", ignored); }) as Listener);
      }
      try { socket.terminate(); } catch { socket.off("error", ignored); }
      if (error !== undefined) reject(error); else resolve(value);
    }
    function arm(ms: number) {
      clearTimeout(timer);
      timer = setTimeout(() => finish(new ArkAgentPlanAsrError("TIMEOUT")), Math.min(ms, Math.max(0, input.deadline_at_ms - Date.now())));
    }
    function send(frame: Uint8Array, done: () => void) {
      if (settled) return;
      try {
        socket.send(frame, error => {
          if (settled) return;
          if (error !== undefined) finish(new ArkAgentPlanAsrError(submitted ? "SUBMISSION_UNKNOWN" : "UPSTREAM_UNAVAILABLE"));
          else done();
        });
      } catch { finish(new ArkAgentPlanAsrError(submitted ? "SUBMISSION_UNKNOWN" : "UPSTREAM_UNAVAILABLE")); }
    }
    function sendAudio() {
      if (settled) return;
      const end = Math.min(offset + 6400, input.audio.byteLength);
      const last = end === input.audio.byteLength;
      const frame = encodeArkAgentPlanAsrAudio(input.audio.subarray(offset, end), sequence++, last);
      offset = end;
      lastSubmitted = last;
      send(frame, () => {
        if (last) {
          sendComplete = true;
          if (terminal !== undefined) finish(undefined, terminal.value);
        } else sendTimer = setTimeout(sendAudio, 200);
      });
    }
    function onOpen() {
      if (settled) return;
      submitted = true;
      arm(input.first_byte_timeout_ms);
      send(startRequest, () => undefined);
    }
    function onMessage(data: unknown, binary: unknown) {
      if (settled) return;
      try {
        if (binary !== true || !ArrayBuffer.isView(data) || data.byteLength > 1024 * 1024) throw new ArkAgentPlanAsrError("OUTPUT_INVALID");
        const frame = decodeArkAgentPlanAsrFrame(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
        if (frame.error_code !== undefined) {
          const code = frame.error_code;
          throw new ArkAgentPlanAsrError(code === 45000081 ? "TIMEOUT" : code >= 55000000 && code < 56000000 ? "UPSTREAM_UNAVAILABLE" : "UPSTREAM_REJECTED");
        }
        arm(input.idle_timeout_ms);
        if (frame.terminal) {
          if (!lastSubmitted) throw new ArkAgentPlanAsrError("OUTPUT_INVALID");
          terminal = { value: frame.payload };
          if (sendComplete) finish(undefined, frame.payload);
        } else if (!acknowledged) {
          acknowledged = true;
          sendAudio();
        }
      } catch (error) { finish(error instanceof ArkAgentPlanAsrError ? error : new ArkAgentPlanAsrError("OUTPUT_INVALID")); }
    }
    function onAbort() { finish(new ArkAgentPlanAsrError("CANCELLED")); }
    function onError() { finish(new ArkAgentPlanAsrError(submitted ? "SUBMISSION_UNKNOWN" : "UPSTREAM_UNAVAILABLE")); }
    function onClose() { closed = true; finish(new ArkAgentPlanAsrError(submitted ? "SUBMISSION_UNKNOWN" : "UPSTREAM_UNAVAILABLE")); }
    function onRejected(_request: unknown, response: unknown) {
      const status = response !== null && typeof response === "object" && "statusCode" in response ? response.statusCode : 0;
      finish(new ArkAgentPlanAsrError(status === 401 ? "AUTHENTICATION_FAILED" : status === 403 ? "PERMISSION_DENIED" : status === 429 ? "RATE_LIMITED" : "UPSTREAM_REJECTED"));
    }
    for (const [event, listener] of listeners) socket.on(event, listener);
    signal.addEventListener("abort", onAbort, { once: true });
    arm(input.connect_timeout_ms);
    if (signal.aborted) onAbort();
  });
}

function validate(input: ArkAgentPlanAsrTransportInput, signal: AbortSignal) {
  if (signal.aborted) throw new ArkAgentPlanAsrError("CANCELLED");
  if (!(input.audio instanceof Uint8Array) || input.audio.byteLength === 0 || input.audio.byteLength % 2 !== 0 || input.audio.byteLength > ARK_AGENT_PLAN_ASR_MAX_PCM_BYTES || !Number.isSafeInteger(input.deadline_at_ms) || input.deadline_at_ms <= Date.now() || ![input.connect_timeout_ms, input.first_byte_timeout_ms, input.idle_timeout_ms].every(value => Number.isSafeInteger(value) && value > 0 && value <= providerRequestTimeoutPolicy.max_ms) || !credentialRefSchema.safeParse(input.credential?.credential_ref).success || !credentialPurposeSchema.safeParse(input.credential?.purpose).success || input.credential.purpose.authorization !== "api-key" || input.credential.purpose.provider_id !== "volcengine-agent-plan" || input.credential.placements.length !== 1 || !credentialPlacementSchema.safeParse(input.credential.placements[0]).success || input.credential.placements[0]?.kind !== "header-api-key" || input.credential.placements[0].name !== "x-api-key") throw new ArkAgentPlanAsrError("CONFIG_INVALID");
}
