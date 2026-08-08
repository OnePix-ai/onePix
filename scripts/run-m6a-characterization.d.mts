import type { AssetCharacterizationManifest } from "./m6a/asset-characterization.mjs";
import { runAssetTypescriptCharacterization } from "./m6a/run-asset-typescript.mjs";

type TypescriptResult = Awaited<ReturnType<typeof runAssetTypescriptCharacterization>>;

export function runM6ACharacterization(options?: {
  readonly mode?: "check" | "write";
  readonly mapTypescriptResult?: (value: TypescriptResult) => TypescriptResult;
}): Promise<AssetCharacterizationManifest>;
