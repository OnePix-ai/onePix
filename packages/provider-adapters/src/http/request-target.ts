import { providerBasePathSchema } from "@onepix/model-ports";

const composedProviderTargets = new WeakMap<URL, string>();
const urlHrefGetter = Object.getOwnPropertyDescriptor(URL.prototype, "href")?.get;

function isExactProviderOrigin(value: string): boolean {
  const loopback = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/u.exec(value);
  if (loopback !== null) {
    const port = Number(loopback[1]);
    return Number.isSafeInteger(port) && port <= 65_535;
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" &&
      parsed.username === "" &&
      parsed.password === "" &&
      !parsed.hostname.includes("*") &&
      parsed.pathname === "/" &&
      parsed.search === "" &&
      parsed.hash === "" &&
      parsed.origin === value;
  } catch {
    return false;
  }
}

function isCanonicalOperationPath(value: string): boolean {
  if (value === "/") return true;
  if (
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("//") ||
    value.endsWith("/") ||
    /[%\\?#\p{White_Space}\p{Cc}\p{Cf}]/u.test(value) ||
    !/^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]+$/u.test(value)
  ) {
    return false;
  }
  return !value.split("/").some((segment) => segment === "." || segment === "..");
}

/**
 * Composes one provider target from independently validated, route-free
 * profile configuration and a binding-owned operation path.
 */
export function composeProviderRequestTarget(
  origin: string,
  basePathValue: string,
  operationPath: string,
): URL {
  if (!isExactProviderOrigin(origin) || !isCanonicalOperationPath(operationPath)) {
    throw new TypeError("Provider request target is invalid");
  }
  const basePath = providerBasePathSchema.safeParse(basePathValue);
  if (!basePath.success) throw new TypeError("Provider request target is invalid");
  const pathname = operationPath === "/"
    ? basePath.data || "/"
    : `${basePath.data}${operationPath}`;
  const target = new URL(pathname, origin);
  if (
    target.origin !== origin ||
    target.pathname !== pathname ||
    target.search !== "" ||
    target.hash !== "" ||
    target.username !== "" ||
    target.password !== "" ||
    target.href !== `${origin}${pathname}`
  ) {
    throw new TypeError("Provider request target is invalid");
  }
  composedProviderTargets.set(target, target.href);
  return target;
}

/**
 * Composes a provider route whose final resource identifier and optional
 * action are runtime values. Both are closed path atoms; callers cannot pass
 * slashes, percent-encoding, query data, fragments, or arbitrary route text.
 */
export function composeProviderResourceActionTarget(
  origin: string,
  basePathValue: string,
  collectionPath: string,
  resourceId: string,
  action?: string,
): URL {
  if (
    !isExactProviderOrigin(origin) ||
    !isCanonicalOperationPath(collectionPath) ||
    !isCanonicalPathAtom(resourceId) ||
    (action !== undefined && !isCanonicalPathAtom(action))
  ) {
    throw new TypeError("Provider request target is invalid");
  }
  const basePath = providerBasePathSchema.safeParse(basePathValue);
  if (!basePath.success) throw new TypeError("Provider request target is invalid");
  const pathname = `${basePath.data}${collectionPath}/${resourceId}${
    action === undefined ? "" : `:${action}`
  }`;
  const href = `${origin}${pathname}`;
  const target = new URL(pathname, origin);
  if (
    target.origin !== origin ||
    target.pathname !== pathname ||
    target.search !== "" ||
    target.hash !== "" ||
    target.username !== "" ||
    target.password !== "" ||
    target.href !== href
  ) {
    throw new TypeError("Provider request target is invalid");
  }
  composedProviderTargets.set(target, href);
  return target;
}

export function snapshotComposedProviderRequestTarget(
  value: unknown,
): URL | undefined {
  if (!(value instanceof URL) || urlHrefGetter === undefined) return undefined;
  const originalHref = composedProviderTargets.get(value);
  if (originalHref === undefined) return undefined;
  try {
    if (urlHrefGetter.call(value) !== originalHref) return undefined;
    return new URL(originalHref);
  } catch {
    return undefined;
  }
}

function isCanonicalPathAtom(value: string): boolean {
  return value.length >= 1 &&
    value.length <= 256 &&
    /^[A-Za-z0-9._~-]+$/u.test(value) &&
    value !== "." &&
    value !== "..";
}
