const testOnlyProviderHttpGrantBrand = Symbol("testOnlyProviderHttpGrant");

export interface TestOnlyProviderHttpGrant {
  readonly [testOnlyProviderHttpGrantBrand]: true;
  readonly origin: string;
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
  const grant = Object.freeze({
    [testOnlyProviderHttpGrantBrand]: true as const,
    origin: url.origin,
  });
  authenticTestGrants.add(grant);
  return grant;
}

export function isAuthenticTestOnlyProviderHttpGrant(
  grant: TestOnlyProviderHttpGrant | undefined,
  origin: string,
): boolean {
  return (
    grant !== undefined &&
    authenticTestGrants.has(grant) &&
    grant.origin === origin
  );
}
