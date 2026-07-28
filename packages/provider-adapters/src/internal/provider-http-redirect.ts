export function isAuthorizedProviderRedirect(
  location: string | undefined,
  configuredOrigin: string,
  path: string,
): boolean {
  if (location === undefined) return false;
  try {
    const next = new URL(location, `${configuredOrigin}${path}`);
    return (
      next.origin === configuredOrigin &&
      next.pathname === path &&
      next.search === "" &&
      next.hash === ""
    );
  } catch {
    return false;
  }
}
