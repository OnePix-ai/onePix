import { posix as posixPath, win32 as windowsPath } from "node:path";

import { z } from "zod";

export const NATIVE_FS_GUARD_PROTOCOL_VERSION = "1.0" as const;
export const NATIVE_FS_GUARD_MANIFEST_RELATIVE_PATH =
  "native/onepix-fs-guard/manifest.json" as const;

export const nativeFsGuardRuntimeTargetSchema = z.enum([
  "darwin-x64",
  "darwin-arm64",
  "win32-x64",
  "linux-x64",
]);

export type NativeFsGuardRuntimeTarget = z.infer<
  typeof nativeFsGuardRuntimeTargetSchema
>;

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const relativePackagedPathSchema = z.string().min(1).max(4_096).refine((value) => {
  if (
    value.includes("\\") ||
    value.includes("\0") ||
    posixPath.isAbsolute(value) ||
    windowsPath.isAbsolute(value)
  ) {
    return false;
  }
  const segments = value.split("/");
  return segments.every((segment) =>
    segment.length > 0 && segment !== "." && segment !== ".."
  );
});

const targetRecordSchema = z.strictObject({
  binary_version: z.string().regex(/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/u),
  byte_size: z.number().int().safe().positive(),
  path: relativePackagedPathSchema,
  protocol_version: z.literal(NATIVE_FS_GUARD_PROTOCOL_VERSION),
  sha256: sha256Schema,
  target: nativeFsGuardRuntimeTargetSchema,
});

const manifestSchema = z.strictObject({
  schema_version: z.literal(1),
  targets: z.array(targetRecordSchema).min(1).max(4),
}).superRefine((value, context) => {
  const targets = new Set<NativeFsGuardRuntimeTarget>();
  for (const record of value.targets) {
    if (targets.has(record.target)) {
      context.addIssue({
        code: "custom",
        message: "duplicate native target",
        path: ["targets"],
      });
    }
    targets.add(record.target);
  }
});

export type NativeFsGuardManifest = Readonly<{
  schema_version: 1;
  targets: readonly NativeFsGuardTargetRecord[];
}>;

export type NativeFsGuardTargetRecord = Readonly<z.infer<typeof targetRecordSchema>>;

export function parseNativeFsGuardManifest(value: unknown): NativeFsGuardManifest {
  try {
    const parsed = manifestSchema.parse(value);
    return Object.freeze({
      schema_version: 1,
      targets: Object.freeze(parsed.targets.map((record) => Object.freeze({ ...record }))),
    });
  } catch {
    throw manifestFailure();
  }
}

export function nativeFsGuardManifestFailure(): Error {
  return manifestFailure();
}

function manifestFailure(): Error {
  return new Error("Native filesystem guard unavailable");
}
