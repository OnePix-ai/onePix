import type { LookupFunction } from "node:net";

import {
  ProviderOperationError,
  type CredentialResolverPort,
} from "@onepix/model-ports";
import {
  Agent,
  Client,
  ProxyAgent,
  request as undiciRequest,
  type Dispatcher,
} from "undici";

import { createProviderFailure } from "../core/failure.js";
import type {
  AuthorizedOrigin,
  ProviderHttpRequest,
  ProviderHttpResponse,
} from "../http/contracts.js";
import { ProviderEndpointPolicy } from "../http/endpoint-policy.js";
import { isAuthorizedProviderRedirect } from "../internal/provider-http-redirect.js";
import {
  observeProviderHttpTransportRequest,
  observeProviderHttpTransportSelection,
  readProviderHttpTransportRequestExecutor,
  readProviderHttpTransportRequestObserver,
  readProviderHttpTransportTestObserver,
  type ProviderHttpTransportRequestExecutor,
  type ProviderHttpTransportRequestObserver,
  type ProviderHttpTransportTestObserver,
} from "../internal/provider-http-transport-test-seam.js";

export const MAX_PROVIDER_REDIRECTS = 3;
export const MAX_PROVIDER_REQUEST_BODY_BYTES = 1024 * 1024;
export const MAX_PROVIDER_REQUEST_HEADER_BYTES = 16 * 1024;
export const MAX_PROVIDER_RESPONSE_BODY_BYTES = 8 * 1024 * 1024;

function isSafeProviderHeaderName(name: string): boolean {
  return ![
    "authorization",
    "rawbody",
    "rawproviderresponse",
    "rawmodelresponse",
    "rawresponse",
  ].includes(name.replace(/[^A-Za-z0-9]/gu, "").toLowerCase());
}

export interface ProviderHttpTransportOptions {
  readonly credentialResolver: CredentialResolverPort;
  readonly endpointPolicy: ProviderEndpointPolicy;
}

export class ProviderHttpTransport {
  readonly #credentialResolver: CredentialResolverPort;
  readonly #endpointPolicy: ProviderEndpointPolicy;
  readonly #requestExecutor: ProviderHttpTransportRequestExecutor;
  readonly #requestObserver: ProviderHttpTransportRequestObserver | undefined;
  readonly #testObserver: ProviderHttpTransportTestObserver | undefined;

  constructor(options: ProviderHttpTransportOptions) {
    this.#credentialResolver = options.credentialResolver;
    this.#endpointPolicy = options.endpointPolicy;
    this.#requestExecutor =
      readProviderHttpTransportRequestExecutor(options) ?? undiciRequest;
    this.#requestObserver = readProviderHttpTransportRequestObserver(options);
    this.#testObserver = readProviderHttpTransportTestObserver(options);
  }

  async request(
    input: ProviderHttpRequest,
    signal: AbortSignal,
  ): Promise<ProviderHttpResponse> {
    const snapshot = snapshotRequest(input);
    const scope = createRequestScope(signal, snapshot.limits.total_timeout_ms);

    try {
      const route = await this.#authorizeRoute(snapshot, scope.signal);
      const send = (bearerSecret?: Uint8Array) =>
        this.#send(snapshot, route, scope.signal, bearerSecret);
      let result: ProviderHttpResponse;
      if (snapshot.authorization === undefined) {
        result = await send();
      } else {
        const lease = await resolveCredentialLease(
          this.#credentialResolver,
          snapshot.authorization,
          scope.signal,
        );
        if (scope.signal.aborted) throw new RequestAbortedError();
        result = await lease.use((secret) => send(secret));
      }
      throwIfStopped(scope);
      return result;
    } catch (value) {
      throw mapTransportError(value, scope);
    } finally {
      scope.close();
    }
  }

