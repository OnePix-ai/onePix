import {z} from "zod";
import {styleArtSpecSchema,styleBrandSpecSchema,styleCameraSpecSchema,styleLayoutSpecSchema,assetDefinitionSchema,assetViewSchema} from "@onepix/domain";
import {canonicalCreationValue} from "./canonical-value.js";
export const productionStyleInputSchema=z.object({schema_version:z.literal(1),purpose:z.enum(["asset-view","storyboard","shot-video","composition"]),generation_requested:z.boolean().default(true),art:styleArtSpecSchema.optional(),brand:styleBrandSpecSchema.optional(),camera:styleCameraSpecSchema.optional(),layout:styleLayoutSpecSchema.optional(),locked_invariants:assetDefinitionSchema.shape.invariants,technical_view:z.object({projection:assetViewSchema.shape.projection,framing:assetViewSchema.shape.framing,angle:assetViewSchema.shape.angle,custom_angle:assetViewSchema.shape.custom_angle}).strict().refine(view=>(view.angle==="custom")===Boolean(view.custom_angle),"production_custom_angle_missing").optional()}).strict();
export type ProductionStyleInputV1=z.input<typeof productionStyleInputSchema>;
export const productionStyleProjectionSchema=z.object({schema_version:z.literal(1),compiler_version:z.literal("production-style-1"),purpose:productionStyleInputSchema.shape.purpose,prompt:z.string().max(20000),consumed_projection:z.record(z.string(),z.json()),effects:z.array(z.object({path:z.string(),mechanism:z.enum(["metadata","prompt-guidance","conditional-input","native-parameter","not-applicable"]),reason:z.string().min(1),visual_assessment:z.literal("not-assessed")}).strict()).max(128)}).strict();
export type ProductionStyleProjectionV1=z.infer<typeof productionStyleProjectionSchema>;
/** Both scopes apply; an identical ID cannot silently replace a different lock. */
export function mergeProductionInvariants(...groups:readonly (readonly z.infer<typeof assetDefinitionSchema>["invariants"][number][])[]){
 const merged=new Map<string,z.infer<typeof assetDefinitionSchema>["invariants"][number]>();
 for(const group of groups)for(const lock of group){const previous=merged.get(lock.id);if(previous&&canonicalCreationValue(previous)!==canonicalCreationValue(lock))throw Error("production_locked_invariant_conflict");if(!previous)merged.set(lock.id,lock);}
 return assetDefinitionSchema.shape.invariants.parse([...merged.values()]);
}
/** The projection contains exactly the style fields this node consumes. Locks outrank aesthetic preferences. */
export function compileProductionStyle(raw:unknown):ProductionStyleProjectionV1 {
 const input=productionStyleInputSchema.parse(raw),technical=input.purpose==="asset-view",composition=input.purpose==="composition",projection:Record<string,z.infer<ReturnType<typeof z.json>>>={},effects:ProductionStyleProjectionV1["effects"]=[],prompt:string[]=[];
 const effect=(path:string,mechanism:ProductionStyleProjectionV1["effects"][number]["mechanism"],reason:string)=>effects.push({path,mechanism,reason,visual_assessment:"not-assessed"});
 const locks=input.locked_invariants.filter(item=>item.locked);if(locks.length){projection.locks=locks;const spoken=new Set<string>();for(const lock of locks){const key=canonicalCreationValue([lock.kind,lock.value]);if(!spoken.has(key)){spoken.add(key);prompt.push(`Preserve locked ${lock.kind}: ${lock.value}`);}}}
 if(technical){if(!input.technical_view)throw Error("production_technical_view_required");projection.technical_view=z.json().parse(JSON.parse(JSON.stringify(input.technical_view)) as unknown);prompt.push(`Technical asset view: ${input.technical_view.angle}; ${input.technical_view.projection}; ${input.technical_view.framing}. ${input.technical_view.framing==="scene-wide"?"Preserve the complete environment, architecture, furniture and spatial relationships; readable neutral lighting.":"Plain background, full subject, readable neutral lighting."}${input.technical_view.custom_angle?` yaw ${input.technical_view.custom_angle.yaw_degrees} degrees; pitch ${input.technical_view.custom_angle.pitch_degrees} degrees.`:""}`);}
 if(technical&&input.technical_view){
  projection.technical_composition="single-view";
  prompt.push(`Output a single continuous image showing ONLY the ${input.technical_view.angle} view. ${input.technical_view.framing==="scene-wide"?"Show one continuous scene.":"Show exactly one instance of the subject."} No collage, contact sheet, grid, split panels or additional angles, even if the asset description describes a set of views.`);
 }

 const appearanceLocked=locks.some(lock=>["material","color","costume","marking"].includes(lock.kind));
 if(input.art)for(const [field,value]of Object.entries(input.art)){
  if(["schema_version","policy"].includes(field)||value===""||value==="unspecified"||value===null||Array.isArray(value)&&!value.length)continue;
  const path=`art.${field}`,applicable=input.generation_requested&&!composition&&!(appearanceLocked&&["palette","texture"].includes(field));
  if(!applicable){effect(path,"not-applicable",!input.generation_requested?"Original pixels are preserved":composition?"Art is consumed by media generation":"Locked asset appearance has priority");continue;}
  if(field==="reference_images"||field==="native_preset"||!input.art.policy.mechanisms.includes("prompt-guidance")){effect(path,"not-applicable","No characterized style conditioning or native preset mapping");if(input.art.policy.importance==="required")throw Error("production_style_required_unavailable");continue;}
  projection[path]=value as z.infer<ReturnType<typeof z.json>>;prompt.push(`${field}: ${String(value)}`);effect(path,"prompt-guidance","Selected art field is included in the exact generation prompt");
 }
 if(input.brand){if(composition){projection.brand=input.brand;effect("brand","native-parameter","Brand is consumed by deterministic composition");}else if(input.brand.generation_palette){if(!input.generation_requested)effect("brand.generation_palette","not-applicable","Original pixels are preserved");else if(appearanceLocked)effect("brand.generation_palette","not-applicable","Locked asset material, costume or appearance has priority");else{projection.brand={colors:input.brand.colors,palette:input.brand.palette};prompt.push(`Supporting color palette, preserve subject identity: ${Object.values(input.brand.colors).join(", ")}, ${input.brand.palette.join(", ")}`);effect("brand.generation_palette","prompt-guidance","Palette guidance is in the generation prompt");}}}
 if(input.camera)for(const field of ["framing","angle","focal_intent","motion","strength","pacing","transition"] as const){const value=input.camera[field];if(value===""||value==="unspecified")continue;const applicable=input.generation_requested&&!technical&&!composition&&(input.camera.applies_to.includes(input.purpose==="shot-video"?"video":"image"))&&field!=="transition";
  if(!applicable){effect(`camera.${field}`,"not-applicable",technical?"Technical angle and full subject framing take priority":field==="transition"?"Transition belongs to composition":"Camera field is not consumed by this node");continue;}
  if(!input.camera.policy.mechanisms.includes("prompt-guidance")){if(input.camera.policy.importance==="required")throw Error("production_style_required_unavailable");effect(`camera.${field}`,"not-applicable","No supported requested camera mechanism");continue;}
  projection[`camera.${field}`]=value;prompt.push(`${field}: ${value}`);effect(`camera.${field}`,"prompt-guidance","Camera direction is in the generation prompt");
 }
 if(input.layout){if(composition){projection.layout=z.json().parse(JSON.parse(JSON.stringify(input.layout)) as unknown);effect("layout","native-parameter","Layout is consumed by deterministic composition");}else effect("layout","not-applicable","Typography and subtitle layout are applied during composition");}
 return productionStyleProjectionSchema.parse({schema_version:1,compiler_version:"production-style-1",purpose:input.purpose,prompt:prompt.join("\n"),consumed_projection:projection,effects});
}
