import { describe, expect, it } from "vitest";

import {
  ProviderOperationError,
  type ProviderFailureCode,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";

import type { ProviderHttpResponse } from "../src/http/contracts.js";
import type { ResolvedWorkflowResource } from "../src/workflow/contracts.js";
import {
  credentialFor,
  failure,
  freezeValue,
  httpLimits,
  normalizeTransportFailure,
  throwForHttpStatus,
} from "../src/runninghub/metadata.js";
import {
  isTerminalFailure,
  remapFailure,
  safeCorrelationId,
  validResource,
} from "../src/runninghub/runtime.js";
import {
  runningHubInputBindingSchema,
  runningHubOutputMedia,
} from "../src/runninghub/schemas.js";
import { RunningHubTaskStateStore } from "../src/runninghub/task-state.js";

const PROFILE: SafeProviderProfileV4 = {
  adapter: { id: "runninghub", version: "1.0.0" },
  alias: "runninghub",
  config: {},
  credential_kind: "bearer",
  credential_ref: "credential_01j00000000000000000000000",
  display_name: "RunningHub",
  enabled: true,
  endpoint: {
    kind: "https",
    origin: "https://www.runninghub.cn",
    proxy: null,
  },
  limits: {
    concurrency: 1,
    connect_timeout_ms: 100,
    first_byte_timeout_ms: 200,
    idle_timeout_ms: 300,
    max_attempts: 3,
    retry_base_delay_ms: 10,
    retry_max_delay_ms: 40,
    total_timeout_ms: 1_000,
  },
  models: [{
    adapter: { id: "runninghub", version: "1.0.0" },
    capabilities: ["workflow"],
    input_modalities: ["text"],
    model_id: "workflow-runtime",
    output_modalities: ["image", "video", "audio"],
    parameter_schema: {},
    provider_id: "runninghub",
    verified: true,
    version: "2026-07-31",
  }],
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "runninghub",
  result_origins: ["https://www.runninghub.cn"],
  template_id: "runninghub",
  template_version: 1,
};

const CORRELATION_ID = "correlation_01j00000000000000000000000";

function operationError(run: () => unknown): ProviderOperationError {
  try {
    run();
  } catch (error) {
    if (error instanceof ProviderOperationError) return error;
    throw error;
  }
  throw new Error("Expected a provider operation failure");
}

function response(status: number): ProviderHttpResponse {
  return { body: new Uint8Array(), headers: {}, status };
}

function resource(overrides: Partial<ResolvedWorkflowResource> = {}): ResolvedWorkflowResource {
  return {
    content_type: "image/png",
    filename: "input.png",
    size: 1,
    stream: (async function* () { yield new Uint8Array([1]); })(),
    ...overrides,
  };
}

describe("RunningHub provider boundary policy", () => {
  it.each([
    ["JPEG", "image/jpeg", "image"],
    ["jpg", "image/jpeg", "image"],
    ["png", "image/png", "image"],
    ["webp", "image/webp", "image"],
    ["avi", "video/x-msvideo", "video"],
    ["mkv", "video/x-matroska", "video"],
    ["mov", "video/quicktime", "video"],
    ["mp4", "video/mp4", "video"],
    ["webm", "video/webm", "video"],
    ["flac", "audio/flac", "audio"],
    ["m4a", "audio/mp4", "audio"],
    ["mp3", "audio/mpeg", "audio"],
    ["wav", "audio/wav", "audio"],
  ] as const)("maps %s outputs to bounded media metadata", (extension, contentType, kind) => {
    expect(runningHubOutputMedia(extension)).toEqual({ content_type: contentType, kind });
  });

  it("rejects unknown output media and inconsistent resource bindings", () => {
    expect(runningHubOutputMedia("exe")).toBeUndefined();
    const binding = {
      input_field: "input",
      node_id: "1",
      parameter: "media",
      required: true,
    };
    expect(runningHubInputBindingSchema.safeParse({ ...binding, source: "resource" }).success).toBe(false);
    expect(runningHubInputBindingSchema.safeParse({ ...binding, media_kind: "image", source: "parameter" }).success).toBe(false);
    expect(runningHubInputBindingSchema.safeParse({ ...binding, media_kind: "image", source: "resource" }).success).toBe(true);
  });

  it.each([
    [401, "AUTHENTICATION_FAILED", false],
    [403, "PERMISSION_DENIED", false],
    [429, "RATE_LIMITED", true],
    [500, "UPSTREAM_UNAVAILABLE", true],
    [599, "UPSTREAM_UNAVAILABLE", true],
    [400, "UPSTREAM_REJECTED", false],
  ] as const)("maps HTTP %i to %s", (status, code, retryable) => {
    const error = operationError(() => throwForHttpStatus(response(status), "submit"));
    expect(error.failure).toMatchObject({ code, phase: "submit", retryable });
  });

  it("accepts successful HTTP responses", () => {
    expect(() => throwForHttpStatus(response(200), "connect")).not.toThrow();
    expect(() => throwForHttpStatus(response(299), "poll")).not.toThrow();
  });

  it.each([
    "AUTHENTICATION_FAILED",
    "CANCELLED",
    "CONFIG_INVALID",
    "NETWORK_UNAVAILABLE",
    "PERMISSION_DENIED",
    "RATE_LIMITED",
    "TIMEOUT",
    "UPSTREAM_REJECTED",
    "UPSTREAM_UNAVAILABLE",
  ] as const)("preserves recognized transport failure %s", (code) => {
    const source = failure(code, code === "CANCELLED" ? "cancel" : "connect", code === "TIMEOUT");
    const normalized = normalizeTransportFailure(source, new AbortController().signal, "poll");
    expect(normalized.failure).toMatchObject({
      code,
      phase: code === "CANCELLED" ? "cancel" : "poll",
      retryable: code === "TIMEOUT",
    });
  });

  it("fails closed for unknown failures and gives cancellation precedence", () => {
    expect(normalizeTransportFailure(new Error("socket"), new AbortController().signal, "connect").failure)
      .toMatchObject({ code: "UPSTREAM_UNAVAILABLE", phase: "connect", retryable: true });
    expect(normalizeTransportFailure(failure("CANCEL_UNSAFE", "cancel", false), new AbortController().signal, "submit").failure)
      .toMatchObject({ code: "UPSTREAM_UNAVAILABLE", phase: "submit", retryable: true });
    const controller = new AbortController();
    controller.abort();
    expect(normalizeTransportFailure(new Error("socket"), controller.signal, "submit").failure)
      .toMatchObject({ code: "CANCELLED", phase: "cancel", retryable: false });
  });

  it("creates only requested credential placements without exposing secret values", () => {
    expect(credentialFor(PROFILE, false).placements).toEqual([{ kind: "bearer" }]);
    expect(credentialFor(PROFILE, true).placements).toEqual([
      { kind: "bearer" },
      { field: "apiKey", kind: "json-string" },
    ]);
    expect(credentialFor(PROFILE, false, true).placements).toEqual([
      { kind: "bearer" },
      { field: "apiKey", kind: "multipart-string" },
    ]);
    expect(credentialFor(PROFILE, true, true).placements).toHaveLength(3);
    const { credential_ref: _credentialRef, ...withoutCredential } = PROFILE;
    const error = operationError(() => credentialFor(withoutCredential, false));
    expect(error.failure).toMatchObject({ code: "CONFIG_INVALID", phase: "configure" });
  });

  it("bounds HTTP phases by the remaining total deadline", () => {
    expect(httpLimits(PROFILE, 150)).toEqual({
      connect_timeout_ms: 100,
      first_byte_timeout_ms: 150,
      idle_timeout_ms: 150,
      total_timeout_ms: 150,
    });
    for (const remaining of [0, -1, 1.5, Number.NaN]) {
      expect(operationError(() => httpLimits(PROFILE, remaining)).failure.code).toBe("TIMEOUT");
    }
  });

  it("deep-freezes parsed provider material", () => {
    const frozen = freezeValue({ array: [{ value: 1 }], scalar: "safe" }) as {
      readonly array: readonly { readonly value: number }[];
    };
    expect(Object.isFrozen(frozen)).toBe(true);
    expect(Object.isFrozen(frozen.array)).toBe(true);
    expect(Object.isFrozen(frozen.array[0])).toBe(true);
    expect(freezeValue(null)).toBeNull();
  });
});

describe("RunningHub runtime boundary helpers", () => {
  it("abandons only the matching task record and resolves its terminal wait", async () => {
    const store = new RunningHubTaskStateStore();
    const task = {
      adapter: { id: "runninghub", version: "1.0.0" },
      external_task_ref: "1910246754753896450",
      profile_id: PROFILE.profile_id,
      snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
      task_id: "task-a",
      workflow_digest: "b".repeat(64),
    } as const;
    const terminal = store.register(task);
    store.abandon({ ...task, task_id: "task-b" });
    const claim = store.claim(task);
    expect(claim).toBeDefined();
    store.release(claim!);
    store.abandon(task);
    await expect(terminal).resolves.toBeUndefined();
    expect(store.claim(task)).toBeUndefined();
  });

  it.each([
    ["image/jpeg", "image"],
    ["image/png", "image"],
    ["image/webp", "image"],
    ["video/mp4", "video"],
    ["video/quicktime", "video"],
    ["video/x-matroska", "video"],
    ["video/x-msvideo", "video"],
    ["audio/flac", "audio"],
    ["audio/mpeg", "audio"],
    ["audio/wav", "audio"],
  ] as const)("accepts bounded %s resources as %s", (contentType, kind) => {
    expect(validResource(resource({ content_type: contentType }), kind)).toBe(true);
  });

  it.each([
    [undefined, {}],
    ["image", { filename: "" }],
    ["image", { filename: "x".repeat(1_025) }],
    ["image", { size: 0 }],
    ["image", { size: 1.5 }],
    ["image", { size: 1024 * 1024 }],
    ["image", { content_type: "application/octet-stream" }],
    ["video", { content_type: "image/png" }],
  ] as const)("rejects malformed or mismatched resources", (kind, overrides) => {
    expect(validResource(resource(overrides), kind)).toBe(false);
  });

  it("uses only schema-valid correlation IDs", () => {
    expect(safeCorrelationId({ correlation_id: CORRELATION_ID })).toBe(CORRELATION_ID);
    for (const value of [null, {}, { correlation_id: "raw-provider-id" }, "text"]) {
      expect(safeCorrelationId(value)).toBe("correlation_00000000000000000000000000");
    }
  });

  it("classifies retryable transport failures as non-terminal", () => {
    const nonTerminal: readonly ProviderFailureCode[] = [
      "CANCELLED",
      "NETWORK_UNAVAILABLE",
      "RATE_LIMITED",
      "TIMEOUT",
      "UPSTREAM_UNAVAILABLE",
    ];
    for (const code of nonTerminal) {
      expect(isTerminalFailure(failure(code, code === "CANCELLED" ? "cancel" : "poll", true))).toBe(false);
    }
    expect(isTerminalFailure(failure("UPSTREAM_REJECTED", "poll", false))).toBe(true);
  });

  it("remaps cancellation honestly while binding other failures to the active phase", () => {
    expect(remapFailure(failure("CANCELLED", "cancel", false), CORRELATION_ID, "submit").failure)
      .toMatchObject({ code: "CANCELLED", correlation_id: CORRELATION_ID, phase: "cancel" });
    expect(remapFailure(failure("TIMEOUT", "connect", true), CORRELATION_ID, "poll").failure)
      .toMatchObject({ code: "TIMEOUT", correlation_id: CORRELATION_ID, phase: "poll", retryable: true });
  });
});
