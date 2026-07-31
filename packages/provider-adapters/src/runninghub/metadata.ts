import { createHash } from "node:crypto";

import {
  ProviderOperationError,
  safeProviderProfileSchema,
  workflowDescriptorSchema,
  type ProviderFailureCode,
  type SafeProviderProfile,
  type WorkflowDescriptor,
} from "@onepix/model-ports";

import { canonicalProviderJson } from "../core/canonical-json.js";
import { createProviderFailure } from "../core/failure.js";
import type { ProviderHttpRequest, ProviderHttpResponse } from "../http/contracts.js";
import {
  compileComfyUiBundle,
  parseWorkflowSourceJson,
} from "../workflow/compiler.js";
import {
  compiledRunningHubWorkflowSourceSchema,
  type CompiledRunningHubWorkflowSource,
} from "../workflow/contracts.js";
import {
  parseBoundedRunningHubJson,
  runningHubMetadataResponseSchema,
  runningHubWorkflowBundleSchema,
  type RunningHubInputBinding,
  type RunningHubWorkflowBundle,
} from "./schemas.js";

const ADAPTER = { id: "runninghub", version: "1.0.0" } as const;
const REFRESH_CORRELATION_ID = "correlation_00000000000000000000000000";

export interface RunningHubHttpTransportPort {
  request(input: ProviderHttpRequest, signal: AbortSignal): Promise<ProviderHttpResponse>;
}

export interface RunningHubMetadataDependencies {
  readonly http: RunningHubHttpTransportPort;
}

export async function refreshRunningHubWorkflow(
  untrustedProfile: SafeProviderProfile,
  untrustedSource: CompiledRunningHubWorkflowSource,
  untrustedDescriptor: WorkflowDescriptor,
  dependencies: RunningHubMetadataDependencies,
  signal: AbortSignal,
): Promise<RunningHubWorkflowBundle> {
  let profile: SafeProviderProfile;
  let source: CompiledRunningHubWorkflowSource;
  let descriptor: WorkflowDescriptor;
  try {
    profile = freezeValue(safeProviderProfileSchema.parse(untrustedProfile)) as SafeProviderProfile;
    source = freezeValue(compiledRunningHubWorkflowSourceSchema.parse(untrustedSource)) as CompiledRunningHubWorkflowSource;
    descriptor = freezeValue(workflowDescriptorSchema.parse(untrustedDescriptor)) as WorkflowDescriptor;
    assertRefreshSelection(profile, source, descriptor);
  } catch {
    throw failure("CONFIG_INVALID", "configure", false);
  }

  let response: ProviderHttpResponse;
  try {
    response = await dependencies.http.request({
      credential: credentialFor(profile, true),
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      json: { workflowId: source.source.workflow_id },
      limits: httpLimits(profile),
      method: "POST",
      operation: "read",
      origin: profile.endpoint.origin,
      path: "/api/openapi/getJsonApiFormat",
      proxy: profile.endpoint.proxy,
    }, signal);
  } catch (value) {
    throw normalizeTransportFailure(value, signal, "connect");
  }
  throwForHttpStatus(response, "connect");

  try {
    const envelope = runningHubMetadataResponseSchema.parse(
      parseBoundedRunningHubJson(response.body),
    );
    const compiled = compileComfyUiBundle({
      path: `runninghub/${source.workflow_id}.json`,
      text: envelope.data.prompt,
    });
    const graph = parseWorkflowSourceJson(envelope.data.prompt);
    const inputs = compiled.inputs.map((binding): RunningHubInputBinding => {
      if (binding.source !== "resource") return { ...binding, source: "parameter" };
      const mediaKind = resourceMediaKind(graph[binding.node_id]);
      if (mediaKind === undefined) throw new TypeError("RunningHub upload node is unsupported");
      return { ...binding, media_kind: mediaKind, source: "resource" };
    }).sort((left, right) => {
      if (left.source !== right.source) return left.source === "resource" ? -1 : 1;
      return `${left.node_id}:${left.input_field}`.localeCompare(`${right.node_id}:${right.input_field}`, "en");
    });
    const providerDigest = sha256(canonicalProviderJson(profile));
    const mapping = {
      inputs,
      outputs: compiled.outputs,
      parameter_schema: compiled.descriptor.parameter_schema,
      provider_digest: providerDigest,
      remote_workflow_ref: source.source.workflow_id,
      source_sha256: source.source_sha256,
      source_workflow_digest: descriptor.digest,
    };
    const candidate: RunningHubWorkflowBundle = {
      descriptor: {
        ...descriptor,
        capabilities: compiled.descriptor.capabilities,
        digest: sha256(`onepix-runninghub-mapping-v1\0${canonicalProviderJson(mapping)}`),
        parameter_schema: compiled.descriptor.parameter_schema,
        supports_cancel: false,
      },
      inputs,
      kind: "runninghub",
      outputs: compiled.outputs,
      provider_digest: providerDigest,
      remote_workflow_ref: source.source.workflow_id,
      source_sha256: source.source_sha256,
      source_workflow_digest: descriptor.digest,
    };
    return freezeValue(
      runningHubWorkflowBundleSchema.parse(candidate),
    ) as RunningHubWorkflowBundle;
  } catch {
    throw failure("UPSTREAM_REJECTED", "decode", false);
  }
}

