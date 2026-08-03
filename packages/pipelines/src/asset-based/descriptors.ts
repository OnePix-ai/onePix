import {
  standardSafeJsonRecordSchema,
  standardSafeJsonValueSchema,
} from "@onepix/application";
import { templateBundleRefSchema } from "@onepix/domain";
import { z } from "zod";

const registryIdentitySchema = z.string().max(256).regex(
  /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u,
  "Expected a registry identity",
);

export const assetBasedTemplateDescriptorSchema = z.object({
  bundle: templateBundleRefSchema,
  canvas: z.object({
    height: z.number().int().positive(),
    width: z.number().int().positive(),
  }).strict(),
  compatible_resource_fields: z.array(registryIdentitySchema),
  default_parameters: standardSafeJsonRecordSchema,
  frame_template: registryIdentitySchema,
}).strict().superRefine((value, context) => {
  const safe = standardSafeJsonValueSchema.safeParse(value);
  if (!safe.success) {
    for (const issue of safe.error.issues) {
      context.addIssue({
        code: "custom",
        message: "AssetBased template descriptor must contain safe JSON",
        path: issue.path,
      });
    }
  }
});

export type AssetBasedTemplateDescriptor =
  z.output<typeof assetBasedTemplateDescriptorSchema>;

export function parseAssetBasedTemplateDescriptor(
  value: unknown,
): AssetBasedTemplateDescriptor {
  return assetBasedTemplateDescriptorSchema.parse(value);
}
