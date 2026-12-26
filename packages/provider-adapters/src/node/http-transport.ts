import type { LookupFunction } from "node:net";
import { Readable } from "node:stream";
import { finished } from "node:stream/promises";

import {
  ProviderOperationError,
  credentialPlacementSchema,
  credentialPurposeSchema,
  credentialRefSchema,
  providerLocalConfigurationIssueSchema,
  strictJsonRecordSchema,
  type CredentialResolverPort,
  type StrictJsonRecord,
  type StrictJsonValue,
} from "@onepix/model-ports";
import {
  Agent,
  Client,
  ProxyAgent,
  request as undiciRequest,
  type Dispatcher,
} from "undici";

import { createProviderFailure } from "../core/failure.js";
import { canonicalProviderJson } from "../core/canonical-json.js";
import { signVolcengineRequest } from "./volcengine-signature.js";
import type {
  AuthorizedOrigin,
  ProviderHttpMultipart,
  ProviderHttpRequest,
  ProviderHttpRequestInput,
  ProviderHttpResponse,
  ProviderHttpStreamResponse,
} from "../http/contracts.js";
import { ProviderEndpointPolicy } from "../http/endpoint-policy.js";
import {
  composeProviderRequestTarget,
  snapshotComposedProviderRequestTarget,
} from "../http/request-target.js";
import { isAuthorizedProviderRedirect } from "../internal/provider-http-redirect.js";
import {
  authorizedLocalProviderOriginForRequest,
  transferLocalProviderRequestAuthority,
} from "../internal/provider-local-http-authority.js";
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
import {
  assertSafeKlingJwtClock,
  KlingCredentialError,
  withKlingJwtAuthorization,
} from "./kling-jwt.js";
import { snapshotOwnDataEntries } from "./untrusted-snapshot.js";
import { matchesTextBodyTarget, providerTextBodyLimit } from "../http/text-request-body.js";

export const MAX_PROVIDER_REDIRECTS = 3;
export const MAX_PROVIDER_REQUEST_BODY_BYTES = 1024 * 1024;
export const MAX_PROVIDER_REQUEST_HEADER_BYTES = 16 * 1024;
export const MAX_PROVIDER_RESPONSE_BODY_BYTES = 8 * 1024 * 1024;
const MAX_PROVIDER_MEDIA_RESPONSE_BODY_BYTES = 64 * 1024 * 1024;
const MAX_PROVIDER_QUERY_FIELDS = 16;
const MAX_PROVIDER_QUERY_NAME_LENGTH = 64;
const MAX_PROVIDER_QUERY_VALUE_LENGTH = 4_096;
const MAX_PROVIDER_QUERY_BYTES = 8_192;
const PROVIDER_MULTIPART_BOUNDARY = "onepix-provider-multipart-7MA4YWxkTrZu0gW";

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
  readonly clock?: ProviderTransportClock;
  readonly credentialResolver: CredentialResolverPort;
  readonly endpointPolicy: ProviderEndpointPolicy;
}

export interface ProviderTransportClock {
  now(): number;
}

export type ProviderHttpRequestBody = AsyncIterable<Uint8Array> | Uint8Array;

export interface PreparedProviderHttpRequestBody {
  readonly body?: ProviderHttpRequestBody;
  readonly headers?: Readonly<Record<string, string>>;
  cleanup?(): Promise<void> | void;
}

export type ProviderHttpRequestBodyFactory = (
  secret: Uint8Array | undefined,
  signal: AbortSignal,
) => PreparedProviderHttpRequestBody;

type LocalConfigurationIssue = ReturnType<typeof providerLocalConfigurationIssueSchema.parse>;
const localHttpRejections = new WeakMap<ProviderOperationError, { request: ProviderHttpRequest; reason: LocalConfigurationIssue }>();

/** The runtime only records a refusal while its request still cannot have reached transport. */
export function readProviderHttpLocalRejection(error: ProviderOperationError, request: ProviderHttpRequest): LocalConfigurationIssue | undefined {
  const rejection = localHttpRejections.get(error);
  return rejection?.request === request ? rejection.reason : undefined;
}

export class ProviderHttpTransport {
  readonly #runtime: ProviderHttpTransportRuntime;

  constructor(options: ProviderHttpTransportOptions) {
    this.#runtime = new ProviderHttpTransportRuntime(options);
  }

  async request(
    input: ProviderHttpRequestInput,
    signal: AbortSignal,
  ): Promise<ProviderHttpResponse> {
    const snapshot = snapshotProviderHttpRequest(input);
    return await this.#runtime.request(
      snapshot,
      signal,
      (secret) => encodedRequestBody(snapshot, secret),
    );
  }

  async consumeStream<T>(
    input: ProviderHttpRequestInput,
    signal: AbortSignal,
    consumer: (response: ProviderHttpStreamResponse) => Promise<T>,
  ): Promise<T> {
    const snapshot = snapshotProviderHttpRequest(input);
    return await this.#runtime.consumeStream(
      snapshot,
      signal,
      (secret) => encodedRequestBody(snapshot, secret),
      consumer,
    );
  }
}

