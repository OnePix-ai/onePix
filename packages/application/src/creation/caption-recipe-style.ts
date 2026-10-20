import {materializeStyleSource,styleRuleOverridesSchema,type StyleSourceSnapshot,type StyleSourceBody,type VideoCreationDocumentV2} from "@onepix/domain";
/** Native callers verify the original caption recipe first. Its built-in defaults have lower priority than locked selected style groups. */
export function resolveCaptionRecipeOverrides(recipe:NonNullable<VideoCreationDocumentV2["shots"][number]["recipe"]>,profile:StyleSourceBody,sources:readonly StyleSourceSnapshot[]=[]){
 const overrides=styleRuleOverridesSchema.parse(recipe.overrides);
 for(const group of materializeStyleSource(profile,sources).locked_rules)delete overrides[group];
 return overrides;
}
