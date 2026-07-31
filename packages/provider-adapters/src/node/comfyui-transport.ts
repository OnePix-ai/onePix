import { File } from "node:buffer";

import {
  ProviderOperationError,
  providerExecutionLimitsSchema,
  type ProviderExecutionLimits,
} from "@onepix/model-ports";
import type { LocalServiceCapability } from "@onepix/resources";
import { isLocalServiceCapability } from "@onepix/resources/node";
import { Agent, FormData, WebSocket, request as undiciRequest } from "undici";

import {
  ComfyUiConnectionLostError,
  ComfyUiTransportEventError,
  type ComfyUiTransportPort,
} from "../comfyui/adapter.js";
import {
  MAX_COMFYUI_EVENTS,
  comfyUiClientIdSchema,
  comfyUiOutputFileSchema,
  comfyUiPromptIdSchema,
  comfyUiPromptResponseSchema,
  comfyUiUploadResponseSchema,
  parseComfyUiHistory,
  parseComfyUiQueue,
  parseComfyUiTerminalEvent,
  type ComfyUiHistory,
  type ComfyUiOutputFile,
  type ComfyUiQueueState,
} from "../comfyui/schemas.js";
import { canonicalProviderJson } from "../core/canonical-json.js";
import { createProviderFailure } from "../core/failure.js";
import { parseBoundedProviderJson } from "../openai-compatible/schemas.js";
import type { ResolvedWorkflowResource } from "../workflow/contracts.js";

const MAX_HTTP_BODY_BYTES = 8 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 64 * 1024 * 1024;
const MAX_WEBSOCKET_FRAME_BYTES = 1024 * 1024;

export interface ComfyUiLocalTransportOptions {
  readonly capability: LocalServiceCapability;
  readonly limits: ProviderExecutionLimits;
  readonly origin: string;
}

export interface ComfyUiViewResponse {
  readonly body: Uint8Array;
  readonly content_type: string;
}

export class ComfyUiLocalTransport implements ComfyUiTransportPort {
  readonly #capability: LocalServiceCapability;
  readonly #limits: ProviderExecutionLimits;
  readonly #origin: string;

  constructor(options: ComfyUiLocalTransportOptions) {
    if (!isLocalServiceCapability(options.capability)) throw invalidConfiguration();
    const origin = exactLoopbackOrigin(options.origin);
    const parsed = new URL(origin);
    if (
      options.capability.protocol !== "http:" ||
      options.capability.host !== "127.0.0.1" ||
      options.capability.port !== Number(parsed.port) ||
      !options.capability.allows(`${origin}/prompt`) ||
      !options.capability.allows(`${origin}/ws`)
    ) throw invalidConfiguration();
    this.#capability = options.capability;
    this.#limits = Object.freeze(providerExecutionLimitsSchema.parse(options.limits));
    this.#origin = origin;
  }

  async submit(
    prompt: Record<string, unknown>,
    clientId: string,
    signal: AbortSignal,
  ): Promise<{ readonly prompt_id: string }> {
    const parsedClientId = comfyUiClientIdSchema.parse(clientId);
    const body = await this.#json("POST", "/prompt", { client_id: parsedClientId, prompt }, signal);
    try {
      return Object.freeze(comfyUiPromptResponseSchema.parse(parseBoundedProviderJson(body)));
    } catch {
      throw upstreamRejected();
    }
  }

  async history(promptId: string, signal: AbortSignal): Promise<ComfyUiHistory | undefined> {
    const parsedPromptId = comfyUiPromptIdSchema.parse(promptId);
    const body = await this.#request("GET", `/history/${parsedPromptId}`, undefined, signal);
    try {
      return parseComfyUiHistory(body, parsedPromptId);
    } catch {
      throw upstreamRejected();
    }
  }

  async queue(signal: AbortSignal): Promise<ComfyUiQueueState> {
    const body = await this.#request("GET", "/queue", undefined, signal);
    try {
      return parseComfyUiQueue(body);
    } catch {
      throw upstreamRejected();
    }
  }

