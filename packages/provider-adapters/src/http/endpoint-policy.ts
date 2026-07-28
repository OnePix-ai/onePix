import { ProviderOperationError } from "@onepix/model-ports";
import { classifyDownloadTarget } from "@onepix/resources";

import { createProviderFailure } from "../core/failure.js";
import type { AuthorizedOrigin } from "./contracts.js";

export interface ProviderLookupAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

export type ProviderLookup = (
  hostname: string,
  options: { readonly all: true },
) => Promise<readonly ProviderLookupAddress[]>;

export interface TestOnlyProviderHttpGrant {
  readonly origin: string;
}

export interface ProviderEndpointPolicyOptions {
  readonly lookup: ProviderLookup;
  readonly testOnlyHttpGrant?: TestOnlyProviderHttpGrant;
}

const authenticTestGrants = new WeakSet<object>();

export function createTestOnlyProviderHttpGrant(
  origin: string,
): TestOnlyProviderHttpGrant {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw new TypeError("Test provider origin is invalid");
  }
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    url.port === "" ||
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== "" ||
    origin !== url.origin
  ) {
    throw new TypeError("Test provider origin is invalid");
  }
  const grant = Object.freeze({ origin: url.origin });
  authenticTestGrants.add(grant);
  return grant;
}

export class ProviderEndpointPolicy {
  readonly #lookup: ProviderLookup;
  readonly #testGrant: TestOnlyProviderHttpGrant | undefined;

  constructor(options: ProviderEndpointPolicyOptions) {
    this.#lookup = options.lookup;
    this.#testGrant = options.testOnlyHttpGrant;
  }

  authorize(origin: string, signal: AbortSignal): Promise<AuthorizedOrigin> {
    return this.#authorize(origin, signal, true);
  }

  authorizeProxy(origin: string, signal: AbortSignal): Promise<AuthorizedOrigin> {
    return this.#authorize(origin, signal, false);
  }

  async #authorize(
    origin: string,
    signal: AbortSignal,
    allowTestGrant: boolean,
  ): Promise<AuthorizedOrigin> {
    throwIfCancelled(signal);
    const url = parseExactOrigin(origin);
    const testAuthorized =
      allowTestGrant &&
      this.#testGrant !== undefined &&
      authenticTestGrants.has(this.#testGrant) &&
      this.#testGrant.origin === url.origin;

    if (!testAuthorized && url.protocol !== "https:") {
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

    const addresses = validateAnswers(url, answers, testAuthorized);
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

function validateAnswers(
  url: URL,
  answers: readonly ProviderLookupAddress[],
  testAuthorized: boolean,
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

  if (testAuthorized) {
    if (
      snapshot.some((answer) =>
        answer.address !== "127.0.0.1" || answer.family !== 4
      )
    ) {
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
    detail: "Provider operation failed",
    phase,
    provider_id: "provider-core",
    retryable,
  }));
}
