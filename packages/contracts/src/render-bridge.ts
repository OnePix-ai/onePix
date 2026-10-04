import { z } from "zod";

import {
  mediaLimits,
  renderBundleIdentitySchema,
  renderCanvasSchema,
  renderRequestSchema,
  renderResultSchema,
  renderTextFieldsSchema,
} from "@onepix/media";
import {
  previewRefSchema,
  resourceRefSchema,
  sha256Schema,
  taskIdSchema,
} from "@onepix/domain";

import { ipcErrorSchema } from "./ipc.js";

export const renderRequestIdSchema = z
  .string()
  .regex(/^render_[a-z0-9]{26}$/u);
export const renderCorrelationIdSchema = z
  .string()
  .regex(/^correlation_[a-z0-9]{26}$/u);

const contentTargetSchema = z
  .string()
  .regex(/^(?:art|preview|res)_[a-z0-9]{26}$/u);

const renderGrantContentFields = {
  digest: sha256Schema,
  media_type: z.string().regex(/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/u),
  target: contentTargetSchema,
};

export const renderGrantContentSchema = z
  .object({
    ...renderGrantContentFields,
    size: z.number().int().nonnegative().max(mediaLimits.downloadBytes),
  })
  .strict();

export const renderMediaGrantContentSchema = renderGrantContentSchema;

export const renderResourceGrantContentSchema = z
  .object({
    ...renderGrantContentFields,
    size: z.number().int().nonnegative().max(mediaLimits.templateAssetBytes),
  })
  .strict();

export const renderGrantScopeSchema = z
  .object({
    bundle: renderBundleIdentitySchema,
    media: z.array(renderMediaGrantContentSchema),
    purpose: z.enum(["frame", "preview"]),
    resources: z.array(renderResourceGrantContentSchema),
    task_id: taskIdSchema,
  })
  .strict()
  .superRefine((scope, context) => {
    const digests = new Set<string>();
    const targets = new Set<string>();
    for (const [group, contents] of [
      ["media", scope.media],
      ["resources", scope.resources],
    ] as const) {
      for (const [index, content] of contents.entries()) {
        if (digests.has(content.digest)) {
          context.addIssue({
            code: "custom",
            message: "Render grant content digest must be unique",
            path: [group, index, "digest"],
          });
        }
        if (targets.has(content.target)) {
          context.addIssue({
            code: "custom",
            message: "Render grant content target must be unique",
            path: [group, index, "target"],
          });
        }
        digests.add(content.digest);
        targets.add(content.target);
      }
    }
    const mediaBytes = totalContentBytes(scope.media);
    const resourceBytes = totalContentBytes(scope.resources);
    if (resourceBytes > mediaLimits.templateBundleBytes) {
      context.addIssue({
        code: "custom",
        message: "Render resource grants exceed the bundle byte budget",
        path: ["resources"],
      });
    }
    if (
      mediaBytes > mediaLimits.downloadBytes ||
      mediaBytes > mediaLimits.downloadBytes - resourceBytes
    ) {
      context.addIssue({
        code: "custom",
        message: "Render content grants exceed the download byte budget",
        path: ["media"],
      });
    }
  });

export const previewCreateInputSchema = z
  .object({
    bundle: renderBundleIdentitySchema,
    expected_canvas: renderCanvasSchema,
    parameters: z.record(z.string(), z.json()),
    measure_text: renderTextFieldsSchema.optional(),
    resource_grants: z.record(z.string(), resourceRefSchema),
    task_id: taskIdSchema,
  })
  .strict();

export const renderBridgeCompletedSchema = z
  .object({
    request_id: renderRequestIdSchema,
    result: renderResultSchema,
    schema_version: z.literal(1),
    type: z.literal("render.completed"),
  })
  .strict();

export const renderBridgeFailedSchema = z
  .object({
    correlation_id: renderCorrelationIdSchema,
    error: ipcErrorSchema,
    request_id: renderRequestIdSchema,
    schema_version: z.literal(1),
    task_id: taskIdSchema,
    type: z.literal("render.failed"),
  })
  .strict();

export const renderBridgeTerminalSchema = z.discriminatedUnion("type", [
  renderBridgeCompletedSchema,
  renderBridgeFailedSchema,
]);

export const renderRequestedPayloadSchema = z
  .object({
    grant_scope: renderGrantScopeSchema,
    request: renderRequestSchema,
  })
  .strict()
  .superRefine(({ grant_scope: scope, request }, context) => {
    if (
      scope.bundle.id !== request.bundle.id ||
      scope.bundle.version !== request.bundle.version ||
      scope.bundle.digest !== request.bundle.digest
    ) {
      context.addIssue({
        code: "custom",
        message: "Render grant bundle must match the request",
        path: ["grant_scope", "bundle"],
      });
    }
    if (
      scope.task_id !== request.task_id ||
      scope.purpose !== request.purpose
    ) {
      context.addIssue({
        code: "custom",
        message: "Render grant ownership must match the request",
        path: ["grant_scope"],
      });
    }
    const requested = new Map(
      Object.values(request.resource_grants).map((reference) => [
        renderGrantReferenceIdentity(reference),
        reference,
      ]),
    );
    const granted = [
      ...scope.media.map((content) => ({ content, group: "media" as const })),
      ...scope.resources.map((content) => ({ content, group: "resources" as const })),
    ];
    let exact = requested.size === granted.length;
    for (const reference of requested.values()) {
      const matches = granted.filter(({ content }) =>
        content.target === reference.id && content.digest === reference.digest
      );
      if (matches.length !== 1) {
        exact = false;
        continue;
      }
      const match = matches[0]!;
      if ("kind" in reference) {
        if (match.group !== "media") {
          context.addIssue({
            code: "custom",
            message: "Artifact render grants must use the media group",
            path: ["grant_scope", match.group],
          });
          exact = false;
        } else if (!match.content.media_type.startsWith(`${reference.kind}/`)) {
          context.addIssue({
            code: "custom",
            message: "Artifact render grant media type must match its kind",
            path: ["grant_scope", "media", "media_type"],
          });
          exact = false;
        }
      }
    }
    if (!exact) {
      context.addIssue({
        code: "custom",
        message: "Render grant content must exactly match the request",
        path: ["grant_scope"],
      });
    }
  });

function renderGrantReferenceIdentity(
  reference: RenderRequestedPayload["request"]["resource_grants"][string],
): string {
  return "kind" in reference
    ? `artifact:${reference.schema_version}:${reference.task_id}:${reference.id}:${reference.digest}:${reference.kind}`
    : `resource:${reference.schema_version}:${reference.task_id}:${reference.id}:${reference.digest}`;
}

export const previewCompletedPayloadSchema = z
  .object({
    preview: previewRefSchema,
  })
  .strict();

export type PreviewCreateInput = z.infer<typeof previewCreateInputSchema>;
export type RenderBridgeTerminal = z.infer<typeof renderBridgeTerminalSchema>;
export type RenderGrantContent = z.infer<typeof renderGrantContentSchema>;
export type RenderGrantReference = RenderRequestedPayload["request"]["resource_grants"][string];
export type RenderGrantScope = z.infer<typeof renderGrantScopeSchema>;
export type RenderRequestedPayload = z.infer<typeof renderRequestedPayloadSchema>;

function totalContentBytes(
  contents: readonly { readonly size: number }[],
): number {
  let total = 0;
  for (const content of contents) {
    total += content.size;
    if (!Number.isSafeInteger(total)) {
      return Number.POSITIVE_INFINITY;
    }
  }
  return total;
}
