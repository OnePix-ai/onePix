import { assertNoProviderTestMaterial } from "../../verify-package.runtime.mjs";
import { assertNoWorkflowProviderPackageMaterial } from "./package-material.mjs";

const PYTHON_SOURCE = /\.(?:py|pyc|pyd|pyo|pyw)$/iu;
const PYTHON_INVOCATION = /\b(?:pythonw?(?:\d+(?:\.\d+)*)?|py\.exe)\b(?!-\d)/iu;

const AGENT_FRAMEWORK_IMPORT = /(?:import|require)\s*\(?\s*["']@openai\/agents["']/u;
const RENDERER_OR_PRELOAD = /(?:^|\/)out\/(?:renderer|preload)\//u;
const SKILL_MANIFEST = /(?:^|\/)resources\/skills\/[^/]+\.json$/u;
const EXECUTABLE_SKILL_KEYS = ["code", "function", "handler", "execute", "script", "entry"];

function assertNoAgentCreationPackageMaterial(normalizedPath, bytes) {
  const source = Buffer.from(bytes).toString("utf8");
  if (RENDERER_OR_PRELOAD.test(normalizedPath) && AGENT_FRAMEWORK_IMPORT.test(source)) {
    throw new Error(`${normalizedPath}: forbidden Agent framework import in Renderer or Preload`);
  }
  if (SKILL_MANIFEST.test(normalizedPath)) {
    try {
      const parsed = JSON.parse(source);
      if (parsed !== null && typeof parsed === "object" && EXECUTABLE_SKILL_KEYS.some((key) => key in parsed)) {
        throw new Error(`${normalizedPath}: forbidden executable Skill manifest`);
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes("forbidden")) throw error;
    }
  }
}

export function assertNoWorkflowProviderSourceMaterial(path, bytes) {
  const normalizedPath = String(path).replaceAll("\\", "/").replace(/^\/+/, "");
  const source = Buffer.from(bytes).toString("utf8");
  if (PYTHON_SOURCE.test(normalizedPath) || PYTHON_INVOCATION.test(source)) {
    throw new Error(`${normalizedPath}: forbidden Python production material`);
  }
  assertNoWorkflowProviderPackageMaterial(normalizedPath, bytes);
}

export function assertNoWorkflowProviderProductionMaterial(path, bytes) {
  const normalizedPath = String(path).replaceAll("\\", "/").replace(/^\/+/, "");
  assertNoWorkflowProviderSourceMaterial(normalizedPath, bytes);
  assertNoProviderTestMaterial(normalizedPath, bytes);
  assertNoAgentCreationPackageMaterial(normalizedPath, bytes);
}
