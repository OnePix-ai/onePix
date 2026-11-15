import {materializeStyleSource,styleRuleOverridesSchema,type StyleSourceSnapshot,type StyleSourceBody,type VideoCreationDocumentV2} from "@onepix/domain";
/** Native callers verify the original caption recipe first. Its built-in defaults have lower priority than locked selected style groups. */
export function resolveCaptionRecipeOverrides(recipe:NonNullable<VideoCreationDocumentV2["shots"][number]["recipe"]>,profile:StyleSourceBody,sources:readonly StyleSourceSnapshot[]=[]){
 const overrides=styleRuleOverridesSchema.parse(recipe.overrides);
 for(const group of materializeStyleSource(profile,sources).locked_rules)delete overrides[group];
 return overrides;
}

/** A short-drama template proves the authoring source. The selected style owns its subtitle layout. */
export function resolveStyleScenePresentation(
 pipelineId: string,
 recipe: VideoCreationDocumentV2["shots"][number]["recipe"],
 profile: StyleSourceBody,
 sources: readonly StyleSourceSnapshot[],
) {
 if (pipelineId === "short-drama") return { layout: { kind: "short-drama" as const } };
 if (!recipe) return { layout: { kind: "automatic" as const } };
 return {
  layout: { kind: "regions" as const, recipe: recipe.layout },
  overrides: resolveCaptionRecipeOverrides(recipe, profile, sources),
 };
}