  async deletePending(promptId: string, signal: AbortSignal): Promise<void> {
    const parsedPromptId = comfyUiPromptIdSchema.parse(promptId);
    await this.#json("POST", "/queue", { delete: [parsedPromptId] }, signal);
  }

  async interrupt(signal: AbortSignal): Promise<void> {
    await this.#json("POST", "/interrupt", {}, signal);
  }

  async upload(
    resource: ResolvedWorkflowResource,
    signal: AbortSignal,
  ): Promise<{ readonly name: string; readonly subfolder: string; readonly type: "input" }> {
    try {
      const scope = createRequestScope(signal, this.#limits.total_timeout_ms);
      try {
        const bytes = await consumeResource(resource, scope.signal);
        const form = new FormData();
        form.append("image", new File([bytes], resource.filename, { type: resource.content_type }));
        form.append("overwrite", "false");
        form.append("type", "input");
        const body = await this.#request("POST", "/upload/image", form, scope.signal);
        try {
          return Object.freeze(comfyUiUploadResponseSchema.parse(parseBoundedProviderJson(body)));
        } catch {
          throw upstreamRejected();
        }
      } catch (value) {
        throw mapTransportError(value, scope);
      } finally {
        scope.close();
      }
    } catch (value) {
      if (value instanceof ProviderOperationError) throw value;
      throw upstreamRejected();
    }
  }

  viewUrl(untrusted: ComfyUiOutputFile): string {
    const url = `${this.#origin}${this.#viewPath(untrusted)}`;
    if (!this.#capability.allows(url)) throw invalidConfiguration();
    return url;
  }

  async readView(
    untrusted: ComfyUiOutputFile,
    signal: AbortSignal,
  ): Promise<ComfyUiViewResponse> {
    const path = this.#viewPath(untrusted);
    const response = await this.#requestResponse("GET", path, undefined, signal, {}, true);
    const contentType = singleHeader(response.headers, "content-type");
    const contentLength = singleHeader(response.headers, "content-length");
    const contentEncoding = singleHeader(response.headers, "content-encoding");
    const mime = contentType === undefined ? undefined : parseMimeEssence(contentType);
    if (
      mime === undefined ||
      contentEncoding !== undefined ||
      (contentLength !== undefined && !validContentLength(contentLength, response.body.byteLength))
    ) throw upstreamRejected();
    return Object.freeze({
      body: new Uint8Array(response.body),
      content_type: mime,
    });
  }

  waitForCompletion(clientId: string, promptId: string, signal: AbortSignal): Promise<"success"> {
    const parsedClientId = comfyUiClientIdSchema.parse(clientId);
    const parsedPromptId = comfyUiPromptIdSchema.parse(promptId);
    const capabilityUrl = `${this.#origin}/ws?clientId=${encodeURIComponent(parsedClientId)}`;
    if (!this.#capability.allows(capabilityUrl)) return Promise.reject(invalidConfiguration());
    const webSocketUrl = `ws://${new URL(this.#origin).host}/ws?clientId=${encodeURIComponent(parsedClientId)}`;
    const scope = createRequestScope(signal, this.#limits.total_timeout_ms);
    const dispatcher = directAgent(this.#limits.connect_timeout_ms);

    return new Promise<"success">((resolve, reject) => {
      let socket: InstanceType<typeof WebSocket>;
      let events = 0;
      let settled = false;
      const finish = (outcome: "success" | unknown) => {
        if (settled) return;
        settled = true;
        scope.signal.removeEventListener("abort", onAbort);
        try { socket.close(); } catch { /* Closing a failed handshake is best-effort. */ }
        void dispatcher.destroy();
        scope.close();
        if (outcome === "success") resolve("success");
        else reject(mapTransportError(outcome, scope));
      };
      const onAbort = () => finish(new RequestStoppedError());
      try {
        socket = new WebSocket(webSocketUrl, { dispatcher });
        socket.binaryType = "arraybuffer";
        socket.addEventListener("message", (event) => {
          void messageFrame(event.data).then((frame) => {
            if (settled) return;
            events += 1;
            if (events > MAX_COMFYUI_EVENTS) {
              finish(new UpstreamRejectedError());
              return;
            }
            if (!frame.text) return;
            let terminal;
            try {
              terminal = parseComfyUiTerminalEvent(frame.bytes);
            } catch {
              finish(new UpstreamRejectedError());
              return;
            }
            if (terminal === undefined || terminal.data.prompt_id !== parsedPromptId) return;
            if (terminal.type === "execution_success") finish("success");
            else finish(new ComfyUiTransportEventError(
              terminal.type === "execution_interrupted" ? "interrupted" : "error",
            ));
          }, () => finish(new UpstreamRejectedError()));
        });
        socket.addEventListener("error", () => finish(new ComfyUiConnectionLostError()));
        socket.addEventListener("close", () => finish(new ComfyUiConnectionLostError()));
        scope.signal.addEventListener("abort", onAbort, { once: true });
        if (scope.signal.aborted) onAbort();
      } catch (value) {
        void dispatcher.destroy();
        scope.close();
        reject(mapTransportError(value, scope));
      }
    });
  }

  async #json(
    method: "POST",
    path: "/interrupt" | "/prompt" | "/queue",
    value: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    let body: Uint8Array;
    try {
      body = new TextEncoder().encode(canonicalProviderJson(value));
      if (body.byteLength > MAX_HTTP_BODY_BYTES) throw new TypeError();
    } catch {
      throw invalidConfiguration();
    }
    return this.#request(method, path, body, signal, { "content-type": "application/json" });
  }

  async #request(
    method: "GET" | "POST",
    path: string,
    body: Uint8Array | FormData | undefined,
    signal: AbortSignal,
    headers: Readonly<Record<string, string>> = {},
  ): Promise<Uint8Array> {
    return (await this.#requestResponse(method, path, body, signal, headers, false)).body;
  }

  async #requestResponse(
    method: "GET" | "POST",
    path: string,
    body: Uint8Array | FormData | undefined,
    signal: AbortSignal,
    headers: Readonly<Record<string, string>>,
    permitView: boolean,
  ): Promise<{
    readonly body: Uint8Array;
    readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>;
  }> {
    if (!(permitView ? isExactViewRoute(path) : isExactRoute(path))) throw invalidConfiguration();
    const url = `${this.#origin}${path}`;
    if (!this.#capability.allows(url)) throw invalidConfiguration();
    const scope = createRequestScope(signal, this.#limits.total_timeout_ms);
    const dispatcher = directAgent(this.#limits.connect_timeout_ms);
    try {
      const response = await undiciRequest(url, {
        ...(body === undefined ? {} : { body }),
        bodyTimeout: this.#limits.idle_timeout_ms,
        dispatcher,
        headers,
        headersTimeout: this.#limits.first_byte_timeout_ms,
        idempotent: method === "GET",
        method,
        signal: scope.signal,
      });
      const contentLength = singleHeader(response.headers, "content-length");
      if (
        response.statusCode < 200 ||
        response.statusCode >= 300 ||
        (contentLength !== undefined && !validDeclaredContentLength(contentLength))
      ) throw new UpstreamRejectedError();
      const responseBody = await consumeBody(response.body);
      return Object.freeze({
        body: responseBody,
        headers: Object.freeze({ ...response.headers }),
      });
    } catch (value) {
      throw mapTransportError(value, scope);
    } finally {
      await dispatcher.destroy();
      scope.close();
    }
  }

  #viewPath(untrusted: ComfyUiOutputFile): string {
    let output: ComfyUiOutputFile;
    try {
      output = comfyUiOutputFileSchema.parse(untrusted);
    } catch {
      throw invalidConfiguration();
    }
    const query = new URLSearchParams({
      filename: output.filename,
      subfolder: output.subfolder,
      type: output.type,
    });
    return `/view?${query.toString()}`;
  }
}

function exactLoopbackOrigin(value: string): string {
  if (!/^http:\/\/127\.0\.0\.1:(?:[1-9][0-9]{0,4})$/u.test(value)) throw invalidConfiguration();
  const url = new URL(value);
  const port = Number(url.port);
  if (url.origin !== value || !Number.isSafeInteger(port) || port > 65_535) throw invalidConfiguration();
  return value;
}

function isExactRoute(value: string): boolean {
  return /^\/(?:prompt|queue|interrupt|upload\/image|history\/[A-Za-z0-9._-]+)$/u.test(value);
}

function isExactViewRoute(value: string): boolean {
  const parsed = new URL(value, "http://127.0.0.1");
  if (parsed.pathname !== "/view" || parsed.hash !== "") return false;
  const keys = [...parsed.searchParams.keys()];
  return keys.length === 3 &&
    keys[0] === "filename" &&
    keys[1] === "subfolder" &&
    keys[2] === "type" &&
    parsed.searchParams.getAll("filename").length === 1 &&
    parsed.searchParams.getAll("subfolder").length === 1 &&
    parsed.searchParams.getAll("type").length === 1;
}

function singleHeader(
  headers: Readonly<Record<string, string | readonly string[] | undefined>>,
  name: string,
): string | undefined {
  const value = headers[name];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.includes(",")) throw new UpstreamRejectedError();
  return value;
}

function validDeclaredContentLength(value: string): boolean {
  if (!/^(?:0|[1-9][0-9]*)$/u.test(value)) return false;
  const size = Number(value);
  return Number.isSafeInteger(size) && size <= MAX_HTTP_BODY_BYTES;
}

function validContentLength(value: string, observed: number): boolean {
  return validDeclaredContentLength(value) && Number(value) === observed;
}

function parseMimeEssence(value: string): string | undefined {
  const [essence, ...parameters] = value.split(";");
  if (
    essence === undefined ||
    parameters.some((parameter) => parameter.trim() === "") ||
    !/^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}$/u.test(essence.trim())
  ) return undefined;
  return essence.trim().toLowerCase();
}

async function consumeResource(resource: ResolvedWorkflowResource, signal: AbortSignal): Promise<Uint8Array> {
  if (
    !Number.isSafeInteger(resource.size) ||
    resource.size < 0 ||
    resource.size > MAX_UPLOAD_BYTES ||
    !validUploadFilename(resource.filename) ||
    !/^[a-z0-9][a-z0-9.+-]{0,126}\/[a-z0-9][a-z0-9.+-]{0,126}$/u.test(resource.content_type)
  ) throw invalidConfiguration();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let iterator: AsyncIterator<Uint8Array> | undefined;
  try {
    iterator = resource.stream[Symbol.asyncIterator]();
    for (;;) {
      const next = await iteratorNext(iterator, signal);
      if (next.done) break;
      const chunk = next.value;
      if (signal.aborted || !(chunk instanceof Uint8Array)) throw new RequestStoppedError();
      size += chunk.byteLength;
      if (size > resource.size || size > MAX_UPLOAD_BYTES) throw new UpstreamRejectedError();
      chunks.push(new Uint8Array(chunk));
    }
  } catch (value) {
    if (signal.aborted) throw cancelled();
    if (value instanceof ProviderOperationError) throw value;
    throw upstreamRejected();
  } finally {
    if (iterator?.return !== undefined) {
      try {
        void Promise.resolve(iterator.return()).catch(() => undefined);
      } catch {
        // Iterator cleanup is best-effort after the transport outcome is fixed.
      }
    }
  }
  if (size !== resource.size) throw upstreamRejected();
  return new Uint8Array(Buffer.concat(chunks, size));
}

function iteratorNext<T>(iterator: AsyncIterator<T>, signal: AbortSignal): Promise<IteratorResult<T>> {
  if (signal.aborted) return Promise.reject(new RequestStoppedError());
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (outcome: "resolve" | "reject", value: IteratorResult<T> | unknown) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      if (outcome === "resolve") resolve(value as IteratorResult<T>);
      else reject(value);
    };
    const onAbort = () => finish("reject", new RequestStoppedError());
    signal.addEventListener("abort", onAbort, { once: true });
    void Promise.resolve().then(() => iterator.next()).then(
      (value) => finish("resolve", value),
      (value: unknown) => finish("reject", value),
    );
    if (signal.aborted) onAbort();
  });
}

