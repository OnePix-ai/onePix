import type { AssetCharacterizationManifest } from "./quality/asset-pipeline/asset-characterization.mjs";
import { runAssetTypescriptCharacterization } from "./quality/asset-pipeline/run-asset-typescript.mjs";

type TypescriptResult = Awaited<ReturnType<typeof runAssetTypescriptCharacterization>>;

export function runAssetPipelineCharacterization(options?: {
  readonly mode?: "check" | "write";
  readonly mapTypescriptResult?: (value: TypescriptResult) => TypescriptResult;
}): Promise<AssetCharacterizationManifest>;
