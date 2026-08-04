import { createHash } from "node:crypto";

import { z } from "zod";

const stableVersionPattern = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;
const rcVersionPattern = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)-rc\.[1-9]\d*$/u;

export const candidateShaSchema = z.string().regex(/^[a-f0-9]{40}$/u);
export const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
export const releaseChannelSchema = z.enum(["rc", "stable"]);
export const releaseVersionSchema = z.string().refine(
  (version) => stableVersionPattern.test(version) || rcVersionPattern.test(version),
  "Release version must be a stable SemVer or an rc prerelease",
);

export type ReleaseChannel = z.infer<typeof releaseChannelSchema>;

export function releaseVersionMatchesChannel(
  version: string,
  channel: ReleaseChannel,
): boolean {
  return channel === "rc"
    ? rcVersionPattern.test(version)
    : stableVersionPattern.test(version);
}

export const releaseCandidateManifestV1Schema = z.object({
  candidate_sha: candidateShaSchema,
  channel: releaseChannelSchema,
  created_at: z.iso.datetime({ offset: true }),
  schema_version: z.literal(1),
  version: releaseVersionSchema,
}).strict().superRefine((manifest, context) => {
  if (!releaseVersionMatchesChannel(manifest.version, manifest.channel)) {
    context.addIssue({
      code: "custom",
      message: `Release version does not belong to the ${manifest.channel} channel`,
      path: ["version"],
    });
  }
});

export type ReleaseCandidateManifestV1 = z.infer<
  typeof releaseCandidateManifestV1Schema
>;

export function releaseCandidateIdentity(
  input: ReleaseCandidateManifestV1,
): string {
  const manifest = releaseCandidateManifestV1Schema.parse(input);
  const identity = JSON.stringify({
    schema_version: manifest.schema_version,
    candidate_sha: manifest.candidate_sha,
    channel: manifest.channel,
    version: manifest.version,
  });
  return createHash("sha256").update(identity).digest("hex");
}
