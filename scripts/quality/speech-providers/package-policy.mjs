import { assertNoDirectMediaProvidersProductionMaterial, assertNoDirectMediaProvidersSourceMaterial } from "../direct-media-providers/package-policy.mjs";
import { assertNoSpeechProvidersPackageMaterial } from "./package-material.mjs";

export function assertNoSpeechProvidersSourceMaterial(path, bytes) {
  const normalizedPath = String(path).replaceAll("\\", "/").replace(/^\/+/, "");
  assertNoDirectMediaProvidersSourceMaterial(normalizedPath, bytes);
  assertNoSpeechProvidersPackageMaterial(normalizedPath, bytes);
}

export function assertNoSpeechProvidersProductionMaterial(path, bytes) {
  const normalizedPath = String(path).replaceAll("\\", "/").replace(/^\/+/, "");
  assertNoDirectMediaProvidersProductionMaterial(normalizedPath, bytes);
  assertNoSpeechProvidersPackageMaterial(normalizedPath, bytes);
}
