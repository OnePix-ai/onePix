import { z } from "zod";

import {
  artifactRefSchema,
  resourceRefSchema,
  sha256Schema,
  taskIdSchema,
  templateBundleRefSchema,
} from "@onepix/domain";

import { mediaDiagnosticSchema } from "./diagnostic.js";
import { imageSummarySchema } from "./image.js";
import { mediaLimits } from "./policy.js";
import { renderTextFieldsSchema, renderTextMeasurementsSchema } from "./render-text.js";

const opaqueIdentifier = (prefix: string) =>
  z.string().regex(new RegExp(`^${prefix}_[a-z0-9]{26}$`, "u"));
const positiveInteger = z.number().int().positive();

export const renderBundleIdentitySchema = templateBundleRefSchema;
export const renderGrantReferenceSchema = z.union([
  artifactRefSchema,
  resourceRefSchema,
]);

export const renderCanvasSchema = z
  .object({
    height: positiveInteger,
    width: positiveInteger,
  })
  .strict()
  .superRefine((canvas, context) => {
    if (canvas.width * canvas.height > mediaLimits.maxCanvasPixels) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Canvas pixels exceed the media-resources canvas limit",
        path: ["width"],
      });
    }
  });

export const renderRequestSchema = z
  .object({
    bundle: renderBundleIdentitySchema,
    correlation_id: opaqueIdentifier("correlation"),
    expected_canvas: renderCanvasSchema,
    max_png_bytes: z.number().int().positive().max(mediaLimits.maxPngBytes),
    measure_text: renderTextFieldsSchema.optional(),
    parameters: z.record(z.string(), z.json()),
    purpose: z.enum(["frame", "preview"]),
    request_id: opaqueIdentifier("render"),
    resource_grants: z.record(z.string(), renderGrantReferenceSchema),
    schema_version: z.literal(1),
    task_id: taskIdSchema,
    timeout_ms: z.number().int().positive().max(mediaLimits.maxRenderTimeoutMs),
  })
  .strict()
  .superRefine((request, context) => {
    for (const field of request.measure_text ?? []) {
      const text = request.parameters[field];
      if (typeof text !== "string" || text.length === 0 || text.length > 20_000) {
        context.addIssue({
          code: "custom",
          message: "Measured fields must reference bounded nonempty string parameters",
          path: ["measure_text"],
        });
      }
    }
    const identitiesByDigest = new Map<string, string>();
    const identitiesByTarget = new Map<string, string>();
    for (const [parameter, grant] of Object.entries(request.resource_grants)) {
      if (grant.task_id !== request.task_id) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Resource grant must be owned by the render task",
          path: ["resource_grants", parameter, "task_id"],
        });
      }
      const identity = renderGrantIdentity(grant);
      if (
        identitiesByDigest.has(grant.digest) &&
        identitiesByDigest.get(grant.digest) !== identity
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Render grant digest must identify one exact reference",
          path: ["resource_grants", parameter, "digest"],
        });
      }
      if (
        identitiesByTarget.has(grant.id) &&
        identitiesByTarget.get(grant.id) !== identity
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Render grant target must identify one exact reference",
          path: ["resource_grants", parameter, "id"],
        });
      }
      identitiesByDigest.set(grant.digest, identity);
      identitiesByTarget.set(grant.id, identity);
    }
  });

function renderGrantIdentity(
  grant: z.infer<typeof renderGrantReferenceSchema>,
): string {
  return "kind" in grant
    ? `artifact:${grant.schema_version}:${grant.task_id}:${grant.id}:${grant.digest}:${grant.kind}`
    : `resource:${grant.schema_version}:${grant.task_id}:${grant.id}:${grant.digest}`;
}

export const renderResultSchema = z
  .object({
    correlation_id: opaqueIdentifier("correlation"),
    diagnostics: z.array(mediaDiagnosticSchema),
    has_alpha: z.boolean(),
    height: positiveInteger,
    png: z.instanceof(ArrayBuffer),
    png_sha256: sha256Schema,
    render_duration_ms: z.number().int().nonnegative(),
    schema_version: z.literal(1),
    task_id: taskIdSchema,
    text_measurements: renderTextMeasurementsSchema.optional(),
    width: positiveInteger,
  })
  .strict()
  .superRefine((result, context) => {
    if (result.width * result.height > mediaLimits.maxCanvasPixels) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Rendered pixels exceed the media-resources canvas limit",
        path: ["width"],
      });
    }
    if (result.png.byteLength > mediaLimits.maxPngBytes) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Rendered PNG exceeds the media-resources byte limit",
        path: ["png"],
      });
    }
    if (result.png.byteLength === 0) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Rendered PNG transfer must not be empty",
        path: ["png"],
      });
    }
    for (const [index, diagnostic] of result.diagnostics.entries()) {
      if (diagnostic.correlation_id !== result.correlation_id) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Diagnostic correlation must match the render result",
          path: ["diagnostics", index, "correlation_id"],
        });
      }
      for (const refField of ["artifact_ref", "resource_ref"] as const) {
        const ref = diagnostic[refField];
        if (ref !== undefined && ref.task_id !== result.task_id) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Diagnostic reference must be owned by the render task",
            path: ["diagnostics", index, refField, "task_id"],
          });
        }
      }
    }
  });

export const renderImageSummarySchema = imageSummarySchema;

export type RenderBundleIdentity = z.infer<typeof renderBundleIdentitySchema>;
export type RenderCanvas = z.infer<typeof renderCanvasSchema>;
export type RenderRequest = z.infer<typeof renderRequestSchema>;
export type RenderResult = z.infer<typeof renderResultSchema>;
