import { isAbsolute, join, normalize } from "node:path";

import type { NativeFsGuardRuntimeTarget } from "./manifest.js";

export function deriveProjectLeaseRoot(userDataRoot: string): string {
  if (
    typeof userDataRoot !== "string" ||
    !isAbsolute(userDataRoot) ||
    userDataRoot.includes("\u0000")
  ) {
    throw unavailable();
  }
  return join(normalize(userDataRoot), "onepix", "project-leases");
}

export function nativeFsGuardTarget(
  platform: NodeJS.Platform,
  architecture: string,
): NativeFsGuardRuntimeTarget {
  const target = `${platform}-${architecture}`;
  if (
    target === "darwin-x64" ||
    target === "darwin-arm64" ||
    target === "win32-x64" ||
    target === "linux-x64"
  ) {
    return target;
  }
  throw unavailable();
}

function unavailable(): Error {
  return new Error("Native filesystem guard unavailable");
}
