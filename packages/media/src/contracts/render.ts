import { z } from "zod";

import {
  contractVersionSchema,
  resourceRefSchema,
  sha256Schema,
  taskIdSchema,
} from "@onepix/domain";

import { m3DiagnosticSchema } from "./diagnostic.js";
import { imageSummarySchema } from "./image.js";
import { m3Limits } from "./policy.js";

const opaqueIdentifier = (prefix: string) =>
  z.string().regex(new RegExp(`^${prefix}_[a-z0-9]{26}$`, "u"));
const positiveInteger = z.number().int().positive();

export const renderBundleIdentitySchema = z
  .object({
    digest: sha256Schema,
    id: opaqueIdentifier("bundle"),
    version: contractVersionSchema,
  })
  .strict();

export const renderCanvasSchema = z
  .object({
    height: positiveInteger,
    width: positiveInteger,
  })
  .strict()
  .superRefine((canvas, context) => {
    if (canvas.width * canvas.height > m3Limits.maxCanvasPixels) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Canvas pixels exceed the M3 canvas limit",
        path: ["width"],
      });
    }
  });

export const renderRequestSchema = z
  .object({
    bundle: renderBundleIdentitySchema,
    correlation_id: opaqueIdentifier("correlation"),
    expected_canvas: renderCanvasSchema,
    max_png_bytes: z.number().int().positive().max(m3Limits.maxPngBytes),
    parameters: z.record(z.string(), z.json()),
    purpose: z.enum(["frame", "preview"]),
    request_id: opaqueIdentifier("render"),
    resource_grants: z.record(z.string(), resourceRefSchema),
    schema_version: z.literal(1),
    task_id: taskIdSchema,
    timeout_ms: z.number().int().positive().max(m3Limits.renderTimeoutMs),
  })
  .strict()
  .superRefine((request, context) => {
    for (const [parameter, resource] of Object.entries(request.resource_grants)) {
      if (resource.task_id !== request.task_id) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Resource grant must be owned by the render task",
          path: ["resource_grants", parameter, "task_id"],
        });
      }
    }
  });

export const renderResultSchema = z
  .object({
    correlation_id: opaqueIdentifier("correlation"),
    diagnostics: z.array(m3DiagnosticSchema),
    has_alpha: z.boolean(),
    height: positiveInteger,
    png: z.instanceof(ArrayBuffer),
    png_sha256: sha256Schema,
    render_duration_ms: z.number().int().nonnegative(),
    schema_version: z.literal(1),
    task_id: taskIdSchema,
    width: positiveInteger,
  })
  .strict()
  .superRefine((result, context) => {
    if (result.width * result.height > m3Limits.maxCanvasPixels) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Rendered pixels exceed the M3 canvas limit",
        path: ["width"],
      });
    }
    if (result.png.byteLength > m3Limits.maxPngBytes) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Rendered PNG exceeds the M3 byte limit",
        path: ["png"],
      });
    }
  });

export const renderImageSummarySchema = imageSummarySchema;

export type RenderBundleIdentity = z.infer<typeof renderBundleIdentitySchema>;
export type RenderCanvas = z.infer<typeof renderCanvasSchema>;
export type RenderRequest = z.infer<typeof renderRequestSchema>;
export type RenderResult = z.infer<typeof renderResultSchema>;