function validUploadFilename(value: string): boolean {
  return value.length > 0 && value.length <= 255 && value !== "." && value !== ".." && !/[\\/\0]/u.test(value);
}

async function consumeBody(body: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.byteLength;
    if (size > MAX_HTTP_BODY_BYTES) throw new UpstreamRejectedError();
    chunks.push(chunk);
  }
  return new Uint8Array(Buffer.concat(chunks, size));
}

async function messageFrame(value: unknown): Promise<{ readonly bytes: Uint8Array; readonly text: boolean }> {
  let bytes: Uint8Array;
  let text = false;
  if (typeof value === "string") {
    bytes = new TextEncoder().encode(value);
    text = true;
  } else if (value instanceof ArrayBuffer) {
    bytes = new Uint8Array(value);
  } else if (value instanceof Blob) {
    bytes = new Uint8Array(await value.arrayBuffer());
  } else {
    throw new UpstreamRejectedError();
  }
  if (bytes.byteLength > MAX_WEBSOCKET_FRAME_BYTES) throw new UpstreamRejectedError();
  return { bytes, text };
}

function directAgent(connectTimeoutMs: number): Agent {
  return new Agent({
    connect: { timeout: connectTimeoutMs },
    maxHeaderSize: 16 * 1024,
  });
}

interface RequestScope {
  readonly callerSignal: AbortSignal;
  readonly signal: AbortSignal;
  readonly timedOut: () => boolean;
  close(): void;
}