  async #send(
    input: ProviderHttpRequest,
    initialRoute: AuthorizedRoute,
    signal: AbortSignal,
    bearerSecret?: Uint8Array,
  ): Promise<ProviderHttpResponse> {
    let redirectCount = 0;
    let route = initialRoute;

    for (;;) {
      const dispatcher = dispatcherFor(
        route.target,
        route.proxy,
        input.limits.connect_timeout_ms,
        this.#testObserver,
      );
      let redirected = false;

      try {
        const headers = bearerSecret === undefined
          ? input.headers
          : headersWithBearer(input.headers, bearerSecret);
        const requestOptions = {
          ...(input.body === undefined ? {} : { body: input.body }),
          bodyTimeout: input.limits.idle_timeout_ms,
          dispatcher,
          headers,
          headersTimeout: input.limits.first_byte_timeout_ms,
          idempotent: input.operation !== "non-idempotent-submit",
          maxRedirections: 0 as const,
          method: input.method,
          signal,
        };
        observeProviderHttpTransportRequest(this.#requestObserver, {
          idempotent: requestOptions.idempotent,
          method: input.method,
        });
        const response = await this.#requestExecutor(
          `${route.target.origin}${input.path}`,
          requestOptions,
        );

        if (response.statusCode >= 300 && response.statusCode < 400) {
          await consumeBounded(response.body);
          if (
            (response.statusCode !== 307 && response.statusCode !== 308) ||
            redirectCount >= MAX_PROVIDER_REDIRECTS ||
            !isAuthorizedProviderRedirect(
              headerValue(response.headers.location),
              route.target.origin,
              input.path,
            )
          ) {
            throw new RedirectRejectedError();
          }
          redirectCount += 1;
          redirected = true;
        } else {
          const body = await consumeBounded(response.body);
          return Object.freeze({
            body,
            headers: freezeResponseHeaders(response.headers),
            status: response.statusCode,
          });
        }
      } finally {
        await dispatcher.destroy();
      }
      if (redirected) {
        route = await this.#authorizeRoute(input, signal);
      }
    }
  }

  async #authorizeRoute(
    input: ProviderHttpRequest,
    signal: AbortSignal,
  ): Promise<AuthorizedRoute> {
    const target = await withPhaseTimeout(
      this.#endpointPolicy.authorize(input.origin, signal),
      input.limits.connect_timeout_ms,
      signal,
    );
    const proxy = input.proxy === null
      ? undefined
      : await withPhaseTimeout(
          this.#endpointPolicy.authorizeProxy(input.proxy.origin, signal),
          input.limits.connect_timeout_ms,
          signal,
        );
    return proxy === undefined ? { target } : { proxy, target };
  }
}

interface AuthorizedRoute {
  readonly proxy?: AuthorizedOrigin;
  readonly target: AuthorizedOrigin;
}

function snapshotRequest(input: ProviderHttpRequest): ProviderHttpRequest {
  if (
    input.method !== "GET" &&
    input.method !== "POST"
  ) {
    throw configInvalid();
  }
  if (
    input.path.startsWith("//") ||
    !/^\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/u.test(input.path) ||
    new URL(input.path, "https://provider.invalid").pathname !== input.path
  ) {
    throw configInvalid();
  }
  const limits = {
    connect_timeout_ms: validDuration(input.limits.connect_timeout_ms),
    first_byte_timeout_ms: validDuration(input.limits.first_byte_timeout_ms),
    idle_timeout_ms: validDuration(input.limits.idle_timeout_ms),
    total_timeout_ms: validDuration(input.limits.total_timeout_ms),
  };
  if (
    input.body !== undefined &&
    (
      !(input.body instanceof Uint8Array) ||
      input.body.byteLength > MAX_PROVIDER_REQUEST_BODY_BYTES
    )
  ) {
    throw configInvalid();
  }

  const headerEntries: Array<readonly [string, string]> = [];
  let headerBytes = 0;
  for (const [name, value] of Object.entries(input.headers)) {
    if (
      typeof value !== "string" ||
      /[\r\n]/u.test(name) ||
      /[\r\n]/u.test(value) ||
      !isSafeProviderHeaderName(name) ||
      name.toLowerCase() === "cookie" ||
      name.toLowerCase() === "host" ||
      name.toLowerCase() === ":authority"
    ) {
      throw configInvalid();
    }
    headerBytes += Buffer.byteLength(name) + Buffer.byteLength(value) + 4;
    if (headerBytes > MAX_PROVIDER_REQUEST_HEADER_BYTES) {
      throw configInvalid();
    }
    headerEntries.push([name, value]);
  }

  const headers = Object.fromEntries(headerEntries);

  const authorization = input.authorization;
  if (
    authorization !== undefined &&
    authorization.scheme !== "bearer"
  ) {
    throw configInvalid();
  }

  return Object.freeze({
    ...(authorization === undefined ? {} : { authorization }),
    ...(input.body === undefined ? {} : { body: input.body }),
    headers: Object.freeze(headers),
    limits: Object.freeze(limits),
    method: input.method,
    operation: input.operation,
    origin: input.origin,
    path: input.path,
    proxy: input.proxy,
  });
}