function assertRefreshSelection(
  profile: SafeProviderProfile,
  source: CompiledRunningHubWorkflowSource,
  descriptor: WorkflowDescriptor,
): void {
  const expectedSourceDigest = sha256(
    `onepix-runninghub-workflow-v1\0${canonicalProviderJson({
      source_sha256: source.source_sha256,
      workflow_id: source.workflow_id,
    })}`,
  );
  if (
    profile.adapter.id !== ADAPTER.id ||
    profile.adapter.version !== ADAPTER.version ||
    profile.provider_id !== "runninghub" ||
    profile.endpoint.kind !== "https" ||
    profile.credential_ref === undefined ||
    descriptor.adapter.id !== ADAPTER.id ||
    descriptor.adapter.version !== ADAPTER.version ||
    descriptor.provider_id !== profile.provider_id ||
    descriptor.model_id !== "workflow-runtime" ||
    descriptor.workflow_id !== source.workflow_id ||
    descriptor.supports_cancel ||
    descriptor.digest !== expectedSourceDigest
  ) {
    throw new TypeError("RunningHub metadata refresh selection is invalid");
  }
}

function resourceMediaKind(node: unknown): "audio" | "image" | "video" | undefined {
  if (node === null || Array.isArray(node) || typeof node !== "object") return undefined;
  switch ((node as Record<string, unknown>).class_type) {
    case "LoadImage": return "image";
    case "LoadAudio":
    case "VHS_LoadAudio": return "audio";
    case "LoadVideo":
    case "VHS_LoadVideo": return "video";
    default: return undefined;
  }
}

export function credentialFor(
  profile: SafeProviderProfile,
  includeJsonApiKey: boolean,
  includeMultipartApiKey = false,
): NonNullable<ProviderHttpRequest["credential"]> {
  if (profile.credential_ref === undefined) throw failure("CONFIG_INVALID", "configure", false);
  return {
    credential_ref: profile.credential_ref,
    placements: [
      { kind: "bearer" },
      ...(includeJsonApiKey ? [{ field: "apiKey", kind: "json-string" } as const] : []),
      ...(includeMultipartApiKey ? [{ field: "apiKey", kind: "multipart-string" } as const] : []),
    ],
    purpose: {
      authorization: "bearer",
      kind: "provider-http",
      profile_id: profile.profile_id,
      provider_id: profile.provider_id,
    },
  };
}

export function httpLimits(
  profile: SafeProviderProfile,
  remainingMs = profile.limits.total_timeout_ms,
): ProviderHttpRequest["limits"] {
  if (!Number.isSafeInteger(remainingMs) || remainingMs <= 0) {
    throw failure("TIMEOUT", "connect", true);
  }
  return {
    connect_timeout_ms: Math.min(profile.limits.connect_timeout_ms, remainingMs),
    first_byte_timeout_ms: Math.min(profile.limits.first_byte_timeout_ms, remainingMs),
    idle_timeout_ms: Math.min(profile.limits.idle_timeout_ms, remainingMs),
    total_timeout_ms: remainingMs,
  };
}

export function throwForHttpStatus(
  response: ProviderHttpResponse,
  phase: "connect" | "poll" | "submit",
): void {
  if (response.status >= 200 && response.status < 300) return;
  if (response.status === 401) throw failure("AUTHENTICATION_FAILED", phase, false);
  if (response.status === 403) throw failure("PERMISSION_DENIED", phase, false);
  if (response.status === 429) throw failure("RATE_LIMITED", phase, true);
  if (response.status >= 500 && response.status <= 599) {
    throw failure("UPSTREAM_UNAVAILABLE", phase, true);
  }
  throw failure("UPSTREAM_REJECTED", phase, false);
}

export function normalizeTransportFailure(
  value: unknown,
  signal: AbortSignal,
  phase: "connect" | "poll" | "submit",
): ProviderOperationError {
  if (signal.aborted) return failure("CANCELLED", "cancel", false);
  if (value instanceof ProviderOperationError) {
    switch (value.failure.code) {
      case "AUTHENTICATION_FAILED":
      case "CANCELLED":
      case "CONFIG_INVALID":
      case "NETWORK_UNAVAILABLE":
      case "PERMISSION_DENIED":
      case "RATE_LIMITED":
      case "TIMEOUT":
      case "UPSTREAM_REJECTED":
      case "UPSTREAM_UNAVAILABLE":
        return failure(value.failure.code, value.failure.code === "CANCELLED" ? "cancel" : phase, value.failure.retryable);
      default:
        break;
    }
  }
  return failure("UPSTREAM_UNAVAILABLE", phase, true);
}

export function failure(
  code: ProviderFailureCode,
  phase: "cancel" | "configure" | "connect" | "decode" | "download" | "poll" | "submit",
  retryable: boolean,
  correlationId = REFRESH_CORRELATION_ID,
  modelId = "workflow-runtime",
): ProviderOperationError {
  return new ProviderOperationError(createProviderFailure({
    adapter: ADAPTER,
    code,
    correlation_id: correlationId,
    detail: "RunningHub workflow operation failed",
    model_id: modelId,
    phase,
    provider_id: "runninghub",
    retryable,
  }));
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function freezeValue(value: unknown): unknown {
  if (Array.isArray(value)) return Object.freeze(value.map(freezeValue));
  if (value !== null && typeof value === "object") {
    return Object.freeze(Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [key, freezeValue(nested)]),
    ));
  }
  return value;
}
