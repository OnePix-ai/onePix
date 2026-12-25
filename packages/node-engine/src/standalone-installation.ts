import { isAbsolute, normalize } from "node:path";
import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";
import { z } from "zod";

// Shared by video production and local dictation, which should never have
// to load the media or provider stack just to validate a host descriptor.
export const absolute = z.string().min(1).max(4096).refine(value =>
  isAbsolute(value) && normalize(value) === value && !value.includes("\0"));
export const standaloneInstallationSchema = z.object({
  schema_version: z.literal(1),
  onePixRoot: absolute.refine(value => value.endsWith("/.onepix") || value.endsWith("\\.onepix")),
  resourcesRoot: absolute,
  nativeFsGuardResourcesRoot: absolute,
  repositoryRoot: absolute,
  documentRuntimeRoot: absolute,
  executionMode: z.enum(["development", "packaged"]),
}).strict();
export type StandaloneInstallation = z.infer<typeof standaloneInstallationSchema>;

export function parseStandaloneInstallation(text: string) {
  return standaloneInstallationSchema.parse(parseWithoutDuplicateKeys(text, false));
}
