import { describe, expect, it } from "vitest";

import {
  createProviderFailure,
  normalizeProviderThrown,
} from "@onepix/provider-adapters";

const CONTEXT = {
  adapter: { id: "openai-text", version: "1.0.0" },
  correlation_id: "correlation_0123456789abcdefghijklmnop",
  model_id: "gpt-5",
  phase: "submit" as const,
  provider_id: "openai",
};

const CODES = [
  "CONFIG_INVALID",
  "CAPABILITY_UNAVAILABLE",
  "AUTHENTICATION_FAILED",
  "PERMISSION_DENIED",
  "RATE_LIMITED",
  "QUOTA_EXCEEDED",
  "NETWORK_UNAVAILABLE",
  "TIMEOUT",
  "UPSTREAM_UNAVAILABLE",
  "UPSTREAM_REJECTED",
  "SUBMISSION_UNKNOWN",
  "OUTPUT_INVALID",
  "OUTPUT_REJECTED",
  "DOWNLOAD_FAILED",
  "CANCELLED",
] as const;

const NEVER_RETRY = new Set([
  "CONFIG_INVALID",
  "CAPABILITY_UNAVAILABLE",
  "AUTHENTICATION_FAILED",
  "PERMISSION_DENIED",
  "QUOTA_EXCEEDED",
  "SUBMISSION_UNKNOWN",
  "OUTPUT_INVALID",
  "OUTPUT_REJECTED",
  "CANCELLED",
]);

describe("provider failure creation", () => {
  it.each(CODES)("preserves %s while correcting retryability", (code) => {
    const failure = createProviderFailure({
      ...CONTEXT,
      code,
      detail: "The upstream operation was rejected",
      retryable: true,
    });

    expect(failure).toMatchObject({
      code,
      retryable: !NEVER_RETRY.has(code),
    });
  });

  it("redacts secrets, URLs, and paths from known diagnostic detail", () => {
    const failure = createProviderFailure({
      ...CONTEXT,
      code: "UPSTREAM_REJECTED",
      detail: "Bearer sk-proj-abcdefghijklmnop https://api.example.test/v1?token=topsecret /private/run/raw.json",
      retryable: false,
    });

    expect(failure.detail).not.toContain("sk-proj-abcdefghijklmnop");
    expect(failure.detail).not.toContain("api.example.test");
    expect(failure.detail).not.toContain("/private/run/raw.json");
  });

  it("replaces unknown thrown objects with a generic safe failure", () => {
    const unknown = {
      authorization: "Bearer secret-token-value",
      body: { prompt: "raw request body" },
      callback: "https://example.test/hook?token=secret-token-value",
      file: "/Users/example/private/input.json",
    };

    const error = normalizeProviderThrown(unknown, CONTEXT);

    expect(error.failure).toEqual({
      ...CONTEXT,
      code: "UPSTREAM_UNAVAILABLE",
      detail: "Provider operation failed",
      retryable: true,
    });
    expect(JSON.stringify(error.failure)).not.toContain("secret-token-value");
    expect(JSON.stringify(error.failure)).not.toContain("raw request body");
    expect(JSON.stringify(error.failure)).not.toContain("example.test");
    expect(JSON.stringify(error.failure)).not.toContain("/Users/example/private/input.json");
  });
});
