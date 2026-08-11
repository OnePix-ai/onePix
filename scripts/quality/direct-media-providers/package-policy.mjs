import { assertNoProviderTestMaterial } from "../../verify-package.runtime.mjs";
import { assertNoWorkflowProviderSourceMaterial } from "../workflow-providers/package-policy.mjs";
import { assertNoDirectMediaProvidersPackageMaterial } from "./package-material.mjs";

export function assertNoDirectMediaProvidersSourceMaterial(path, bytes) {
  const normalizedPath = String(path).replaceAll("\\", "/").replace(/^\/+/, "");
  assertNoWorkflowProviderSourceMaterial(normalizedPath, bytes);
  assertNoDirectMediaProvidersPackageMaterial(normalizedPath, bytes);
}

export function assertNoDirectMediaProvidersProductionMaterial(path, bytes) {
  const normalizedPath = String(path).replaceAll("\\", "/").replace(/^\/+/, "");
  assertNoDirectMediaProvidersSourceMaterial(normalizedPath, bytes);
  assertNoProviderTestMaterial(normalizedPath, bytes);
}