export class ProviderHttpTransportRuntime {
  readonly #clock: ProviderTransportClock;
  readonly #credentialResolver: CredentialResolverPort;
  readonly #endpointPolicy: ProviderEndpointPolicy;
  readonly #maxResponseBodyBytes: number;
  readonly #requestExecutor: ProviderHttpTransportRequestExecutor;
  readonly #requestObserver: ProviderHttpTransportRequestObserver | undefined;
  readonly #testObserver: ProviderHttpTransportTestObserver | undefined;

  constructor(
    options: ProviderHttpTransportOptions,
    maxResponseBodyBytes = MAX_PROVIDER_RESPONSE_BODY_BYTES,
  ) {
    if (
      !Number.isSafeInteger(maxResponseBodyBytes) ||
      maxResponseBodyBytes < 1 ||
      maxResponseBodyBytes > MAX_PROVIDER_MEDIA_RESPONSE_BODY_BYTES
    ) throw configInvalid();
    this.#clock = options.clock ?? { now: Date.now };
    this.#credentialResolver = options.credentialResolver;
    this.#endpointPolicy = options.endpointPolicy;
    this.#maxResponseBodyBytes = maxResponseBodyBytes;
    this.#requestExecutor =
      readProviderHttpTransportRequestExecutor(options) ?? undiciRequest;
    this.#requestObserver = readProviderHttpTransportRequestObserver(options);
    this.#testObserver = readProviderHttpTransportTestObserver(options);
  }

  async request(
    input: ProviderHttpRequest,
    signal: AbortSignal,
    bodyFactory: ProviderHttpRequestBodyFactory,
  ): Promise<ProviderHttpResponse> {
    const scope = createRequestScope(signal, input.limits.total_timeout_ms);
    let sendEntered = false;
    let completeSubmitResponse: ProviderHttpResponse | undefined;
    const observeCompleteResponse = (response: ProviderHttpResponse) => {
      // An already-read submit receipt is evidence even when cleanup observes a stop.
      if (input.operation === "non-idempotent-submit") completeSubmitResponse = response;
    };

    try {
      const issuedAtSeconds = hasKlingPlacement(input.credential)
        ? assertSafeKlingJwtClock(this.#clock.now())
        : undefined;
      const route = await this.#authorizeRoute(input, scope.signal);
      const send = async (secret?: Uint8Array): Promise<ProviderHttpResponse> => {
        sendEntered = true;
        const encoded = bodyFactory(secret, scope.signal);
        try {
          if (issuedAtSeconds !== undefined) {
            if (secret === undefined) throw configInvalid();
            return await withKlingJwtAuthorization(
              secret,
              issuedAtSeconds,
              (authorization) => this.#send(
                input,
                route,
                scope.signal,
                encoded.body,
                encoded.headers,
                authorization,
                undefined,
                undefined,
                observeCompleteResponse,
              ),
            );
          }
          const injection = credentialInjection(input, secret, encoded.body, input.credential?.placements.some(placement => placement.kind === "volcengine-v4-hmac-sha256") ? this.#clock.now() : 0);
          return await this.#send(
            input,
            route,
            scope.signal,
            encoded.body,
            encoded.headers,
            injection.authorization,
            injection.headers,
            injection.query,
            observeCompleteResponse,
          );
        } finally {
          await encoded.cleanup?.();
        }
      };
      let result: ProviderHttpResponse;
      if (input.credential === undefined) {
        result = await send();
      } else {
        const lease = await resolveCredentialLease(
          this.#credentialResolver,
          input.credential,
          scope.signal,
        );
        if (scope.signal.aborted) throw new RequestAbortedError();
        result = await lease.use(send);
      }
      if (completeSubmitResponse === undefined) throwIfStopped(scope);
      return result;
    } catch (value) {
      if (completeSubmitResponse !== undefined) return completeSubmitResponse;
      const error = mapTransportError(value, scope);
      const failure = error.failure;
      if (!sendEntered && failure.code === "CONFIG_INVALID" && failure.phase === "configure" && !failure.retryable &&
          failure.adapter.id === "provider-core" && failure.adapter.version === "1.0.0" && failure.provider_id === "provider-core") {
        const reason = providerLocalConfigurationIssueSchema.safeParse(failure.detail);
        if (reason.success) localHttpRejections.set(error, { request: input, reason: reason.data });
      }
      throw error;
    } finally {
      scope.close();
    }
  }

