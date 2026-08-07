import { assetBasedContextSchema, type AssetBasedContextV1 } from "../contracts.js";
import {
  assetBasedPlanningStateFailure,
  deepFreezeAssetBased,
  parseAssetBasedSetupContext,
} from "./state.js";

export async function determineAssetBasedTitle(
  contextValue: unknown,
): Promise<AssetBasedContextV1> {
  const context = parseAssetBasedSetupContext(contextValue);
  const parsed = assetBasedContextSchema.safeParse({
    ...context,
    progress: {
      ...context.progress,
      completed_work: context.progress.completed_work + 1,
    },
    title: context.input.title,
  });
  if (!parsed.success) throw assetBasedPlanningStateFailure;
  return deepFreezeAssetBased(parsed.data);
}
