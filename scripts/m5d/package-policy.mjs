import { assertNoM5CProductionMaterial, assertNoM5CSourceMaterial } from "../m5c/package-policy.mjs";
import { assertNoM5DPackageMaterial } from "./package-material.mjs";

export function assertNoM5DSourceMaterial(path, bytes) {
  const normalizedPath = String(path).replaceAll("\\", "/").replace(/^\/+/, "");
  assertNoM5CSourceMaterial(normalizedPath, bytes);
  assertNoM5DPackageMaterial(normalizedPath, bytes);
}

export function assertNoM5DProductionMaterial(path, bytes) {
  const normalizedPath = String(path).replaceAll("\\", "/").replace(/^\/+/, "");
  assertNoM5CProductionMaterial(normalizedPath, bytes);
  assertNoM5DPackageMaterial(normalizedPath, bytes);
}
