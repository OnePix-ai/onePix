import { assertNoProviderTestMaterial } from "../verify-package.runtime.mjs";
import { assertNoM5BSourceMaterial } from "../m5b/package-policy.mjs";
import { assertNoM5CPackageMaterial } from "./package-material.mjs";

export function assertNoM5CSourceMaterial(path, bytes) {
  const normalizedPath = String(path).replaceAll("\\", "/").replace(/^\/+/, "");
  assertNoM5BSourceMaterial(normalizedPath, bytes);
  assertNoM5CPackageMaterial(normalizedPath, bytes);
}

export function assertNoM5CProductionMaterial(path, bytes) {
  const normalizedPath = String(path).replaceAll("\\", "/").replace(/^\/+/, "");
  assertNoM5CSourceMaterial(normalizedPath, bytes);
  assertNoProviderTestMaterial(normalizedPath, bytes);
}