function createRequestScope(callerSignal: AbortSignal, timeoutMs: number): RequestScope {
  const controller = new AbortController();
  let expired = false;
  const onAbort = () => controller.abort();
  callerSignal.addEventListener("abort", onAbort, { once: true });
  if (callerSignal.aborted) controller.abort();
  const timer = setTimeout(() => {
    expired = true;
    controller.abort();
  }, timeoutMs);
  timer.unref();
  return {
    callerSignal,
    signal: controller.signal,
    timedOut: () => expired,
    close() {
      clearTimeout(timer);
      callerSignal.removeEventListener("abort", onAbort);
    },
  };
}

function mapTransportError(value: unknown, scope: RequestScope): unknown {
  if (value instanceof ComfyUiTransportEventError) return value;
  if (scope.callerSignal.aborted) return cancelled();
  if (scope.timedOut()) return timeout();
  if (value instanceof ComfyUiConnectionLostError) return value;
  if (value instanceof ProviderOperationError) return value;
  if (value instanceof UpstreamRejectedError) return upstreamRejected();
  return networkUnavailable();
}

function invalidConfiguration(): ProviderOperationError {
  return operationError("CONFIG_INVALID", "configure", false);
}

function cancelled(): ProviderOperationError {
  return operationError("CANCELLED", "cancel", false);
}

function timeout(): ProviderOperationError {
  return operationError("TIMEOUT", "connect", true);
}

function upstreamRejected(): ProviderOperationError {
  return operationError("UPSTREAM_REJECTED", "decode", false);
}

function networkUnavailable(): ProviderOperationError {
  return operationError("NETWORK_UNAVAILABLE", "connect", true);
}

function operationError(
  code: "CANCELLED" | "CONFIG_INVALID" | "NETWORK_UNAVAILABLE" | "TIMEOUT" | "UPSTREAM_REJECTED",
  phase: "cancel" | "configure" | "connect" | "decode",
  retryable: boolean,
): ProviderOperationError {
  return new ProviderOperationError(createProviderFailure({
    adapter: ADAPTER,
    code,
    correlation_id: "correlation_00000000000000000000000000",
    detail: "ComfyUI local transport failed",
    phase,
    provider_id: "comfyui.local",
    retryable,
  }));
}

const ADAPTER = { id: "comfyui", version: "1.0.0" } as const;
class RequestStoppedError extends Error {}
class UpstreamRejectedError extends Error {}