  async consumeStream<T>(
    input: ProviderHttpRequest,
    signal: AbortSignal,
    bodyFactory: ProviderHttpRequestBodyFactory,
    consumer: (response: ProviderHttpStreamResponse) => Promise<T>,
  ): Promise<T> {
    const scope = createRequestScope(signal, input.limits.total_timeout_ms);
    try {
      const issuedAtSeconds = hasKlingPlacement(input.credential)
        ? assertSafeKlingJwtClock(this.#clock.now())
        : undefined;
      const route = await this.#authorizeRoute(input, scope.signal);
      const send = async (secret?: Uint8Array): Promise<T> => {
        const encoded = bodyFactory(secret, scope.signal);
        try {
          if (issuedAtSeconds !== undefined) {
            if (secret === undefined) throw configInvalid();
            return await withKlingJwtAuthorization(
              secret,
              issuedAtSeconds,
              (authorization) => this.#sendStream(
                input,
                route,
                scope.signal,
                consumer,
                encoded.body,
                encoded.headers,
                authorization,
              ),
            );
          }
          const injection = credentialInjection(input, secret, encoded.body, input.credential?.placements.some(placement => placement.kind === "volcengine-v4-hmac-sha256") ? this.#clock.now() : 0);
          return await this.#sendStream(
            input,
            route,
            scope.signal,
            consumer,
            encoded.body,
            encoded.headers,
            injection.authorization,
            injection.headers,
            injection.query,
          );
        } finally {
          await encoded.cleanup?.();
        }
      };
      let result: T;
      if (input.credential === undefined) {
        result = await send();
      } else {
        const lease = await resolveCredentialLease(
          this.#credentialResolver,
          input.credential,
          scope.signal,
        );
        if (scope.signal.aborted) throw new RequestAbortedError();
        result = await lease.use(send);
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
    requestBody?: ProviderHttpRequestBody,
    requestHeaders: Readonly<Record<string, string>> = {},
    authorization?: string,
    credentialHeaders: Readonly<Record<string, string>> = {},
    credentialQuery?: Readonly<Record<string, string>>,
    observeCompleteResponse?: (response: ProviderHttpResponse) => void,
  ): Promise<ProviderHttpResponse> {
    let redirectCount = 0;
    let route = initialRoute;
    const hasRequestBody = requestBody !== undefined;

    for (;;) {
      const dispatcher = dispatcherFor(
        route.target,
        route.proxy,
        input.limits.connect_timeout_ms,
        this.#testObserver,
      );
      let redirected = false;
      const dispatchedBody = requestBody === undefined || requestBody instanceof Uint8Array
        ? requestBody
        : Readable.from(requestBody, { highWaterMark: 0 });

      try {
        const baseHeaders = {
          ...input.headers,
          ...requestHeaders,
          ...credentialHeaders,
        };
        const headers = headersWithCredentials(baseHeaders, authorization);
        const requestOptions = {
          ...(dispatchedBody === undefined
            ? {}
            : { body: dispatchedBody }),
          bodyTimeout: input.limits.idle_timeout_ms,
          dispatcher,
          headers,
          headersTimeout: input.limits.first_byte_timeout_ms,
          idempotent: !hasRequestBody && input.operation !== "non-idempotent-submit",
          maxRedirections: 0 as const,
          method: input.method,
          signal,
        };
        observeProviderHttpTransportRequest(this.#requestObserver, {
          idempotent: requestOptions.idempotent,
          method: input.method,
        });
        const requestTarget = providerRequestTarget(input, credentialQuery);
        const response = await this.#requestExecutor(
          `${route.target.origin}${requestTarget}`,
          requestOptions,
        );

        if (response.statusCode >= 300 && response.statusCode < 400) {
          await consumeBounded(response.body, this.#maxResponseBodyBytes);
          if (
            input.redirectPolicy === "reject" ||
            hasQueryApiKeyPlacement(input.credential) ||
            hasRequestBody ||
            input.operation === "non-idempotent-submit" ||
            (response.statusCode !== 307 && response.statusCode !== 308) ||
            redirectCount >= MAX_PROVIDER_REDIRECTS ||
            !isAuthorizedProviderRedirect(
              headerValue(response.headers.location),
              route.target.origin,
              requestTarget,
            )
          ) {
            throw new RedirectRejectedError();
          }
          redirectCount += 1;
          redirected = true;
        } else {
          const body = await consumeBounded(response.body, this.#maxResponseBodyBytes);
          const completed = Object.freeze({
            body,
            headers: freezeResponseHeaders(response.headers),
            status: response.statusCode,
          });
          observeCompleteResponse?.(completed);
          return completed;
        }
      } finally {
        if (dispatchedBody instanceof Readable && !dispatchedBody.destroyed) {
          dispatchedBody.destroy();
        }
        if (dispatchedBody instanceof Readable) {
          await finished(dispatchedBody).catch(() => undefined);
        }
        await dispatcher.destroy();
      }
      if (redirected) {
        route = await this.#authorizeRoute(input, signal);
      }
    }
  }

  async #sendStream<T>(
    input: ProviderHttpRequest,
    route: AuthorizedRoute,
    signal: AbortSignal,
    consumer: (response: ProviderHttpStreamResponse) => Promise<T>,
    requestBody?: ProviderHttpRequestBody,
    requestHeaders: Readonly<Record<string, string>> = {},
    authorization?: string,
    credentialHeaders: Readonly<Record<string, string>> = {},
    credentialQuery?: Readonly<Record<string, string>>,
  ): Promise<T> {
    const dispatcher = dispatcherFor(
      route.target,
      route.proxy,
      input.limits.connect_timeout_ms,
      this.#testObserver,
    );
    const dispatchedBody = requestBody === undefined || requestBody instanceof Uint8Array
      ? requestBody
      : Readable.from(requestBody, { highWaterMark: 0 });
    try {
      const headers = headersWithCredentials({
        ...input.headers,
        ...requestHeaders,
        ...credentialHeaders,
      }, authorization);
      const requestOptions = {
        ...(dispatchedBody === undefined ? {} : { body: dispatchedBody }),
        bodyTimeout: input.limits.idle_timeout_ms,
        dispatcher,
        headers,
        headersTimeout: input.limits.first_byte_timeout_ms,
        idempotent: false,
        maxRedirections: 0 as const,
        method: input.method,
        signal,
      };
      observeProviderHttpTransportRequest(this.#requestObserver, {
        idempotent: false,
        method: input.method,
      });
      const response = await this.#requestExecutor(
        `${route.target.origin}${providerRequestTarget(input, credentialQuery)}`,
        requestOptions,
      );
      if (response.statusCode >= 300 && response.statusCode < 400) {
        await consumeBounded(response.body, this.#maxResponseBodyBytes);
        throw new RedirectRejectedError();
      }
      return await consumer(Object.freeze({
        body: boundedResponseStream(
          response.body,
          this.#maxResponseBodyBytes,
          signal,
        ),
        headers: freezeResponseHeaders(response.headers),
        status: response.statusCode,
      }));
    } finally {
      if (dispatchedBody instanceof Readable && !dispatchedBody.destroyed) {
        dispatchedBody.destroy();
      }
      if (dispatchedBody instanceof Readable) {
        await finished(dispatchedBody).catch(() => undefined);
      }
      await dispatcher.destroy();
    }
  }

