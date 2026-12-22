import {
  ProviderOperationError,
  safeProviderProxySchema,
} from "@onepix/model-ports";
import { classifyDownloadTarget } from "@onepix/resources";

import { createProviderFailure } from "../core/failure.js";
import {
  isAuthenticTestOnlyProviderHttpGrant,
  type TestOnlyProviderHttpGrant,
} from "../internal/test-only-provider-http-grant.js";
import type { AuthorizedOrigin } from "./contracts.js";

export type {
  TestOnlyProviderHttpGrant,
} from "../internal/test-only-provider-http-grant.js";

export interface ProviderLookupAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

export type ProviderLookup = (
  hostname: string,
  options: { readonly all: true },
) => Promise<readonly ProviderLookupAddress[]>;

export interface ProviderEndpointPolicyOptions {
  readonly lookup: ProviderLookup;
  readonly testOnlyHttpGrant?: TestOnlyProviderHttpGrant;
}

export class ProviderEndpointPolicy {
  readonly #lookup: ProviderLookup;
  readonly #testGrant: TestOnlyProviderHttpGrant | undefined;

  constructor(options: ProviderEndpointPolicyOptions) {
    this.#lookup = options.lookup;
    this.#testGrant = options.testOnlyHttpGrant;
  }

  authorize(origin: string, signal: AbortSignal): Promise<AuthorizedOrigin> {
    return this.#authorize(origin, signal, "target");
  }

  authorizeProxy(origin: string, signal: AbortSignal): Promise<AuthorizedOrigin> {
    return this.#authorize(origin, signal, "proxy");
  }

  async #authorize(
    origin: string,
    signal: AbortSignal,
    role: "target" | "proxy",
  ): Promise<AuthorizedOrigin> {
    throwIfCancelled(signal);
    if (role === "proxy" && !safeProviderProxySchema.safeParse({ origin }).success) {
      throw configInvalid();
    }
    const url = parseExactOrigin(origin);
    const testAuthorized =
      role === "target" &&
      isAuthenticTestOnlyProviderHttpGrant(this.#testGrant, url.origin);

    if (role === "target" && !testAuthorized && url.protocol !== "https:") {
      throw configInvalid();
    }

    let answers: readonly ProviderLookupAddress[];
    try {
      answers = await this.#lookup(unbracket(url.hostname), { all: true });
    } catch {
      throwIfCancelled(signal);
      throw networkUnavailable();
    }
    throwIfCancelled(signal);

    // No DNS records is a connection failure. Still reject malformed and non-public answers.
    if (Array.isArray(answers) && answers.length === 0) throw networkUnavailable();
    const loopbackHost = testAuthorized
      ? "127.0.0.1"
      : role === "proxy"
        ? loopbackProxyHost(url.hostname)
        : undefined;
    const addresses = validateAnswers(url, answers, loopbackHost);
    return Object.freeze({
      addresses: Object.freeze(addresses),
      origin: url.origin,
    });
  }
}

function parseExactOrigin(origin: string): URL {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw configInvalid();
  }
  if (
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw configInvalid();
  }
  return url;
}

type LoopbackHost = "localhost" | "127.0.0.1" | "[::1]";

function loopbackProxyHost(hostname: string): LoopbackHost | undefined {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]"
    ? hostname
    : undefined;
}

function validateAnswers(
  url: URL,
  answers: readonly ProviderLookupAddress[],
  loopbackHost: LoopbackHost | undefined,
): ProviderLookupAddress[] {
  if (!Array.isArray(answers) || answers.length === 0 || answers.length > 16) {
    throw configInvalid();
  }

  const snapshot = answers.map((answer) => {
    const address = answer.address;
    const family = answer.family;
    if (
      typeof address !== "string" ||
      (family !== 4 && family !== 6) ||
      address.includes(":") !== (family === 6)
    ) {
      throw configInvalid();
    }
    return Object.freeze({ address, family });
  });

  if (loopbackHost !== undefined) {
    const allowed = loopbackHost === "localhost"
      ? ["127.0.0.1", "::1"]
      : [unbracket(loopbackHost)];
    if (snapshot.some(({ address }) => !allowed.includes(address))) {
      throw configInvalid();
    }
    return snapshot;
  }

  const classification = classifyDownloadTarget(
    `${url.origin}/`,
    snapshot.map(({ address }) => address),
  );
  if (!classification.allowed) {
    throw configInvalid();
  }
  return snapshot;
}

function unbracket(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : hostname;
}

function throwIfCancelled(signal: AbortSignal): void {
  if (signal.aborted) {
    throw operationError("CANCELLED", "cancel", false);
  }
}

function configInvalid(): ProviderOperationError {
  return operationError("CONFIG_INVALID", "configure", false);
}

function networkUnavailable(): ProviderOperationError {
  return operationError("NETWORK_UNAVAILABLE", "connect", true);
}

function operationError(
  code: "CANCELLED" | "CONFIG_INVALID" | "NETWORK_UNAVAILABLE",
  phase: "cancel" | "configure" | "connect",
  retryable: boolean,
): ProviderOperationError {
  return new ProviderOperationError(createProviderFailure({
    adapter: { id: "provider-core", version: "1.0.0" },
    code,
    correlation_id: "correlation_00000000000000000000000000",
    detail: code === "CONFIG_INVALID" ? "provider_endpoint_rejected" : "Provider operation failed",
    phase,
    provider_id: "provider-core",
    retryable,
  }));
}
