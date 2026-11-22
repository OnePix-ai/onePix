import { z } from "zod";

const stableVersionPattern =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;
const rcVersionPattern =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)-rc\.[1-9]\d*$/u;

const updateReleaseVersionSchema = z.string().max(128).refine(
  (version) =>
    stableVersionPattern.test(version) || rcVersionPattern.test(version),
  "Update version must be a stable SemVer or an rc prerelease",
);

export const updateErrorCodeSchema = z.enum([
  "NETWORK",
  "INTEGRITY",
  "SIGNATURE",
  "CHANNEL",
  "STATE",
  "UNAVAILABLE",
]);

const commonStatus = {
  current_version: updateReleaseVersionSchema,
  schema_version: z.literal(1),
};
export const updateReleaseMetadataSchema = z.object({
  automatic_download: z.literal(true).optional(),
  manual_install: z.literal(true).optional(),
  published_at: z.iso.datetime().optional(),
  notes: z.string().max(16_384).optional(),
}).strict();

const versionedStatus = {
  release: updateReleaseMetadataSchema.optional(),
  ...commonStatus,
  version: updateReleaseVersionSchema,
};
const actionableStatus = {
  ...versionedStatus,
  reminder: z.literal(true).optional(),
};

export const updateStatusV1Schema = z.discriminatedUnion("state", [
  z.object({ ...commonStatus, state: z.literal("idle") }).strict(),
  z.object({ ...commonStatus, state: z.literal("checking") }).strict(),
  z.object({ ...commonStatus, state: z.literal("not_available") }).strict(),
  z.object({ ...actionableStatus, state: z.literal("available") }).strict(),
  z.object({
    ...versionedStatus,
    percent: z.number().finite().min(0).max(100),
    state: z.literal("downloading"),
  }).strict(),
  z.object({ ...actionableStatus, state: z.literal("ready") }).strict(),
  z.object({
    ...actionableStatus,
    reason: z.literal("active_tasks"),
    state: z.literal("deferred"),
  }).strict(),
  z.object({
    ...commonStatus,
    code: updateErrorCodeSchema,
    retryable: z.boolean(),
    state: z.literal("error"),
  }).strict(),
]);

export type UpdateErrorCode = z.infer<typeof updateErrorCodeSchema>;
export type UpdateReleaseMetadata = z.infer<typeof updateReleaseMetadataSchema>;
export type UpdateStatusV1 = z.infer<typeof updateStatusV1Schema>;