  async #authorizeRoute(
    input: ProviderHttpRequest,
    signal: AbortSignal,
  ): Promise<AuthorizedRoute> {
    const localTarget = authorizedLocalProviderOriginForRequest(input);
    if (localTarget !== undefined && signal.aborted) throw new RequestAbortedError();
    const configuredProxy = input.proxy;
    const target = localTarget ?? await withPhaseTimeout(
      phaseSignal => this.#endpointPolicy.authorize(input.origin, phaseSignal, configuredProxy === null ? "direct" : "via-proxy"),
      input.limits.connect_timeout_ms,
      signal,
    );
    const proxy = configuredProxy === null
      ? undefined
      : await withPhaseTimeout(
          phaseSignal => this.#endpointPolicy.authorizeProxy(configuredProxy.origin, phaseSignal),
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

export function snapshotProviderHttpRequest(input: ProviderHttpRequestInput): ProviderHttpRequest {
  let hasCanonicalTarget: boolean;
  try {
    hasCanonicalTarget = Object.prototype.hasOwnProperty.call(input, "target");
  } catch {
    throw configInvalid();
  }
  if (hasCanonicalTarget) {
    return snapshotCanonicalProviderHttpRequest(input);
  }
  try {
    if (Reflect.has(input, "target")) throw configInvalid();
  } catch {
    throw configInvalid();
  }
  return snapshotLegacyProviderHttpRequest(input as ProviderHttpRequest);
}

function snapshotLegacyProviderHttpRequest(
  input: ProviderHttpRequest,
): ProviderHttpRequest {
  if (
    input.method !== "DELETE" &&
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
  if (
    input.redirectPolicy !== undefined &&
    input.redirectPolicy !== "reject"
  ) {
    throw configInvalid();
  }
  const limits = {
    connect_timeout_ms: validDuration(input.limits.connect_timeout_ms),
    first_byte_timeout_ms: validDuration(input.limits.first_byte_timeout_ms),
    idle_timeout_ms: validDuration(input.limits.idle_timeout_ms),
    total_timeout_ms: validDuration(input.limits.total_timeout_ms),
  };
  if ([input.body, input.json, input.multipart].filter((value) => value !== undefined).length > 1) {
    throw configInvalid();
  }
  if (
    input.method === "DELETE" &&
    (input.body !== undefined || input.json !== undefined || input.multipart !== undefined)
  ) {
    throw configInvalid();
  }
  if (input.body !== undefined && !(input.body instanceof Uint8Array)) {
    throw configInvalid();
  }
  const json = input.json === undefined
    ? undefined
    : snapshotProviderJson(input.json);
  const multipart = input.multipart === undefined ? undefined : snapshotMultipart(input.multipart);
  const query = input.query === undefined ? undefined : snapshotProviderQuery(input.query);

  const headerEntries: Array<readonly [string, string]> = [];
  let headerBytes = 0;
  for (const [name, value] of Object.entries(input.headers)) {
    if (multipart !== undefined && name.toLowerCase() === "content-type") {
      throw configInvalid();
    }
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
  const textBodyLimit = input.body === undefined ? undefined : providerTextBodyLimit(input.body);
  if (textBodyLimit !== undefined && (input.method !== "POST" || input.operation !== "non-idempotent-submit" ||
      !matchesTextBodyTarget(input) ||
      !Object.entries(headers).some(([name, value]) => name.toLowerCase() === "content-type" && value === "application/json"))) {
    throw configInvalid();
  }
  if (input.body !== undefined && input.body.byteLength > (textBodyLimit ?? MAX_PROVIDER_REQUEST_BODY_BYTES)) {
    throw configInvalid();
  }

  const jsonSnapshot = json === undefined ? undefined : cloneStrictJsonRecord(json);
  const credential = snapshotCredential(
    input.credential,
    headers,
    jsonSnapshot,
    multipart,
    query,
  );
  if (credential?.placements.some(placement => placement.kind === "volcengine-v4-hmac-sha256")) {
    if (input.origin !== "https://ark.cn-beijing.volcengineapi.com" || input.path !== "/" || input.method !== "POST" || input.operation !== "read" || input.redirectPolicy !== "reject" || input.body !== undefined || multipart !== undefined || jsonSnapshot === undefined || Object.keys(jsonSnapshot).length !== 1 || (jsonSnapshot.Edition !== "personal" && jsonSnapshot.Edition !== "enterprise") || Object.keys(query ?? {}).length !== 2 || query?.Action !== "ListArkAgentPlanModel" || query.Version !== "2024-01-01" || Object.keys(headers).some(name => ["x-date", "x-content-sha256"].includes(name.toLowerCase()))) throw configInvalid();
  }
  if (credential?.placements.some(placement => placement.kind === "header-api-key" && placement.name === "x-api-key")) {
    if (input.origin !== "https://openspeech.bytedance.com" || input.path !== "/api/v3/plan/tts/unidirectional" || input.method !== "POST" || input.redirectPolicy !== "reject" || credential.purpose.kind !== "provider-http" || credential.purpose.provider_id !== "volcengine-agent-plan") throw configInvalid();
  }

  return Object.freeze({
    ...(credential === undefined ? {} : { credential }),
    ...(input.body === undefined ? {} : { body: input.body }),
    headers: Object.freeze(headers),
    ...(jsonSnapshot === undefined ? {} : { json: jsonSnapshot }),
    limits: Object.freeze(limits),
    method: input.method,
    ...(multipart === undefined ? {} : { multipart }),
    operation: input.operation,
    origin: input.origin,
    path: input.path,
    proxy: input.proxy,
    ...(query === undefined ? {} : { query }),
    ...(input.redirectPolicy === undefined
      ? {}
      : { redirectPolicy: input.redirectPolicy }),
  });
}

function snapshotCanonicalProviderHttpRequest(
  input: ProviderHttpRequestInput,
): ProviderHttpRequest {
  try {
    if (input === null || typeof input !== "object") throw configInvalid();
    const prototype = Object.getPrototypeOf(input);
    if (prototype !== Object.prototype && prototype !== null) throw configInvalid();
    if (
      Reflect.has(input, "origin") ||
      Reflect.has(input, "path") ||
      Reflect.has(input, "query")
    ) {
      throw configInvalid();
    }
    const descriptor = Object.getOwnPropertyDescriptor(input, "target");
    if (
      descriptor === undefined ||
      !("value" in descriptor) ||
      !descriptor.enumerable
    ) {
      throw configInvalid();
    }
    const callerTarget = snapshotComposedProviderRequestTarget(descriptor.value);
    if (callerTarget === undefined) throw configInvalid();
    let target: URL;
    try {
      target = composeProviderRequestTarget(
        callerTarget.origin,
        "",
        callerTarget.pathname,
      );
    } catch {
      throw configInvalid();
    }
    if (target.href !== callerTarget.href) throw configInvalid();
    const common = Object.create(null) as Record<string, unknown>;
    for (const key of Reflect.ownKeys(input)) {
      if (key === "target") continue;
      if (typeof key !== "string") throw configInvalid();
      const commonDescriptor = Object.getOwnPropertyDescriptor(input, key);
      if (
        commonDescriptor === undefined ||
        !("value" in commonDescriptor) ||
        !commonDescriptor.enumerable
      ) {
        throw configInvalid();
      }
      common[key] = commonDescriptor.value;
    }
    const request = snapshotProviderHttpRequest({
      ...common,
      origin: target.origin,
      path: target.pathname,
    } as ProviderHttpRequestInput);
    transferLocalProviderRequestAuthority(descriptor.value, request);
    return request;
  } catch {
    throw configInvalid();
  }
}

function snapshotProviderQuery(
  value: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  let entries: Array<readonly [string, unknown]>;
  try {
    entries = [...snapshotOwnDataEntries(value)];
  } catch {
    throw configInvalid();
  }
  if (entries.length > MAX_PROVIDER_QUERY_FIELDS) throw configInvalid();
  entries.sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  const query: Record<string, string> = {};
  for (const [name, entryValue] of entries) {
    if (
      !/^[A-Za-z][A-Za-z0-9._~-]*$/u.test(name) ||
      name.length > MAX_PROVIDER_QUERY_NAME_LENGTH ||
      typeof entryValue !== "string" ||
      entryValue.length > MAX_PROVIDER_QUERY_VALUE_LENGTH
    ) {
      throw configInvalid();
    }
    query[name] = entryValue;
  }
  const snapshot = Object.freeze(query);
  if (Buffer.byteLength(canonicalProviderQuery(snapshot)) > MAX_PROVIDER_QUERY_BYTES) {
    throw configInvalid();
  }
  return snapshot;
}

function providerRequestTarget(
  input: ProviderHttpRequest,
  query: Readonly<Record<string, string>> | undefined = input.query,
): string {
  if (query === undefined || Object.keys(query).length === 0) {
    return input.path;
  }
  return `${input.path}?${canonicalProviderQuery(query)}`;
}

function canonicalProviderQuery(
  query: Readonly<Record<string, string>>,
): string {
  return Object.entries(query).map(([name, value]) =>
    `${encodeQueryComponent(name)}=${encodeQueryComponent(value)}`
  ).join("&");
}

function encodeQueryComponent(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/gu, (character) =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function snapshotProviderJson(
  value: StrictJsonRecord,
): StrictJsonRecord {
  const parsed = strictJsonRecordSchema.safeParse(value);
  if (!parsed.success) throw configInvalid();
  return parsed.data;
}

function snapshotCredential(
  credential: ProviderHttpRequest["credential"],
  headers: Readonly<Record<string, string>>,
  json: Readonly<Record<string, unknown>> | undefined,
  multipart: ProviderHttpMultipart | undefined,
  query: Readonly<Record<string, string>> | undefined,
): ProviderHttpRequest["credential"] {
  if (credential === undefined) return undefined;
  if (!Array.isArray(credential.placements) || credential.placements.length === 0) {
    throw configInvalid();
  }
  const parsedReference = credentialRefSchema.safeParse(credential.credential_ref);
  const parsedPurpose = credentialPurposeSchema.safeParse(credential.purpose);
  if (!parsedReference.success || !parsedPurpose.success) throw configInvalid();
  let hasBearer = false;
  let hasKling = false;
  let hasVolcengine = false;
  let hasApiKey = false;
  let hasFixedApiKey = false;
  const placements = [];
  for (const placementValue of credential.placements) {
    const parsedPlacement = credentialPlacementSchema.safeParse(placementValue);
    if (!parsedPlacement.success) throw configInvalid();
    const placement = parsedPlacement.data;
    placements.push(placement);
    if (placement.kind === "bearer") {
      if (hasBearer) throw configInvalid();
      hasBearer = true;
      continue;
    }
    if (placement.kind === "kling-jwt-hs256") {
      if (hasKling) throw configInvalid();
      hasKling = true;
      continue;
    }
    if (placement.kind === "volcengine-v4-hmac-sha256") {
      if (hasVolcengine) throw configInvalid();
      hasVolcengine = true;
      continue;
    }
    if (placement.kind === "header-api-key") {
      if (
        hasFixedApiKey ||
        Object.keys(headers).some((name) => name.toLowerCase() === placement.name)
      ) {
        throw configInvalid();
      }
      hasFixedApiKey = true;
      continue;
    }
    if (placement.kind === "query-api-key") {
      if (
        hasFixedApiKey ||
        Object.keys(query ?? {}).some((name) => name.toLowerCase() === placement.name)
      ) {
        throw configInvalid();
      }
      hasFixedApiKey = true;
      continue;
    }
    if (
      placement.field !== "apiKey" ||
      hasApiKey ||
      (placement.kind === "json-string" && (json === undefined || json.apiKey !== undefined)) ||
      (placement.kind === "multipart-string" && (multipart === undefined || multipart.fields.apiKey !== undefined)) ||
      (placement.kind !== "json-string" && placement.kind !== "multipart-string")
    ) {
      throw configInvalid();
    }
    hasApiKey = true;
  }
  if (hasKling && credential.placements.length !== 1) throw configInvalid();
  if (hasVolcengine && (credential.placements.length !== 1 || parsedPurpose.data.kind !== "provider-model-catalog")) throw configInvalid();
  if (!hasVolcengine && parsedPurpose.data.kind !== "provider-http") throw configInvalid();
  if (hasFixedApiKey && credential.placements.length !== 1) throw configInvalid();
  if (
    parsedPurpose.data.authorization !==
      (hasVolcengine ? "volcengine-access-secret" : hasFixedApiKey ? "api-key" : "bearer")
  ) {
    throw configInvalid();
  }
  return Object.freeze({
    credential_ref: parsedReference.data,
    placements: Object.freeze(placements.map((placement) => Object.freeze({ ...placement }))),
    purpose: Object.freeze({ ...parsedPurpose.data }),
  });
}

function snapshotMultipart(input: ProviderHttpMultipart): ProviderHttpMultipart {
  const record = input as unknown;
  if (
    record === null ||
    typeof record !== "object" ||
    Array.isArray(record) ||
    Object.keys(record).length !== 2
  ) throw configInvalid();
  const candidate = record as Record<string, unknown>;
  const fieldsValue = candidate.fields;
  const fileValue = candidate.file;
  if (
    fieldsValue === null ||
    typeof fieldsValue !== "object" ||
    Array.isArray(fieldsValue) ||
    fileValue === null ||
    typeof fileValue !== "object" ||
    Array.isArray(fileValue)
  ) throw configInvalid();
  const file = fileValue as Record<string, unknown>;
  if (
    !(file.body instanceof Uint8Array) ||
    file.body.byteLength > MAX_PROVIDER_REQUEST_BODY_BYTES ||
    Object.keys(file).length !== 4 ||
    file.field !== "file" ||
    typeof file.filename !== "string" ||
    !/^[A-Za-z0-9._-]{1,128}$/u.test(file.filename) ||
    typeof file.content_type !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9.+-]{0,126}\/[A-Za-z0-9][A-Za-z0-9.+-]{0,126}$/u.test(file.content_type)
  ) throw configInvalid();
  const entries = Object.entries(fieldsValue);
  if (entries.length > 16) throw configInvalid();
  const fields: Record<string, string> = {};
  for (const [name, value] of entries) {
    if (
      !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/u.test(name) ||
      typeof value !== "string" ||
      value.length > 4_096 ||
      /[\r\n]/u.test(value) ||
      name === "apiKey"
    ) throw configInvalid();
    fields[name] = value;
  }
  return Object.freeze({
    fields: Object.freeze(fields),
    file: Object.freeze({
      body: file.body.slice(),
      content_type: file.content_type,
      field: file.field,
      filename: file.filename,
    }),
  });
}

function hasBearerPlacement(credential: ProviderHttpRequest["credential"]): boolean {
  return credential?.placements.some((placement) => placement.kind === "bearer") ?? false;
}

function hasKlingPlacement(credential: ProviderHttpRequest["credential"]): boolean {
  return credential?.placements.some((placement) => placement.kind === "kling-jwt-hs256") ?? false;
}

function hasQueryApiKeyPlacement(credential: ProviderHttpRequest["credential"]): boolean {
  return credential?.placements.some((placement) => placement.kind === "query-api-key") ?? false;
}

function cloneStrictJsonRecord(record: StrictJsonRecord): StrictJsonRecord {
  return Object.freeze(Object.fromEntries(
    Object.entries(record).map(([key, value]) => [key, cloneStrictJsonValue(value)]),
  )) as StrictJsonRecord;
}

function cloneStrictJsonValue(value: StrictJsonValue): StrictJsonValue {
  if (Array.isArray(value)) {
    return Object.freeze(value.map((item) => cloneStrictJsonValue(item)));
  }
  if (value !== null && typeof value === "object") {
    return Object.freeze(Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [key, cloneStrictJsonValue(nested)]),
    )) as StrictJsonValue;
  }
  return value;
}

function encodedRequestBody(
  input: ProviderHttpRequest,
  secret?: Uint8Array,
): PreparedProviderHttpRequestBody {
  if (input.multipart !== undefined) return encodedMultipartBody(input, secret);
  if (input.json === undefined) {
    return input.body === undefined ? {} : { body: input.body };
  }
  return encodedJsonBody(input, secret);
}

function encodedJsonBody(
  input: ProviderHttpRequest,
  secret?: Uint8Array,
): PreparedProviderHttpRequestBody {
  const hasJsonCredential = input.credential?.placements.some((placement) => placement.kind === "json-string") ?? false;
  const hasMultipartCredential = input.credential?.placements.some((placement) => placement.kind === "multipart-string") ?? false;
  if (hasMultipartCredential) throw configInvalid();
  if (input.json === undefined) {
    if (hasJsonCredential) throw configInvalid();
    return {};
  }
  const json = { ...input.json } as Record<string, unknown>;
  let credentialBearing = false;
  for (const placement of input.credential?.placements ?? []) {
    if (placement.kind === "json-string") {
      if (secret === undefined) throw configInvalid();
      json[placement.field] = new TextDecoder().decode(secret);
      credentialBearing = true;
    }
  }
  const encoded = new TextEncoder().encode(canonicalProviderJson(json));
  if (encoded.byteLength > MAX_PROVIDER_REQUEST_BODY_BYTES) {
    encoded.fill(0);
    throw configInvalid();
  }
  return {
    body: encoded,
    ...(credentialBearing ? { cleanup: () => { encoded.fill(0); } } : {}),
  };
}

function encodedMultipartBody(
  input: ProviderHttpRequest,
  secret?: Uint8Array,
): PreparedProviderHttpRequestBody {
  const multipart = input.multipart;
  if (multipart === undefined) throw configInvalid();
  const hasJsonCredential = input.credential?.placements.some((placement) => placement.kind === "json-string") ?? false;
  const hasMultipartCredential = input.credential?.placements.some((placement) => placement.kind === "multipart-string") ?? false;
  if (hasJsonCredential) throw configInvalid();
  const fields: Record<string, string> = { ...multipart.fields };
  let credentialBearing = false;
  if (hasMultipartCredential) {
    if (secret === undefined) throw configInvalid();
    const value = new TextDecoder().decode(secret);
    if (/\r|\n/u.test(value)) throw configInvalid();
    fields.apiKey = value;
    credentialBearing = true;
  }
  const boundary = PROVIDER_MULTIPART_BOUNDARY;
  const boundaryBytes = Buffer.from(boundary, "utf8");
  if (
    Object.values(fields).some((value) => value.includes(boundary)) ||
    Buffer.from(multipart.file.body).includes(boundaryBytes)
  ) throw configInvalid();
  const chunks: Uint8Array[] = [];
  const sensitiveChunks: Uint8Array[] = [];
  for (const [name, value] of Object.entries(fields).sort(([left], [right]) => left.localeCompare(right, "en"))) {
    const chunk = new TextEncoder().encode(
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="${name}"\r\n\r\n` +
      `${value}\r\n`,
    );
    chunks.push(chunk);
    if (name === "apiKey") sensitiveChunks.push(chunk);
  }
  chunks.push(new TextEncoder().encode(
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="${multipart.file.field}"; filename="${multipart.file.filename}"\r\n` +
    `Content-Type: ${multipart.file.content_type}\r\n\r\n`,
  ));
  chunks.push(multipart.file.body);
  chunks.push(new TextEncoder().encode(`\r\n--${boundary}--\r\n`));
  try {
    const bytes = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
    if (bytes > MAX_PROVIDER_REQUEST_BODY_BYTES) throw configInvalid();
    const body = new Uint8Array(bytes);
    let offset = 0;
    for (const chunk of chunks) {
      body.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return {
      body,
      ...(credentialBearing ? { cleanup: () => { body.fill(0); } } : {}),
      headers: Object.freeze({ "content-type": `multipart/form-data; boundary=${boundary}` }),
    };
  } finally {
    for (const chunk of sensitiveChunks) chunk.fill(0);
  }
}

function validDuration(value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw configInvalid();
  }
  return value;
}

interface ProviderCredentialInjection {
  readonly authorization?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly query?: Readonly<Record<string, string>>;
}

function credentialInjection(
  input: ProviderHttpRequest,
  secret: Uint8Array | undefined,
  body: ProviderHttpRequestBody | undefined,
  now: number,
): ProviderCredentialInjection {
  const credential = input.credential;
  if (credential === undefined) return {};
  if (secret === undefined) throw configInvalid();
  if (credential.placements.some(placement => placement.kind === "volcengine-v4-hmac-sha256")) {
    if (!(body instanceof Uint8Array)) throw configInvalid();
    try { return signVolcengineRequest(secret, { now, host: "ark.cn-beijing.volcengineapi.com", method: input.method, path: input.path, query: input.query ?? {}, body, region: "cn-beijing", service: "ark" }); } catch { throw configInvalid(); }
  }
  if (hasBearerPlacement(credential)) {
    return { authorization: bearerAuthorization(secret) };
  }
  const headerPlacement = credential.placements.find(
    (placement) => placement.kind === "header-api-key",
  );
  if (headerPlacement?.kind === "header-api-key") {
    const value = credentialText(secret);
    return { headers: Object.freeze({ [headerPlacement.name]: value }) };
  }
  const queryPlacement = credential.placements.find(
    (placement) => placement.kind === "query-api-key",
  );
  if (queryPlacement?.kind === "query-api-key") {
    const value = credentialText(secret);
    return {
      query: snapshotProviderQuery({
        ...(input.query ?? {}),
        [queryPlacement.name]: value,
      }),
    };
  }
  return {};
}

function credentialText(secret: Uint8Array): string {
  const value = new TextDecoder("utf-8", { fatal: true }).decode(secret);
  if (/\r|\n/u.test(value)) throw configInvalid();
  return value;
}

function bearerAuthorization(
  secret: Uint8Array,
): string {
  const authorization = `Bearer ${new TextDecoder().decode(secret)}`;
  if (/\r|\n/u.test(authorization)) throw configInvalid();
  return authorization;
}

function headersWithCredentials(
  headers: Readonly<Record<string, string>>,
  authorization: string | undefined,
): Readonly<Record<string, string>> {
  const result = authorization === undefined
    ? { ...headers }
    : { ...headers, authorization };
  for (const [name, value] of Object.entries(result)) {
    if (/\r|\n/u.test(name) || /\r|\n/u.test(value)) throw configInvalid();
  }
  if (headerByteLength(result) > MAX_PROVIDER_REQUEST_HEADER_BYTES) {
    throw configInvalid();
  }
  return result;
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
  maxBytes: number,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of body) {
    bytes += chunk.byteLength;
    if (bytes > maxBytes) {
      throw new ResponseLimitError();
    }
    chunks.push(chunk);
  }
  return new Uint8Array(Buffer.concat(chunks, bytes));
}

async function* boundedResponseStream(
  body: AsyncIterable<Uint8Array>,
  maxBytes: number,
  signal: AbortSignal,
): AsyncIterable<Uint8Array> {
  let bytes = 0;
  for await (const chunk of body) {
    if (signal.aborted) throw new RequestAbortedError();
    if (!(chunk instanceof Uint8Array)) throw new ResponseLimitError();
    bytes += chunk.byteLength;
    if (bytes > maxBytes) throw new ResponseLimitError();
    yield chunk;
  }
  if (signal.aborted) throw new RequestAbortedError();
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
  start: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<T> {
  const phase = new AbortController();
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
    const operation = start(AbortSignal.any([signal, phase.signal]));
    return await Promise.race([operation, timeout, aborted]);
  } finally {
    // Losing the timeout race must stop any pending DNS backoff, too.
    phase.abort();
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
  }
}

async function resolveCredentialLease(
  resolver: CredentialResolverPort,
  credential: NonNullable<ProviderHttpRequest["credential"]>,
  signal: AbortSignal,
) {
  if (signal.aborted) throw new RequestAbortedError();
  try {
    return await raceWithSignalAbort(
      resolver.resolve(
        credential.credential_ref,
        credential.purpose,
        signal,
      ),
      signal,
    );
  } catch (error) {
    if (
      error instanceof ProviderOperationError ||
      error instanceof RequestAbortedError
    ) {
      throw error;
    }
    throw operationError("CONFIG_INVALID", "configure", false, "provider_credential_unavailable");
  }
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
  if (value instanceof KlingCredentialError) return configInvalid();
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
  if (undiciErrorCode(value) === "UND_ERR_REQ_CONTENT_LENGTH_MISMATCH") {
    return configInvalid();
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

export function configInvalid(): ProviderOperationError {
  return operationError("CONFIG_INVALID", "configure", false);
}

function cancelled(): ProviderOperationError {
  return operationError("CANCELLED", "cancel", false);
}

export function timeout(): ProviderOperationError {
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
  detail = "Provider operation failed",
): ProviderOperationError {
  return new ProviderOperationError(createProviderFailure({
    adapter: { id: "provider-core", version: "1.0.0" },
    code,
    correlation_id: "correlation_00000000000000000000000000",
    detail,
    phase,
    provider_id: "provider-core",
    retryable,
  }));
}

class ConnectPhaseTimeoutError extends Error {}
class RequestAbortedError extends Error {}
class RedirectRejectedError extends Error {}
class ResponseLimitError extends Error {}
