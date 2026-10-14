import type { NormalizedSupplyChainComponent } from "./supply-chain-policy.mjs";
import type { CanvasOptionalMetadataInput } from "./canvas-optional-metadata.mjs";

export interface SupplyChainArtifacts {
  readonly components: readonly NormalizedSupplyChainComponent[];
  readonly notices_bytes: string;
  readonly sbom: {
    readonly bomFormat: "CycloneDX";
    readonly components: readonly ({
      readonly "bom-ref": string;
    } & Record<string, unknown>)[];
    readonly specVersion: "1.6";
    readonly version: 1;
  };
  readonly sbom_bytes: string;
}

export function generateSupplyChainArtifacts(
  repositoryRoot: string,
): Promise<SupplyChainArtifacts>;

export function readInstalledCanvasOptionalMetadata(
  repositoryRoot: string,
  lockfile: CanvasOptionalMetadataInput["lockfile"],
): Promise<Map<string, {
  manifest: Record<string, unknown>;
  packageRoot: string;
}>>;

export function runSupplyChain(input: {
  readonly acceptReviewedOutput?: boolean;
  readonly mode: "check" | "update";
  readonly repositoryRoot: string;
}): Promise<SupplyChainArtifacts>;

export function reviewedLicenseOverrides(
  repositoryRoot: string,
  metadata: ReadonlyMap<string, { manifest: Record<string, unknown>; packageRoot: string }>,
): Promise<Map<string, string>>;
