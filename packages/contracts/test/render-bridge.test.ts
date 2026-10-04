import { Buffer } from "node:buffer";

import {
  renderBridgeTerminalSchema,
  renderGrantScopeSchema,
  renderRequestedPayloadSchema,
  utilityCommandSchema,
  utilityEventSchema,
} from "../src/index.js";
import { describe, expect, it } from "vitest";

const taskId = "task_01j00000000000000000000000";
const requestId = "render_01j00000000000000000000000";
const correlationId = "correlation_01j00000000000000000000000";
const digest = "a".repeat(64);
const resourceDigest = "b".repeat(64);
const bundle = {
  digest,
  id: "onepix.320x180.test-card",
  version: "1.0.0",
};
const resource = {
  digest: resourceDigest,
  id: "res_01j00000000000000000000000",
  schema_version: 1,
  task_id: taskId,
};
const artifact = {
  digest: "c".repeat(64),
  id: "art_01j00000000000000000000000",
  kind: "image",
  schema_version: 1,
  task_id: taskId,
};
const request = {
  bundle,
  correlation_id: correlationId,
  expected_canvas: { height: 180, width: 320 },
  max_png_bytes: 24 * 1024 * 1024,
  parameters: { title: "Bridge fixture" },
  purpose: "preview",
  request_id: requestId,
  resource_grants: { image: resource },
  schema_version: 1,
  task_id: taskId,
  timeout_ms: 15_000,
};
const grantScope = {
  bundle,
  media: [],
  purpose: "preview",
  resources: [
    {
      digest: resourceDigest,
      media_type: "image/png",
      size: 67,
      target: resource.id,
    },
  ],
  task_id: taskId,
};
const envelope = {
  request_id: requestId,
  schema_version: 1,
  timestamp: "2026-07-18T00:00:00.000Z",
};

