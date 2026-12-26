import { isIP } from "node:net";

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

type EndpointRole = "target" | "proxy";
type EndpointIssue = `provider_${EndpointRole}_${"invalid" | "dns_rejected"}`;
const DNS_RECHECK_DELAYS_MS = [250, 750] as const;
const TRANSIENT_LOOKUP_ERRORS = new Set(["EAI_AGAIN", "ETIMEOUT", "ETIMEDOUT", "ESERVFAIL"]);

export class ProviderEndpointPolicy {
  readonly #lookup: ProviderLookup;
  readonly #testGrant: TestOnlyProviderHttpGrant | undefined;

  constructor(options: ProviderEndpointPolicyOptions) {
    this.#lookup = options.lookup;
    this.#testGrant = options.testOnlyHttpGrant;
  }

  authorize(
    origin: string,
    signal: AbortSignal,
    route: "direct" | "via-proxy" = "direct",
  ): Promise<AuthorizedOrigin> {
    return this.#authorize(origin, signal, "target", route === "via-proxy");
  }

  authorizeProxy(origin: string, signal: AbortSignal): Promise<AuthorizedOrigin> {
    return this.#authorize(origin, signal, "proxy");
  }

  async #authorize(
    origin: string,
    signal: AbortSignal,
    role: EndpointRole,
    viaProxy = false,
  ): Promise<AuthorizedOrigin> {
    throwIfCancelled(signal);
    if (role === "proxy" && !safeProviderProxySchema.safeParse({ origin }).success) {
      throw configInvalid("provider_proxy_invalid");
    }
    const url = parseExactOrigin(origin, role);
    const testAuthorized =
      role === "target" &&
      isAuthenticTestOnlyProviderHttpGrant(this.#testGrant, url.origin);
    if (role === "target" && !testAuthorized && url.protocol !== "https:") {
      throw configInvalid("provider_target_invalid");
    }

    const hostname = unbracket(url.hostname);
    const loopbackHost = testAuthorized
      ? "127.0.0.1"
      : role === "proxy"
        ? loopbackProxyHost(url.hostname)
        : undefined;

    // A proxy can resolve the target separately. Recheck only its local preflight,
    // never the proxy itself, a literal address, or a dispatched request.
    const recheck = viaProxy && !testAuthorized && isIP(hostname) === 0 &&
      hostname !== "localhost" && !hostname.endsWith(".localhost");
    for (let attempt = 0; ; attempt++) {
      const wait = recheck ? DNS_RECHECK_DELAYS_MS[attempt] : undefined;
      let answers: readonly ProviderLookupAddress[];
      try {
        answers = await this.#lookup(hostname, { all: true });
      } catch (error) {
        throwIfCancelled(signal);
        if (!(error instanceof Error) || !("code" in error) ||
            typeof error.code !== "string" || !TRANSIENT_LOOKUP_ERRORS.has(error.code)) {
          throw networkUnavailable();
        }
        answers = [];
      }
      throwIfCancelled(signal);
      if (Array.isArray(answers) && answers.length === 0) {
        if (wait === undefined) throw networkUnavailable();
      } else {
        const addresses = validateAnswers(url, answers, loopbackHost, role, recheck);
        if (addresses !== undefined) {
          return Object.freeze({ addresses: Object.freeze(addresses), origin: url.origin });
        }
      }
      if (wait === undefined) throw configInvalid(`provider_${role}_dns_rejected`);
      await waitForRecheck(wait, signal);
      throwIfCancelled(signal);
    }
  }
}

function waitForRecheck(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(finish, ms);
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
    if (signal.aborted) finish();
    else signal.addEventListener("abort", finish, { once: true });
  });
}

function parseExactOrigin(origin: string, role: EndpointRole): URL {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw configInvalid(`provider_${role}_invalid`);
  }
  if (
    url.port === "0" || url.hostname.endsWith(".") ||
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw configInvalid(`provider_${role}_invalid`);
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
  role: EndpointRole,
  canRecheck: boolean,
): ProviderLookupAddress[] | undefined {
  const issue = `provider_${role}_dns_rejected` as const;
  if (!Array.isArray(answers) || answers.length === 0 || answers.length > 16) {
    throw configInvalid(issue);
  }

  const snapshot = Array.from(answers, (answer) => {
    if (!answer || typeof answer !== "object") throw configInvalid(issue);
    const address = answer.address;
    const family = answer.family;
    if (
      typeof address !== "string" ||
      (family !== 4 && family !== 6) ||
      isIP(address) !== family || address.includes("%")
    ) {
      throw configInvalid(issue);
    }
    return Object.freeze({ address, family });
  });

  if (loopbackHost !== undefined) {
    const allowed = loopbackHost === "localhost"
      ? ["127.0.0.1", "::1"]
      : [unbracket(loopbackHost)];
    if (snapshot.some(({ address }) => !allowed.includes(address))) {
      throw configInvalid(issue);
    }
    return snapshot;
  }

  const classification = classifyDownloadTarget(
    `${url.origin}/`,
    snapshot.map(({ address }) => address),
  );
  if (!classification.allowed) {
    // Discard the entire mixed result. Never filter out private answers or
    // combine records from different lookups to obtain an authorized route.
    if (canRecheck && classification.reason === "address" &&
        snapshot.some(({ address }) => classifyDownloadTarget(`${url.origin}/`, [address]).allowed)) {
      return undefined;
    }
    throw configInvalid(issue);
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

function configInvalid(issue: EndpointIssue): ProviderOperationError {
  return operationError("CONFIG_INVALID", "configure", false, issue);
}

function networkUnavailable(): ProviderOperationError {
  return operationError("NETWORK_UNAVAILABLE", "connect", true);
}

function operationError(
  code: "CANCELLED" | "CONFIG_INVALID" | "NETWORK_UNAVAILABLE",
  phase: "cancel" | "configure" | "connect",
  retryable: boolean,
  detail: EndpointIssue | "Provider operation failed" = "Provider operation failed",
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
