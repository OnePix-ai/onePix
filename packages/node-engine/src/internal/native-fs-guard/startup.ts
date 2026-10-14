import { basename, isAbsolute, join, normalize } from "node:path";

import { createOnePixUserDataLayoutFromRoot, onePixPathFlavorForPlatform } from "../shared/onepix-user-data-layout.js";

import type { NativeFsGuardRuntimeTarget } from "./manifest.js";

export function deriveProjectLeaseRoot(onePixRoot: string): string {
  if (
    typeof onePixRoot !== "string" ||
    !isAbsolute(onePixRoot) ||
    onePixRoot.includes("\u0000")
  ) {
    throw unavailable();
  }
  const normalizedRoot = normalize(onePixRoot);
  if (normalizedRoot !== onePixRoot || basename(normalizedRoot) !== ".onepix") {
    throw unavailable();
  }
  return createOnePixUserDataLayoutFromRoot(normalizedRoot, onePixPathFlavorForPlatform(process.platform)).projectLeasesRoot;
}

export function resolveNativeFsGuardResourcesRoot(
  appRoot: string,
  isPackaged: boolean,
  packagedResourcesRoot: string,
  target: NativeFsGuardRuntimeTarget,
): string {
  if (
    typeof appRoot !== "string" ||
    !isAbsolute(appRoot) ||
    normalize(appRoot) !== appRoot ||
    appRoot.includes("\u0000") ||
    typeof isPackaged !== "boolean" ||
    ![
      "darwin-x64",
      "darwin-arm64",
      "win32-x64",
      "linux-x64",
    ].includes(target)
  ) {
    throw unavailable();
  }
  if (!isPackaged) {
    return normalize(join(
      appRoot,
      "..",
      "..",
      ".cache",
      "native-fs-guard",
      target,
    ));
  }
  if (
    typeof packagedResourcesRoot !== "string" ||
    !isAbsolute(packagedResourcesRoot) ||
    normalize(packagedResourcesRoot) !== packagedResourcesRoot ||
    packagedResourcesRoot.includes("\u0000")
  ) {
    throw unavailable();
  }
  return packagedResourcesRoot;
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
