import {directVideoConfigurationSchema, imageGenerationConstraintsSchema} from "@onepix/model-ports";
import {workflowReferenceInputsSchema} from "@onepix/model-ports";
import {speechConfigurationSchema} from "@onepix/model-ports";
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

const standardCapabilitySelectionSchema = capabilitySelectionSchema.extend({
  workflow_id: standardRegistryIdentitySchema.optional(),
}).strict();

const standardDirectCapabilityDescriptorSchema = z.object({
  image_configuration:imageGenerationConstraintsSchema.optional(),
  direct_video:directVideoConfigurationSchema.optional(),
  speech_configuration:speechConfigurationSchema.optional(),
  input_roles:z.array(z.enum(["reference_image","first_frame","middle_frame","last_frame","reference_audio","first_clip","reference_video","driving_audio","driving_audio_left","driving_audio_right"])).max(16).optional(),
  adapter: adapterIdentitySchema,
  execution: z.literal("direct"),
  media_kind: z.enum(["audio", "image", "video"]),
  registry_identity: z.null(),
  runninghub_eligible: z.literal(false),
  selection: standardCapabilitySelectionSchema.nullable(),
  supports_cancel: z.literal(false),
}).strict();

const standardWorkflowCapabilityDescriptorSchema = z.object({
  speech_configuration:speechConfigurationSchema.optional(),
  input_roles:z.array(z.enum(["reference_image","first_frame","last_frame","reference_audio","first_clip","reference_video","driving_audio","driving_audio_left","driving_audio_right"])).max(16).optional(),
  adapter: adapterIdentitySchema,
  reference_inputs:workflowReferenceInputsSchema.optional(),
  execution: z.literal("workflow"),
  media_kind: z.enum(["audio", "image", "video"]),
  registry_identity: standardRegistryIdentitySchema,
  runninghub_eligible: z.boolean(),
  selection: standardCapabilitySelectionSchema.extend({
    workflow_id: standardRegistryIdentitySchema,
  }).strict(),
  supports_cancel: z.boolean(),
}).strict();

export const standardCapabilityDescriptorSchema = z.discriminatedUnion(
  "execution",
  [
    standardDirectCapabilityDescriptorSchema,
    standardWorkflowCapabilityDescriptorSchema,
  ],
).superRefine((value, context) => {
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
    if (value.selection?.workflow_id !== undefined) {
      context.addIssue({
        code: "custom",
        message: "Direct capabilities cannot select a workflow",
        path: ["selection", "workflow_id"],
      });
    }
    return;
  }
  if (value.selection.workflow_id !== value.registry_identity) {
    context.addIssue({
      code: "custom",
      message: "Capability selection must match the resolved registry identity",
      path: ["selection", "workflow_id"],
    });
  }
  if (value.runninghub_eligible && value.adapter.id !== "runninghub") {
    context.addIssue({
      code: "custom",
      message: "Only RunningHub workflows are eligible for RunningHub concurrency",
      path: ["runninghub_eligible"],
    });
  }
});

export const standardCapabilityResolveRequestSchema = z.object({
  media_kind: z.enum(["audio", "image", "video"]),
  registry_identity: standardRegistryIdentitySchema.nullable(),
  selection: standardCapabilitySelectionSchema.nullable(),
}).strict().superRefine((value, context) => {
  const safe = standardSafeJsonValueSchema.safeParse(value);
  if (!safe.success) {
    for (const issue of safe.error.issues) {
      context.addIssue({
        code: "custom",
        message: "Capability resolve request must contain only Standard-safe JSON",
        path: issue.path,
      });
    }
  }
  if (
    value.selection?.workflow_id !== undefined &&
    value.selection.workflow_id !== value.registry_identity
  ) {
    context.addIssue({
      code: "custom",
      message: "Capability resolve selection must match the registry identity",
      path: ["selection", "workflow_id"],
    });
  }
});

const standardCapabilityResolutionSchema = z.object({
  descriptor: standardCapabilityDescriptorSchema,
  request: standardCapabilityResolveRequestSchema,
}).strict().superRefine(({ descriptor, request }, context) => {
  if (descriptor.media_kind !== request.media_kind) {
    context.addIssue({
      code: "custom",
      message: "Resolved capability media kind must match the request",
      path: ["descriptor", "media_kind"],
    });
  }

  if (request.registry_identity !== null) {
    if (descriptor.execution !== "workflow") {
      context.addIssue({
        code: "custom",
        message: "Registry capability requests must resolve to a workflow",
        path: ["descriptor", "execution"],
      });
    } else if (descriptor.registry_identity !== request.registry_identity) {
      context.addIssue({
        code: "custom",
        message: "Resolved workflow registry identity must match the request",
        path: ["descriptor", "registry_identity"],
      });
    }
  } else if (descriptor.execution !== "direct") {
    context.addIssue({
      code: "custom",
      message: "Requests without a registry identity must resolve directly",
      path: ["descriptor", "execution"],
    });
  }

  if (request.selection !== null) {
    if (descriptor.selection === null) {
      context.addIssue({
        code: "custom",
        message: "Resolved capability selection must match the request",
        path: ["descriptor", "selection"],
      });
    } else {
      if (descriptor.selection.provider_id !== request.selection.provider_id) {
        context.addIssue({
          code: "custom",
          message: "Resolved capability provider must match the request",
          path: ["descriptor", "selection", "provider_id"],
        });
      }
      if (descriptor.selection.profile_id !== request.selection.profile_id) {
        context.addIssue({
          code: "custom",
          message: "Resolved capability profile must match the request",
          path: ["descriptor", "selection", "profile_id"],
        });
      }
      if (descriptor.selection.model_id !== request.selection.model_id) {
        context.addIssue({
          code: "custom",
          message: "Resolved capability model must match the request",
          path: ["descriptor", "selection", "model_id"],
        });
      }
      if (
        request.selection.workflow_id !== undefined &&
        descriptor.selection.workflow_id !== request.selection.workflow_id
      ) {
        context.addIssue({
          code: "custom",
          message: "Resolved capability workflow must match the request selection",
          path: ["descriptor", "selection", "workflow_id"],
        });
      }
    }
  } else if (
    request.registry_identity === null &&
    descriptor.selection !== null
  ) {
    context.addIssue({
      code: "custom",
      message: "Unselected direct resolution must remain local",
      path: ["descriptor", "selection"],
    });
  }
});

export type StandardCapabilityDescriptor =
  z.output<typeof standardCapabilityDescriptorSchema>;
export type StandardCapabilityResolveRequest =
  z.output<typeof standardCapabilityResolveRequestSchema>;
export type StandardTemplateDescriptor =
  z.output<typeof standardTemplateDescriptorSchema>;

export function parseStandardCapabilityDescriptor(
  value: unknown,
): StandardCapabilityDescriptor {
  return standardCapabilityDescriptorSchema.parse(value);
}

export function parseStandardCapabilityResolution(
  requestValue: unknown,
  descriptorValue: unknown,
): StandardCapabilityDescriptor {
  return standardCapabilityResolutionSchema.parse({
    descriptor: descriptorValue,
    request: requestValue,
  }).descriptor;
}

export function parseStandardCapabilityResolveRequest(
  value: unknown,
): StandardCapabilityResolveRequest {
  return standardCapabilityResolveRequestSchema.parse(value);
}

export function parseStandardTemplateDescriptor(
  value: unknown,
): StandardTemplateDescriptor {
  return standardTemplateDescriptorSchema.parse(value);
}
