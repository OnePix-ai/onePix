import type { NormalizedSupplyChainComponent } from "./supply-chain-policy.mjs";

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

export function runSupplyChain(input: {
  readonly acceptReviewedOutput?: boolean;
  readonly mode: "check" | "update";
  readonly repositoryRoot: string;
}): Promise<SupplyChainArtifacts>;