function validDuration(value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw configInvalid();
  }
  return value;
}

function headersWithBearer(
  headers: Readonly<Record<string, string>>,
  secret: Uint8Array,
): Readonly<Record<string, string>> {
  const authorization = `Bearer ${new TextDecoder().decode(secret)}`;
  if (
    /[\r\n]/u.test(authorization) ||
    headerByteLength(headers) +
      Buffer.byteLength("authorization") +
      Buffer.byteLength(authorization) +
      4 >
      MAX_PROVIDER_REQUEST_HEADER_BYTES
  ) {
    throw configInvalid();
  }
  return {
    ...headers,
    authorization,
  };
}

function headerByteLength(headers: Readonly<Record<string, string>>): number {
  return Object.entries(headers).reduce(
    (bytes, [name, value]) =>
      bytes + Buffer.byteLength(name) + Buffer.byteLength(value) + 4,
    0,
  );
}

function dispatcherFor(
  target: AuthorizedOrigin,
  proxy: AuthorizedOrigin | undefined,
  connectTimeoutMs: number,
  observer: ProviderHttpTransportTestObserver | undefined,
): Dispatcher {
  if (proxy === undefined) {
    observeProviderHttpTransportSelection(observer, {
      kind: "direct",
      target: observedOrigin(target),
    });
    return new Agent({
      connect: {
        lookup: pinnedLookup(target),
        timeout: connectTimeoutMs,
      },
      maxHeaderSize: MAX_PROVIDER_REQUEST_HEADER_BYTES,
    });
  }

  observeProviderHttpTransportSelection(observer, {
    kind: "proxy",
    proxy: observedOrigin(proxy),
    target: observedOrigin(target),
  });
  return new ProxyAgent({
    clientFactory(origin, options) {
      return new Client(origin, {
        ...options,
        connect: {
          lookup: pinnedLookup(proxy),
          timeout: connectTimeoutMs,
        },
        maxHeaderSize: MAX_PROVIDER_REQUEST_HEADER_BYTES,
      });
    },
    uri: proxy.origin,
  });
}

function observedOrigin(origin: AuthorizedOrigin): {
  readonly addresses: readonly string[];
  readonly origin: string;
} {
  return {
    addresses: origin.addresses.map(({ address }) => address),
    origin: origin.origin,
  };
}

function pinnedLookup(authorized: AuthorizedOrigin): LookupFunction {
  return ((_hostname, options, callback) => {
    const wantsAll =
      typeof options === "object" &&
      options !== null &&
      options.all === true;
    if (wantsAll) {
      callback(null, authorized.addresses.map(({ address, family }) => ({
        address,
        family,
      })));
      return;
    }

    const requestedFamily =
      typeof options === "number"
        ? options
        : typeof options === "object" && options !== null
          ? options.family
          : 0;
    const answer = authorized.addresses.find(({ family }) =>
      requestedFamily === 0 || requestedFamily === undefined ||
      family === requestedFamily
    );
    if (answer === undefined) {
      callback(new Error("Pinned provider address family is unavailable"), "", 4);
      return;
    }
    callback(null, answer.address, answer.family);
  }) as LookupFunction;
}

async function consumeBounded(
  body: AsyncIterable<Uint8Array>,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of body) {
    bytes += chunk.byteLength;
    if (bytes > MAX_PROVIDER_RESPONSE_BODY_BYTES) {
      throw new ResponseLimitError();
    }
    chunks.push(chunk);
  }
  return new Uint8Array(Buffer.concat(chunks, bytes));
}

function freezeResponseHeaders(
  headers: Readonly<Record<string, string | string[] | undefined>>,
): Readonly<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined) {
      result[name.toLowerCase()] = Array.isArray(value)
        ? value.join(", ")
        : value;
    }
  }
  return Object.freeze(result);
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

interface RequestScope {
  readonly callerSignal: AbortSignal;
  readonly signal: AbortSignal;
  readonly timedOut: () => boolean;
  close(): void;
}