describe("render bridge contracts", () => {
  it("accepts one JSON-safe render request with exact policy and grant scope", () => {
    const event = utilityEventSchema.parse({
      ...envelope,
      grant_scope: grantScope,
      request,
      task_id: taskId,
      type: "render.requested",
    });

    expect(renderGrantScopeSchema.parse(grantScope)).toEqual(grantScope);
    expect(structuredClone(event)).toEqual(event);
    expect(JSON.parse(JSON.stringify(event))).toEqual(event);
  });

  it("accepts an owned ArtifactRef only as a frame media grant", () => {
    const frameRequest = {
      ...request,
      purpose: "frame",
      resource_grants: { image: artifact },
    };
    const frameScope = {
      ...grantScope,
      media: [
        {
          digest: artifact.digest,
          media_type: "image/png",
          size: 67,
          target: artifact.id,
        },
      ],
      purpose: "frame",
      resources: [],
    };

    expect(
      utilityEventSchema.parse({
        ...envelope,
        grant_scope: frameScope,
        request: frameRequest,
        task_id: taskId,
        type: "render.requested",
      }),
    ).toMatchObject({
      grant_scope: { media: [{ target: artifact.id }], resources: [] },
      request: { resource_grants: { image: artifact } },
    });

    expect(
      utilityCommandSchema.safeParse({
        ...envelope,
        bundle,
        expected_canvas: request.expected_canvas,
        parameters: request.parameters,
        resource_grants: { image: artifact },
        task_id: taskId,
        type: "preview.create",
      }).success,
    ).toBe(false);
  });

  it("requires exact target, digest, group, kind-compatible media, and no extra grants", () => {
    const frameRequest = {
      ...request,
      purpose: "frame" as const,
      resource_grants: { image: artifact },
    };
    const content = {
      digest: artifact.digest,
      media_type: "image/png",
      size: 67,
      target: artifact.id,
    };
    const valid = {
      grant_scope: {
        ...grantScope,
        media: [content],
        purpose: "frame" as const,
        resources: [],
      },
      request: frameRequest,
    };
    expect(renderRequestedPayloadSchema.safeParse(valid).success).toBe(true);

    const invalid = [
      { ...valid, grant_scope: { ...valid.grant_scope, media: [{ ...content, target: resource.id }] } },
      { ...valid, grant_scope: { ...valid.grant_scope, media: [{ ...content, digest: resourceDigest }] } },
      { ...valid, grant_scope: { ...valid.grant_scope, media: [], resources: [content] } },
      { ...valid, grant_scope: { ...valid.grant_scope, media: [{ ...content, media_type: "video/mp4" }] } },
      {
        ...valid,
        grant_scope: {
          ...valid.grant_scope,
          media: [content, { ...content, digest: "d".repeat(64), target: "art_02j00000000000000000000000" }],
        },
      },
    ];
    for (const value of invalid) {
      const parsed = renderRequestedPayloadSchema.safeParse(value);
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        expect(parsed.error.issues.some(({ message }) =>
          /exactly match|media type|media group/iu.test(message)
        )).toBe(true);
      }
    }
  });

  it("matches Main grant item and aggregate byte budgets", () => {
    const content = (
      prefix: "art" | "res",
      marker: string,
      size: number,
    ) => ({
      digest: marker.repeat(64),
      media_type: "application/octet-stream",
      size,
      target: `${prefix}_${marker.repeat(26)}`,
    });
    const scope = (
      media: unknown[],
      resources: unknown[],
    ) => ({
      bundle,
      media,
      purpose: "preview",
      resources,
      task_id: taskId,
    });
    const mib = 1024 * 1024;
    const resourcesAtLimit = [
      content("res", "c", 32 * mib),
      content("res", "d", 32 * mib),
      content("res", "e", 32 * mib),
    ];

    expect(
      renderGrantScopeSchema.safeParse(
        scope([content("art", "f", 33 * mib)], []),
      ).success,
    ).toBe(true);
    expect(
      renderGrantScopeSchema.safeParse(
        scope([], [content("res", "f", 32 * mib + 1)]),
      ).success,
    ).toBe(false);
    expect(
      renderGrantScopeSchema.safeParse(
        scope([], [...resourcesAtLimit, content("res", "f", 1)]),
      ).success,
    ).toBe(false);
    expect(
      renderGrantScopeSchema.safeParse(
        scope(
          [content("art", "f", 416 * mib)],
          resourcesAtLimit,
        ),
      ).success,
    ).toBe(true);
    expect(
      renderGrantScopeSchema.safeParse(
        scope(
          [content("art", "f", 416 * mib + 1)],
          resourcesAtLimit,
        ),
      ).success,
    ).toBe(false);
  });

  it("accepts fixed-purpose preview and render-port commands", () => {
    expect(
      utilityCommandSchema.parse({
        ...envelope,
        bundle,
        expected_canvas: request.expected_canvas,
        parameters: request.parameters,
        resource_grants: request.resource_grants,
        task_id: taskId,
        type: "preview.create",
      }),
    ).toMatchObject({ type: "preview.create" });
    expect(
      utilityCommandSchema.parse({
        ...envelope,
        correlation_id: correlationId,
        task_id: taskId,
        type: "render.bridge",
      }),
    ).toMatchObject({ type: "render.bridge" });
  });

  it("accepts exactly one completed or failed terminal port result", () => {
    const png = new Uint8Array([1, 2, 3]).buffer;
    expect(
      renderBridgeTerminalSchema.parse({
        request_id: requestId,
        result: {
          correlation_id: correlationId,
          diagnostics: [],
          has_alpha: true,
          height: 180,
          png,
          png_sha256: "c".repeat(64),
          render_duration_ms: 12,
          schema_version: 1,
          task_id: taskId,
          width: 320,
        },
        schema_version: 1,
        type: "render.completed",
      }),
    ).toMatchObject({ type: "render.completed" });
    expect(
      renderBridgeTerminalSchema.parse({
        correlation_id: correlationId,
        error: {
          code: "RENDER_FAILED",
          message: "Template render failed",
        },
        request_id: requestId,
        schema_version: 1,
        task_id: taskId,
        type: "render.failed",
      }),
    ).toMatchObject({ type: "render.failed" });
  });

  it.each([
    {
      name: "Buffer bytes",
      value: {
        request_id: requestId,
        result: {
          correlation_id: correlationId,
          diagnostics: [],
          has_alpha: false,
          height: 180,
          png: Buffer.from([1, 2, 3]),
          png_sha256: "c".repeat(64),
          render_duration_ms: 1,
          schema_version: 1,
          task_id: taskId,
          width: 320,
        },
        schema_version: 1,
        type: "render.completed",
      },
    },
    {
      name: "raw path",
      value: {
        request_id: requestId,
        result: {
          correlation_id: correlationId,
          diagnostics: [],
          has_alpha: false,
          height: 180,
          path: "/tmp/preview.png",
          png: new ArrayBuffer(1),
          png_sha256: "c".repeat(64),
          render_duration_ms: 1,
          schema_version: 1,
          task_id: taskId,
          width: 320,
        },
        schema_version: 1,
        type: "render.completed",
      },
    },
    {
      name: "raw URL",
      value: {
        ...envelope,
        grant_scope: {
          ...grantScope,
          resources: [
            {
              ...grantScope.resources[0],
              target: "file:///tmp/preview.png",
            },
          ],
        },
        request,
        task_id: taskId,
        type: "render.requested",
      },
    },
    {
      name: "renderer-selected timeout",
      value: {
        ...envelope,
        bundle,
        expected_canvas: request.expected_canvas,
        parameters: request.parameters,
        resource_grants: request.resource_grants,
        task_id: taskId,
        timeout_ms: 1,
        type: "preview.create",
      },
    },
  ])("rejects $name fields outside their owning boundary", ({ value }) => {
    const schema =
      "grant_scope" in value
        ? utilityEventSchema
        : value.type === "preview.create"
          ? utilityCommandSchema
          : renderBridgeTerminalSchema;
    expect(schema.safeParse(value).success).toBe(false);
  });

  it("rejects mismatched IDs, bundle scope, limits, and duplicate grant roots", () => {
    const invalidEvents = [
      {
        ...envelope,
        grant_scope: grantScope,
        request: { ...request, request_id: "render_02j00000000000000000000000" },
        task_id: taskId,
        type: "render.requested",
      },
      {
        ...envelope,
        grant_scope: { ...grantScope, bundle: { ...bundle, digest: "d".repeat(64) } },
        request,
        task_id: taskId,
        type: "render.requested",
      },
      {
        ...envelope,
        grant_scope: grantScope,
        request: { ...request, max_png_bytes: 24 * 1024 * 1024 + 1 },
        task_id: taskId,
        type: "render.requested",
      },
      {
        ...envelope,
        grant_scope: {
          ...grantScope,
          resources: [...grantScope.resources, grantScope.resources[0]],
        },
        request,
        task_id: taskId,
        type: "render.requested",
      },
    ];
    for (const event of invalidEvents) {
      expect(utilityEventSchema.safeParse(event).success).toBe(false);
    }
  });
});
