import {resolve} from "node:path";
import {resourceRevisionRefSchema,type TemplateBundleRef} from "@onepix/domain";
import {ImmutableTemplateBundleLoader} from "@onepix/resources/node";
import {PipelineRecipeOwner} from "../../../../packages/node-engine/src/internal/utility/composition/pipeline-recipe-owner.js";
/** Actual immutable recipe; rendering style is a controlled port boundary, never visual evidence. */
export async function dramaPresentationFixture(bundle:TemplateBundleRef){return{style:resourceRevisionRefSchema.parse({kind:"style",scope:{kind:"global"},id:"controlled-rendering-style",revision:1,digest:"b".repeat(64)}),recipes:await new PipelineRecipeOwner(new ImmutableTemplateBundleLoader(resolve("resources"))).prepare({recipe:{bundle,parameters:{}}},new AbortController().signal)};}
