import {creationAuthoringRecipeSchema,type CreationAuthoringRecipeV1} from "@onepix/agent-contracts";
import { canonicalCreationValue, pipelineRecipeAvailable, type PipelineAuthoring } from "@onepix/application";
import { creationShotRecipeSchema, type VideoCreationDocumentV2 } from "@onepix/domain";
import type { ImmutableTemplateBundleLoader, ImmutableTemplateCatalog } from "@onepix/resources/node";
type Recipe = NonNullable<VideoCreationDocumentV2["shots"][number]["recipe"]>;
/** Typed semantic migration, bound to a verified immutable original bundle. No HTML rendering. */
export class PipelineRecipeOwner {
  constructor(readonly loader: Pick<ImmutableTemplateBundleLoader, "load">) {}
  async describe(catalog:Pick<ImmutableTemplateCatalog,"list">,signal:AbortSignal):Promise<CreationAuthoringRecipeV1[]> {
    const results:CreationAuthoringRecipeV1[]=[];
    for(const candidate of await catalog.list(signal)) {
      signal.throwIfAborted();
      if(!pipelineRecipeAvailable(candidate)||!candidate.agentMetadata.tags.includes("video-caption"))continue;
      if(results.length>=8)throw Error("recipe.catalog_limit");
      const loaded=await this.loader.load(candidate.id,candidate.version,candidate.digest,signal),manifest=loaded.manifest;
      if(manifest.id!==candidate.id||manifest.version!==candidate.version||manifest.digest!==candidate.digest)throw Error("recipe.original_bundle_mismatch");
      if(!manifest.agentMetadata.tags.includes("video-caption"))throw Error("recipe.bundle.unsupported");
      const parameters:CreationAuthoringRecipeV1["parameters"]={};
      for(const key of ["title","text"] as const) {
        const parameter=manifest.parameters[key];
        if(parameter?.type!=="string")continue;
        parameters[key]={type:"string",...(typeof parameter.default==="string"?{default:parameter.default}:{})};
      }
      results.push(creationAuthoringRecipeSchema.parse({schema_version:1,policy:"caption-recipe-v1",bundle:{id:manifest.id,version:manifest.version,digest:manifest.digest},layout:"video-caption",parameters}));
    }
    signal.throwIfAborted();return results;
  }
  async prepare(authoring: Pick<PipelineAuthoring, "recipe" | "shots"> | undefined, signal: AbortSignal) {
    const selections = [ ...(authoring?.recipe ? [{ target_shot_id: null, source: authoring.recipe }] : []), ...(authoring?.shots ?? []).flatMap(shot => shot.recipe ? [{ target_shot_id: shot.id, source: shot.recipe }] : []) ];
    const results: { target_shot_id: string | null; recipe: Recipe }[] = [];
    for (const { target_shot_id, source } of selections) {
      signal.throwIfAborted();
      const { bundle } = source, loaded = await this.loader.load(bundle.id, bundle.version, bundle.digest, signal);
      if (loaded.manifest.id !== bundle.id || loaded.manifest.version !== bundle.version || loaded.manifest.digest !== bundle.digest) throw Error("recipe.original_bundle_mismatch");
      if (!pipelineRecipeAvailable(bundle) || !loaded.manifest.agentMetadata.tags.includes("video-caption")) throw Error("recipe.bundle.unsupported: choose the caption layout recipe");
      const parameters: Record<string, string> = {}, content: { title?: string; caption?: string } = {};
      for (const [key, value] of Object.entries(source.parameters)) {
        if (!Object.hasOwn(loaded.manifest.parameters, key) || typeof value !== "string") throw Error(`recipe.parameters.${key}.unsupported`);
        parameters[key] = value;
        // Existing forms expand bundle defaults. Those are template placeholder copy, not user prose.
        if (value === loaded.manifest.parameters[key]?.default) continue;
        if (key === "title") content.title = value;
        else if (key === "text") content.caption = value;
        else if (value.trim()) throw Error(`recipe.parameters.${key}.unsupported: remove this override or select a supported text field`);
      }
      results.push({ target_shot_id, recipe: creationShotRecipeSchema.parse({ schema_version: 1, policy: "caption-recipe-v1", bundle, parameters, ...content,
        layout: { id: "video-caption", description: "Selected media with a dark lower title and caption panel", regions: { media: { x: 0, y: 0, width: 1, height: 1 }, title: { x: 0.07, y: 0.67, width: 0.86, height: 0.11 }, caption: { x: 0.07, y: 0.78, width: 0.86, height: 0.13 } }, layers: ["media", "title", "caption"] },
        overrides: { colors: { accent: "#EF6754", ink: "#FFFFFF", muted: "#DFE6E3", surface: "#17211F" }, composition: { density: "balanced", text_align: "left" }, caption: { safe_area: { top: 0.05, left: 0.06, right: 0.06, bottom: 0.08 }, max_lines: 4, background: "#17211F", text_color: "#FFFFFF" } },
      }) });
    }
    return results;
  }
  async verify(recipe: Recipe, signal: AbortSignal) {
    const expected = (await this.prepare({ recipe: { bundle: recipe.bundle, parameters: recipe.parameters } }, signal))[0]?.recipe;
    if (canonicalCreationValue(expected) !== canonicalCreationValue(recipe)) throw Error("recipe.original_regions_mismatch");
  }
}
