import { z } from "zod";

import { parseLogicalPath, type LogicalPath } from "../resource-policy/path.js";
import {
  assertTemplateData,
  type TemplateParameterSchema,
  validateParameterValue,
} from "./parameters.js";

const sha256 = z.string().regex(/^[a-f0-9]{64}$/u);
const semanticVersion = z.string().regex(
  /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*))*)?$/u,
);
const templateId = z
  .string()
  .regex(/^onepix\.[1-9][0-9]*x[1-9][0-9]*\.[a-z0-9]+(?:-[a-z0-9]+)*$/u);
const logicalPath = z.string().transform((value, context) => {
  try {
    return parseLogicalPath(value);
  } catch (error) {
    context.addIssue({ code: "custom", message: error instanceof Error ? error.message : "Invalid path" });
    return z.NEVER;
  }
});
const supportedMediaTypes = z.enum([
  "audio/mpeg",
  "audio/ogg",
  "audio/wav",
  "font/woff",
  "font/woff2",
  "image/avif",
  "image/jpeg",
  "image/png",
  "image/svg+xml",
  "image/webp",
  "text/css",
  "text/html",
  "video/mp4",
  "video/webm",
]);

const parameterSchema = z
  .object({
    default: z.union([z.boolean(), z.number().finite(), z.string()]).optional(),
    enum: z.array(z.union([z.boolean(), z.number().finite(), z.string()])).nonempty().optional(),
    maximum: z.number().finite().optional(),
    minimum: z.number().finite().optional(),
    type: z.enum(["boolean", "integer", "number", "string"]),
  })
  .strict()
  .superRefine((schema, context) => {
    const descriptor: TemplateParameterSchema = {
      ...(schema.default === undefined ? {} : { default: schema.default }),
      ...(schema.enum === undefined ? {} : { enum: schema.enum }),
      ...(schema.maximum === undefined ? {} : { maximum: schema.maximum }),
      ...(schema.minimum === undefined ? {} : { minimum: schema.minimum }),
      type: schema.type,
    };
    if (schema.minimum !== undefined && schema.maximum !== undefined && schema.minimum > schema.maximum) {
      context.addIssue({ code: "custom", message: "minimum must not exceed maximum", path: ["minimum"] });
    }
    for (const [key, value] of [
      ["default", schema.default],
      ["enum", schema.enum],
    ] as const) {
      if (value === undefined) {
        continue;
      }
      const candidates = Array.isArray(value) ? value : [value];
      for (const candidate of candidates) {
        try {
          validateParameterValue(descriptor, candidate);
        } catch (error) {
          context.addIssue({
            code: "custom",
            message: error instanceof Error ? error.message : "Invalid parameter value",
            path: [key],
          });
        }
      }
    }
  });

const fileRecordSchema = z
  .object({
    license: z.string().min(1),
    mediaType: supportedMediaTypes,
    path: logicalPath,
    sha256,
    size: z.number().int().nonnegative(),
  })
  .strict();
const assetSchema = z.object({ path: logicalPath, role: z.enum(["decoration", "input"]) }).strict();
const fontSchema = z
  .object({
    family: z.string().min(1),
    path: logicalPath,
    style: z.enum(["italic", "normal"]),
    weight: z.number().int().min(1).max(1000),
  })
  .strict();

export const templateBundleManifestV1Schema = z
  .object({
    agentMetadata: z
      .object({
        compatibleInputs: z.array(z.enum(["image", "video"])),
        summary: z.string().min(1),
        tags: z.array(z.string().min(1)),
        visualTraits: z.array(z.string().min(1)),
      })
      .strict(),
    assets: z.array(assetSchema),
    capabilities: z
      .object({
        inputs: z.array(z.enum(["image", "video"])),
        media: z.array(z.enum(["image", "video"])),
      })
      .strict(),
    canvas: z.object({ dpr: z.literal(1), height: z.number().int().positive(), width: z.number().int().positive() }).strict(),
    category: z.enum(["static", "image", "video"]),
    digest: sha256,
    displayName: z.string().min(1),
    entry: logicalPath,
    files: z.array(fileRecordSchema).nonempty(),
    fonts: z.array(fontSchema),
    hidden: z.boolean(),
    id: templateId,
    parameters: z.record(z.string().min(1), parameterSchema),
    schemaVersion: z.literal(1),
    version: semanticVersion,
  })
  .strict();