function createRequestScope(
  callerSignal: AbortSignal,
  totalTimeoutMs: number,
): RequestScope {
  const controller = new AbortController();
  let totalExpired = false;
  const onCallerAbort = () => controller.abort();
  callerSignal.addEventListener("abort", onCallerAbort, { once: true });
  if (callerSignal.aborted) controller.abort();
  const timer = setTimeout(() => {
    totalExpired = true;
    controller.abort();
  }, totalTimeoutMs);
  timer.unref();
  return {
    callerSignal,
    signal: controller.signal,
    timedOut: () => totalExpired,
    close() {
      clearTimeout(timer);
      callerSignal.removeEventListener("abort", onCallerAbort);
    },
  };
}

async function withPhaseTimeout<T>(
  operation: Promise<T>,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new ConnectPhaseTimeoutError()), timeoutMs);
    timer.unref();
  });
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new RequestAbortedError());
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    if (signal.aborted) throw new RequestAbortedError();
    return await Promise.race([operation, timeout, aborted]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
  }
}

async function resolveCredentialLease(
  resolver: CredentialResolverPort,
  authorization: NonNullable<ProviderHttpRequest["authorization"]>,
  signal: AbortSignal,
) {
  if (signal.aborted) throw new RequestAbortedError();
  return raceWithSignalAbort(
    resolver.resolve(
      authorization.credential_ref,
      authorization.purpose,
      signal,
    ),
    signal,
  );
}

async function raceWithSignalAbort<T>(
  operation: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new RequestAbortedError());
    signal.addEventListener("abort", onAbort, { once: true });
  });
  void operation.then(
    () => undefined,
    () => undefined,
  );
  try {
    if (signal.aborted) throw new RequestAbortedError();
    return await Promise.race([operation, aborted]);
  } finally {
    if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
  }
}

function throwIfStopped(scope: RequestScope): void {
  if (scope.callerSignal.aborted) throw cancelled();
  if (scope.timedOut()) throw timeout();
}

function mapTransportError(
  value: unknown,
  scope: RequestScope,
): ProviderOperationError {
  if (scope.callerSignal.aborted) return cancelled();
  if (scope.timedOut()) return timeout();
  if (value instanceof ProviderOperationError) return value;
  if (
    value instanceof ConnectPhaseTimeoutError ||
    undiciErrorCode(value) === "UND_ERR_CONNECT_TIMEOUT" ||
    undiciErrorCode(value) === "UND_ERR_HEADERS_TIMEOUT" ||
    undiciErrorCode(value) === "UND_ERR_BODY_TIMEOUT"
  ) {
    return timeout();
  }
  if (value instanceof ResponseLimitError || value instanceof RedirectRejectedError) {
    return operationError("UPSTREAM_REJECTED", "connect", false);
  }
  if (undiciErrorCode(value) === "UND_ERR_HEADERS_OVERFLOW") {
    return operationError("UPSTREAM_REJECTED", "connect", false);
  }
  return operationError("NETWORK_UNAVAILABLE", "connect", true);
}

function undiciErrorCode(value: unknown): string | undefined {
  return typeof value === "object" && value !== null && "code" in value
    ? String(value.code)
    : undefined;
}

function configInvalid(): ProviderOperationError {
  return operationError("CONFIG_INVALID", "configure", false);
}

function cancelled(): ProviderOperationError {
  return operationError("CANCELLED", "cancel", false);
}

function timeout(): ProviderOperationError {
  return operationError("TIMEOUT", "connect", true);
}

function operationError(
  code:
    | "CANCELLED"
    | "CONFIG_INVALID"
    | "NETWORK_UNAVAILABLE"
    | "TIMEOUT"
    | "UPSTREAM_REJECTED",
  phase: "cancel" | "configure" | "connect",
  retryable: boolean,
): ProviderOperationError {
  return new ProviderOperationError(createProviderFailure({
    adapter: { id: "provider-core", version: "1.0.0" },
    code,
    correlation_id: "correlation_00000000000000000000000000",
    detail: "Provider operation failed",
    phase,
    provider_id: "provider-core",
    retryable,
  }));
}

class ConnectPhaseTimeoutError extends Error {}
class RequestAbortedError extends Error {}
class RedirectRejectedError extends Error {}
class ResponseLimitError extends Error {}
