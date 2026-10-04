import { z } from "zod";

import {
  candidateShaSchema,
  releaseChannelSchema,
  releaseVersionMatchesChannel,
  releaseVersionSchema,
  sha256Schema,
} from "./identity.js";

export const releaseRuntimeTargetSchema = z.enum([
  "darwin-x64",
  "darwin-arm64",
  "win32-x64",
  "linux-x64",
]);

const publicIdentitySchema = z.string().trim().min(1).max(512).refine(
  (value) => !/[\u0000-\u001f\u007f]/u.test(value),
  "Public certificate identity contains unsafe text",
);

export const signatureObservationV1Schema = z.discriminatedUnion("state", [
  z.object({
    schema_version: z.literal(1),
    state: z.literal("unsigned_local"),
  }).strict(),
  z.object({
    schema_version: z.literal(1),
    state: z.literal("trusted_deferred"),
  }).strict(),
  z.object({
    authority: z.enum([
      "apple_developer_id",
      "linux_package_digest",
      "windows_authenticode",
    ]),
    identity: publicIdentitySchema,
    schema_version: z.literal(1),
    state: z.literal("verified"),
  }).strict(),
]);

const artifactPathSchema = z.string().min(1).max(512)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/u)
  .superRefine((path, context) => {
    const segments = path.split("/");
    if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
      context.addIssue({
        code: "custom",
        message: "Artifact path must remain inside the release root",
      });
    }
  });

export const releaseArtifactV1Schema = z.object({
  bytes: z.number().int().safe().nonnegative(),
  path: artifactPathSchema,
  sha256: sha256Schema,
  signature: signatureObservationV1Schema,
}).strict();

export const releaseArtifactManifestV1Schema = z.object({
  artifacts: z.array(releaseArtifactV1Schema).min(1),
  candidate_sha: candidateShaSchema,
  channel: releaseChannelSchema,
  inventory_sha256: sha256Schema,
  runtime_target: releaseRuntimeTargetSchema,
  schema_version: z.literal(1),
  update_metadata_sha256: sha256Schema,
  version: releaseVersionSchema,
}).strict().superRefine((manifest, context) => {
  if (!releaseVersionMatchesChannel(manifest.version, manifest.channel)) {
    context.addIssue({
      code: "custom",
      message: `Release version does not belong to the ${manifest.channel} channel`,
      path: ["version"],
    });
  }

  for (let index = 1; index < manifest.artifacts.length; index += 1) {
    const previous = manifest.artifacts[index - 1]!;
    const current = manifest.artifacts[index]!;
    if (previous.path >= current.path) {
      context.addIssue({
        code: "custom",
        message: previous.path === current.path
          ? "Artifact paths must be unique"
          : "Artifacts must be sorted by path",
        path: ["artifacts", index, "path"],
      });
    }
  }
});

export type ReleaseRuntimeTarget = z.infer<typeof releaseRuntimeTargetSchema>;
export type SignatureObservationV1 = z.infer<
  typeof signatureObservationV1Schema
>;
export type ReleaseArtifactV1 = z.infer<typeof releaseArtifactV1Schema>;
export type ReleaseArtifactManifestV1 = z.infer<
  typeof releaseArtifactManifestV1Schema
>;
