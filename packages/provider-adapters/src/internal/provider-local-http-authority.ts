import type { AuthorizedOrigin, ProviderHttpRequest } from "../http/contracts.js";
import { composeProviderRequestTarget } from "../http/request-target.js";

interface LocalTargetAuthority {
  readonly credential: LocalProviderCredentialAuthority;
  readonly href: string;
  readonly method: ProviderHttpRequest["method"];
  readonly operation: ProviderHttpRequest["operation"];
  readonly origin: string;
}

export type LocalProviderCredentialAuthority =
  | Readonly<{ kind: "none" }>
  | Readonly<{
      credential_ref: string;
      kind: "bearer";
      profile_id: string;
      provider_id: string;
    }>;

const localProviderTargets = new WeakMap<URL, LocalTargetAuthority>();
const localProviderRequests = new WeakMap<object, LocalTargetAuthority>();
const urlHrefGetter = Object.getOwnPropertyDescriptor(URL.prototype, "href")?.get;

export function composeLocalProviderRequestTarget(
  origin: string,
  basePath: string,
  operationPath: string,
  method: ProviderHttpRequest["method"],
  operation: ProviderHttpRequest["operation"],
  credential: LocalProviderCredentialAuthority,
): URL {
  if (!isExactLoopbackOrigin(origin)) {
    throw new TypeError("Local provider request target is invalid");
  }
  const target = composeProviderRequestTarget(origin, basePath, operationPath);
  const authority = Object.freeze({
    credential: Object.freeze({ ...credential }),
    href: target.href,
    method,
    operation,
    origin,
  });
  localProviderTargets.set(target, authority);
  return target;
}

export function transferLocalProviderRequestAuthority(
  callerTarget: unknown,
  request: ProviderHttpRequest,
): void {
  if (!(callerTarget instanceof URL) || urlHrefGetter === undefined) return;
  const authority = localProviderTargets.get(callerTarget);
  if (authority === undefined) return;
  try {
    if (
      urlHrefGetter.call(callerTarget) !== authority.href ||
      request.origin !== authority.origin ||
      `${request.origin}${request.path}` !== authority.href ||
      request.method !== authority.method ||
      request.operation !== authority.operation ||
      !credentialMatches(authority.credential, request.credential) ||
      request.proxy !== null ||
      request.query !== undefined ||
      request.redirectPolicy !== "reject"
    ) {
      return;
    }
    localProviderRequests.set(request, authority);
  } catch {
    return;
  }
}

export function authorizedLocalProviderOriginForRequest(
  request: ProviderHttpRequest,
): AuthorizedOrigin | undefined {
  const authority = localProviderRequests.get(request);
  if (
    authority === undefined ||
    request.origin !== authority.origin ||
    `${request.origin}${request.path}` !== authority.href ||
    request.method !== authority.method ||
    request.operation !== authority.operation ||
    !credentialMatches(authority.credential, request.credential) ||
    request.proxy !== null ||
    request.query !== undefined ||
    request.redirectPolicy !== "reject" ||
    !isExactLoopbackOrigin(request.origin)
  ) {
    return undefined;
  }
  return Object.freeze({
    addresses: Object.freeze([
      Object.freeze({ address: "127.0.0.1", family: 4 as const }),
    ]),
    origin: authority.origin,
  });
}

function credentialMatches(
  expected: LocalProviderCredentialAuthority,
  credential: ProviderHttpRequest["credential"],
): boolean {
  if (expected.kind === "none") return credential === undefined;
  return credential !== undefined &&
    credential.credential_ref === expected.credential_ref &&
    credential.placements.length === 1 &&
    credential.placements[0]?.kind === "bearer" &&
    credential.purpose.authorization === "bearer" &&
    credential.purpose.kind === "provider-http" &&
    credential.purpose.profile_id === expected.profile_id &&
    credential.purpose.provider_id === expected.provider_id;
}

function isExactLoopbackOrigin(value: string): boolean {
  const match = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/u.exec(value);
  if (match === null) return false;
  const port = Number(match[1]);
  return Number.isSafeInteger(port) && port <= 65_535;
}
