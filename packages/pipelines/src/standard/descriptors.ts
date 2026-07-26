import {
  capabilitySelectionSchema,
  standardSafeJsonRecordSchema,
  standardSafeJsonValueSchema,
} from "@onepix/application";
import { templateBundleRefSchema } from "@onepix/domain";
import { adapterIdentitySchema } from "@onepix/model-ports";
import { z } from "zod";

export const standardRegistryIdentitySchema = z.string()
  .max(256)
  .regex(
    /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u,
    "Expected a registry identity",
  );

export const standardTemplateDescriptorSchema = z.object({
  bundle: templateBundleRefSchema,
  canvas: z.object({
    height: z.number().int().positive(),
    width: z.number().int().positive(),
  }).strict(),
  category: z.enum(["static", "image", "video"]),
  compatible_resource_fields: z.array(standardRegistryIdentitySchema),
  default_parameters: standardSafeJsonRecordSchema,
  frame_template: standardRegistryIdentitySchema,
  media_workflow: standardRegistryIdentitySchema.nullable(),
  visual_prompt_prefix: z.string().max(2_000),
}).strict().superRefine((value, context) => {
  const safe = standardSafeJsonValueSchema.safeParse(value);
  if (!safe.success) {
    for (const issue of safe.error.issues) {
      context.addIssue({
        code: "custom",
        message: "Template descriptor must contain only Standard-safe JSON",
        path: issue.path,
      });
    }
  }
  if (value.category === "static" && value.media_workflow !== null) {
    context.addIssue({
      code: "custom",
      message: "Static templates cannot have a media workflow",
      path: ["media_workflow"],
    });
  }
  if (value.category !== "static" && value.media_workflow === null) {
    context.addIssue({
      code: "custom",
      message: "Visual templates require a media workflow",
      path: ["media_workflow"],
    });
  }
});

export const standardCapabilityDescriptorSchema = z.object({
  adapter: adapterIdentitySchema,
  execution: z.enum(["direct", "workflow"]),
  media_kind: z.enum(["audio", "image", "video"]),
  registry_identity: standardRegistryIdentitySchema.nullable(),
  runninghub_eligible: z.boolean(),
  selection: capabilitySelectionSchema.nullable(),
  supports_cancel: z.boolean(),
}).strict().superRefine((value, context) => {
  const safe = standardSafeJsonValueSchema.safeParse(value);
  if (!safe.success) {
    for (const issue of safe.error.issues) {
      context.addIssue({
        code: "custom",
        message: "Capability descriptor must contain only Standard-safe JSON",
        path: issue.path,
      });
    }
  }
  if (value.execution === "direct") {
    if (value.registry_identity !== null) {
      context.addIssue({
        code: "custom",
        message: "Direct capabilities cannot expose a workflow registry identity",
        path: ["registry_identity"],
      });
    }
    if (value.runninghub_eligible || value.supports_cancel) {
      context.addIssue({
        code: "custom",
        message: "Direct capabilities cannot use workflow execution features",
        path: ["execution"],
      });
    }
  } else if (value.registry_identity === null) {
    context.addIssue({
      code: "custom",
      message: "Workflow capabilities require a registry identity",
      path: ["registry_identity"],
    });
  }
  if (
    value.selection?.workflow_id !== undefined &&
    value.selection.workflow_id !== value.registry_identity
  ) {
    context.addIssue({
      code: "custom",
      message: "Capability selection must match the resolved registry identity",
      path: ["selection", "workflow_id"],
    });
  }
});

export type StandardCapabilityDescriptor =
  z.output<typeof standardCapabilityDescriptorSchema>;
export type StandardTemplateDescriptor =
  z.output<typeof standardTemplateDescriptorSchema>;

export function parseStandardCapabilityDescriptor(
  value: unknown,
): StandardCapabilityDescriptor {
  return standardCapabilityDescriptorSchema.parse(value);
}

export function parseStandardTemplateDescriptor(
  value: unknown,
): StandardTemplateDescriptor {
  return standardTemplateDescriptorSchema.parse(value);
}
