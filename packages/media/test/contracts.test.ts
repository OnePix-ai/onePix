import { describe, expect, test } from "vitest";

import {
  mediaDiagnosticCodeSchema,
  mediaLimits,
  renderRequestSchema,
  renderResultSchema,
} from "@onepix/media";

const digest = "c".repeat(64);
const task_id = "task_01j00000000000000000000000";

function renderRequest() {
  return {
    bundle: {
      digest,
      id: "onepix.1080x1920.image-default",
      version: "1.0.0",
    },
    correlation_id: "correlation_01j00000000000000000000000",
    expected_canvas: { height: 1920, width: 1080 },
    max_png_bytes: mediaLimits.maxPngBytes,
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
    timeout_ms: mediaLimits.renderTimeoutMs,
  };
}

function renderResult() {
  return {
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
    png: new ArrayBuffer(8),
    png_sha256: digest,
    render_duration_ms: 12,
    schema_version: 1,
    task_id,
    width: 1080,
  };
}

describe("media-resources contracts", () => {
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

  test("accepts only strict task-owned ResourceRef or ArtifactRef render grants", () => {
    const artifact = {
      digest: "d".repeat(64),
      id: "art_01j00000000000000000000000",
      kind: "image",
      schema_version: 1,
      task_id,
    };
    expect(
      renderRequestSchema.parse({
        ...renderRequest(),
        purpose: "frame",
        resource_grants: { image: artifact },
      }),
    ).toMatchObject({
      purpose: "frame",
      resource_grants: { image: artifact },
    });

    expect(() =>
      renderRequestSchema.parse({
        ...renderRequest(),
        resource_grants: {
          image: { ...artifact, task_id: "task_02j00000000000000000000000" },
        },
      }),
    ).toThrow();
    expect(() =>
      renderRequestSchema.parse({
        ...renderRequest(),
        resource_grants: {
          image: {
            digest: artifact.digest,
            id: artifact.id,
            local_path: "/tmp/image.png",
            task_id,
          },
        },
      }),
    ).toThrow();
  });

  test("correlates grants by exact tagged identity instead of digest or target alone", () => {
    const artifact = {
      digest: "d".repeat(64),
      id: "art_01j00000000000000000000000",
      kind: "image" as const,
      schema_version: 1 as const,
      task_id,
    };
    const exactReuse = renderRequestSchema.safeParse({
      ...renderRequest(),
      purpose: "frame",
      resource_grants: { background: artifact, image: artifact },
    });
    expect(exactReuse.success).toBe(true);

    const collisions = [
      { ...artifact, id: "art_02j00000000000000000000000" },
      { ...artifact, kind: "video" as const },
      {
        digest: artifact.digest,
        id: "res_01j00000000000000000000000",
        schema_version: 1 as const,
        task_id,
      },
    ];
    for (const collision of collisions) {
      const parsed = renderRequestSchema.safeParse({
        ...renderRequest(),
        purpose: "frame",
        resource_grants: { background: artifact, image: collision },
      });
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        expect(parsed.error.issues).toContainEqual(expect.objectContaining({
          message: "Render grant digest must identify one exact reference",
          path: ["resource_grants", "image", "digest"],
        }));
      }
    }
  });

  test("rejects budgets that exceed media-resources hard limits", () => {
    expect(() =>
      renderRequestSchema.parse({ ...renderRequest(), timeout_ms: mediaLimits.maxRenderTimeoutMs }),
    ).not.toThrow();
    expect(() =>
      renderRequestSchema.parse({ ...renderRequest(), timeout_ms: mediaLimits.maxRenderTimeoutMs + 1 }),
    ).toThrow();
    expect(() =>
      renderRequestSchema.parse({ ...renderRequest(), max_png_bytes: mediaLimits.maxPngBytes + 1 }),
    ).toThrow();
  });

  test.each([
    { created_at: new Date("2026-07-17T00:00:00.000Z") },
    { missing: undefined },
    { transform: () => "not JSON" },
  ])("rejects non-JSON render parameters", (parameters) => {
    expect(() => renderRequestSchema.parse({ ...renderRequest(), parameters })).toThrow();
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

  test("accepts bounded transfer claims while Utility verifies PNG semantics downstream", () => {
    const result = renderResult();
    expect(renderResultSchema.parse(result)).toMatchObject({
      has_alpha: true,
      png: result.png,
      task_id,
    });
    expect(mediaDiagnosticCodeSchema.options).toContain("MEDIA_BINARY_MISSING");
  });

  test("rejects a diagnostic with a different correlation ID", () => {
    const result = renderResult();
    result.diagnostics[0]!.correlation_id = "correlation_02j00000000000000000000000";

    expect(() => renderResultSchema.parse(result)).toThrow();
  });

  test.each(["artifact_ref", "resource_ref"] as const)(
    "rejects a diagnostic %s owned by another task",
    (refField) => {
      const result = renderResult();
      const crossTaskRef =
        refField === "artifact_ref"
          ? {
              digest,
              id: "art_01j00000000000000000000000",
              kind: "image",
              schema_version: 1,
              task_id: "task_02j00000000000000000000000",
            }
          : {
              digest,
              id: "res_01j00000000000000000000000",
              schema_version: 1,
              task_id: "task_02j00000000000000000000000",
            };
      result.diagnostics = [{ ...result.diagnostics[0]!, [refField]: crossTaskRef }];

      expect(() => renderResultSchema.parse(result)).toThrow();
    },
  );

  test.each([0, mediaLimits.maxPngBytes + 1])(
    "rejects a structurally invalid PNG transfer size of %i bytes",
    (byteLength) => {
      expect(() =>
        renderResultSchema.parse({ ...renderResult(), png: new ArrayBuffer(byteLength) }),
      ).toThrow();
    },
  );
});
