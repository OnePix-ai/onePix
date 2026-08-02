export function isAuthorizedProviderRedirect(
  location: string | undefined,
  configuredOrigin: string,
  path: string,
): boolean {
  if (location === undefined) return false;
  try {
    const next = new URL(location, `${configuredOrigin}${path}`);
    const expected = new URL(path, configuredOrigin);
    return (
      next.origin === configuredOrigin &&
      next.pathname === expected.pathname &&
      next.search === expected.search &&
      next.hash === ""
    );
  } catch {
    return false;
  }
}
