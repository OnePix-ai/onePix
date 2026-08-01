import { assertNoProviderTestMaterial } from "../verify-package.runtime.mjs";
import { assertNoM5BWorkflowPackageMaterial } from "./package-material.mjs";

const PYTHON_SOURCE = /\.(?:py|pyc|pyd|pyo|pyw)$/iu;
const PYTHON_INVOCATION = /\b(?:pythonw?(?:\d+(?:\.\d+)*)?|py\.exe)\b/iu;

export function assertNoM5BSourceMaterial(path, bytes) {
  const normalizedPath = String(path).replaceAll("\\", "/").replace(/^\/+/, "");
  const source = Buffer.from(bytes).toString("utf8");
  if (PYTHON_SOURCE.test(normalizedPath) || PYTHON_INVOCATION.test(source)) {
    throw new Error(`${normalizedPath}: forbidden Python production material`);
  }
  assertNoM5BWorkflowPackageMaterial(normalizedPath, bytes);
}

export function assertNoM5BProductionMaterial(path, bytes) {
  const normalizedPath = String(path).replaceAll("\\", "/").replace(/^\/+/, "");
  assertNoM5BSourceMaterial(normalizedPath, bytes);
  assertNoProviderTestMaterial(normalizedPath, bytes);
}
