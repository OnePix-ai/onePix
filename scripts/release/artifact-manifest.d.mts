import type {
  ReleaseArtifactManifestV1,
  ReleaseRuntimeTarget,
  SignatureObservationV1,
} from "@onepix/release/artifact";
import type { ReleaseCandidateManifestV1 } from "@onepix/release/identity";

export function createReleaseArtifactManifest(input: {
  readonly artifactPaths: readonly string[];
  readonly candidateManifest: ReleaseCandidateManifestV1;
  readonly inventorySha256: string;
  readonly releaseRoot: string;
  readonly runtimeTarget: ReleaseRuntimeTarget;
  readonly signatures: Readonly<Record<string, SignatureObservationV1>>;
  readonly updateMetadataPaths: readonly string[];
}): Promise<ReleaseArtifactManifestV1>;

export function writeReleaseArtifactManifest(
  path: string,
  manifest: ReleaseArtifactManifestV1,
): Promise<void>;