export interface TemplateFileRecord {
  readonly license: string;
  readonly mediaType: z.infer<typeof supportedMediaTypes>;
  readonly path: LogicalPath;
  readonly sha256: string;
  readonly size: number;
}

export interface TemplateBundleManifestV1 {
  readonly agentMetadata: {
    readonly compatibleInputs: readonly ("image" | "video")[];
    readonly summary: string;
    readonly tags: readonly string[];
    readonly visualTraits: readonly string[];
  };
  readonly assets: readonly { readonly path: LogicalPath; readonly role: "decoration" | "input" }[];
  readonly capabilities: {
    readonly inputs: readonly ("image" | "video")[];
    readonly media: readonly ("image" | "video")[];
  };
  readonly canvas: { readonly dpr: 1; readonly height: number; readonly width: number };
  readonly category: "static" | "image" | "video";
  readonly digest: string;
  readonly displayName: string;
  readonly entry: LogicalPath;
  readonly files: readonly TemplateFileRecord[];
  readonly fonts: readonly {
    readonly family: string;
    readonly path: LogicalPath;
    readonly style: "italic" | "normal";
    readonly weight: number;
  }[];
  readonly hidden: boolean;
  readonly id: string;
  readonly parameters: Readonly<Record<string, TemplateParameterSchema>>;
  readonly schemaVersion: 1;
  readonly version: string;
}

function deepFreeze<T>(value: T, seen = new Set<object>()): T {
  if (value !== null && typeof value === "object" && !seen.has(value)) {
    seen.add(value);
    for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
      if ("value" in descriptor) {
        deepFreeze(descriptor.value, seen);
      }
    }
    Object.freeze(value);
  }
  return value;
}

function validateReferences(manifest: z.infer<typeof templateBundleManifestV1Schema>): void {
  const paths = new Map<string, z.infer<typeof fileRecordSchema>>();
  for (const [index, file] of manifest.files.entries()) {
    const folded = file.path.toLocaleUpperCase("und").toLocaleLowerCase("und");
    if (paths.has(folded)) {
      throw new TypeError(`Duplicate case-folded file path: ${file.path}`);
    }
    paths.set(folded, file);
    if (file.path !== parseLogicalPath(file.path)) {
      throw new TypeError(`Invalid file path at ${index}`);
    }
  }
  const entry = paths.get(manifest.entry.toLocaleUpperCase("und").toLocaleLowerCase("und"));
  if (entry === undefined || entry.path !== manifest.entry || entry.mediaType !== "text/html") {
    throw new TypeError("Entry must reference a declared HTML file");
  }
  for (const asset of manifest.assets) {
    if (!paths.has(asset.path.toLocaleUpperCase("und").toLocaleLowerCase("und"))) {
      throw new TypeError(`Asset path is not declared: ${asset.path}`);
    }
  }
  for (const font of manifest.fonts) {
    const file = paths.get(font.path.toLocaleUpperCase("und").toLocaleLowerCase("und"));
    if (file === undefined || file.path !== font.path || !file.mediaType.startsWith("font/")) {
      throw new TypeError(`Font path must reference a declared local font: ${font.path}`);
    }
  }
}

export function parseTemplateManifest(input: unknown): TemplateBundleManifestV1 {
  assertTemplateData(input);
  const result = templateBundleManifestV1Schema.safeParse(input);
  if (!result.success) {
    throw result.error;
  }
  validateReferences(result.data);
  return deepFreeze(result.data) as TemplateBundleManifestV1;
}
