import { describe, expect, test } from "vitest";

import {
  m3DiagnosticCodeSchema,
  m3Limits,
  renderRequestSchema,
  renderResultSchema,
} from "@onepix/media";

const digest = "c".repeat(64);
const task_id = "task_01j00000000000000000000000";

function renderRequest() {
  return {
    bundle: {
      digest,
      id: "bundle_01j00000000000000000000000",
      version: "1.0.0",
    },
    correlation_id: "correlation_01j00000000000000000000000",
    expected_canvas: { height: 1920, width: 1080 },
    max_png_bytes: m3Limits.maxPngBytes,
    parameters: { title: "Hello" },
    purpose: "preview",
    request_id: "render_01j00000000000000000000000",
    resource_grants: {
      image: {
        digest,
        id: "res_01j00000000000000000000000",
        schema_version: 1,
        task_id,
      },
    },
    schema_version: 1,
    task_id,
    timeout_ms: m3Limits.renderTimeoutMs,
  };
}

describe("M3 media contracts", () => {
  test("accepts an owned bounded render request", () => {
    expect(renderRequestSchema.parse(renderRequest())).toMatchObject({
      purpose: "preview",
      task_id,
    });
  });

  test("rejects a resource grant owned by another task", () => {
    const request = renderRequest();
    request.resource_grants.image.task_id = "task_another";

    expect(() => renderRequestSchema.parse(request)).toThrow();
  });

  test("rejects budgets that exceed M3 hard limits", () => {
    expect(() =>
      renderRequestSchema.parse({ ...renderRequest(), timeout_ms: m3Limits.renderTimeoutMs + 1 }),
    ).toThrow();
    expect(() =>
      renderRequestSchema.parse({ ...renderRequest(), max_png_bytes: m3Limits.maxPngBytes + 1 }),
    ).toThrow();
  });

  test("rejects unreviewed render fields and URL bundle identities", () => {
    expect(() => renderRequestSchema.parse({ ...renderRequest(), path: "/private/render" })).toThrow();
    expect(() =>
      renderRequestSchema.parse({
        ...renderRequest(),
        bundle: { ...renderRequest().bundle, id: "https://example.invalid/bundle" },
      }),
    ).toThrow();
  });

  test("returns transfer-ready PNG data with stable diagnostics", () => {
    const png = new ArrayBuffer(8);
    expect(
      renderResultSchema.parse({
        correlation_id: "correlation_01j00000000000000000000000",
        diagnostics: [
          {
            code: "RENDER_TIMEOUT",
            correlation_id: "correlation_01j00000000000000000000000",
            detail: "render window did not become ready",
            retryable: false,
            stage: "render",
          },
        ],
        has_alpha: true,
        height: 1920,
        png,
        png_sha256: digest,
        render_duration_ms: 12,
        schema_version: 1,
        task_id,
        width: 1080,
      }),
    ).toMatchObject({ has_alpha: true, png, task_id });
    expect(m3DiagnosticCodeSchema.options).toContain("MEDIA_BINARY_MISSING");
  });
});
