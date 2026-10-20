import {z} from "zod";
import {styleArtSpecSchema,styleBrandSpecSchema,styleCameraSpecSchema,styleLayoutSpecSchema,assetDefinitionSchema,assetViewSchema} from "@onepix/domain";
const inputSchema=z.object({schema_version:z.literal(1),purpose:z.enum(["asset-view","storyboard","shot-video","composition"]),art:styleArtSpecSchema.optional(),brand:styleBrandSpecSchema.optional(),camera:styleCameraSpecSchema.optional(),layout:styleLayoutSpecSchema.optional(),locked_invariants:assetDefinitionSchema.shape.invariants,technical_view:z.object({projection:assetViewSchema.shape.projection,framing:assetViewSchema.shape.framing,angle:assetViewSchema.shape.angle}).strict().optional()}).strict();
export type ProductionStyleInputV1=z.input<typeof inputSchema>;
export const productionStyleProjectionSchema=z.object({schema_version:z.literal(1),compiler_version:z.literal("production-style-1"),purpose:inputSchema.shape.purpose,prompt:z.string().max(20000),consumed_projection:z.record(z.string(),z.json()),effects:z.array(z.object({path:z.string(),mechanism:z.enum(["metadata","prompt-guidance","conditional-input","native-parameter","not-applicable"]),reason:z.string().min(1),visual_assessment:z.literal("not-assessed")}).strict()).max(128)}).strict();
export type ProductionStyleProjectionV1=z.infer<typeof productionStyleProjectionSchema>;
/** The projection contains exactly the style fields this node consumes. Locks outrank aesthetic preferences. */
export function compileProductionStyle(raw:unknown):ProductionStyleProjectionV1 {
 const input=inputSchema.parse(raw),technical=input.purpose==="asset-view",composition=input.purpose==="composition",projection:Record<string,z.infer<ReturnType<typeof z.json>>>={},effects:ProductionStyleProjectionV1["effects"]=[],prompt:string[]=[];
 const effect=(path:string,mechanism:ProductionStyleProjectionV1["effects"][number]["mechanism"],reason:string)=>effects.push({path,mechanism,reason,visual_assessment:"not-assessed"});
 const locks=input.locked_invariants.filter(item=>item.locked);if(locks.length){projection.locks=locks;for(const lock of locks)prompt.push(`Preserve locked ${lock.kind}: ${lock.value}`);}
 if(technical){if(!input.technical_view)throw Error("production_technical_view_required");projection.technical_view=input.technical_view;prompt.push(`Technical asset view: ${input.technical_view.angle}; ${input.technical_view.projection}; ${input.technical_view.framing}. Plain background, full subject, readable neutral lighting.`);}
 const appearanceLocked=locks.some(lock=>["material","color","costume","marking"].includes(lock.kind));
 if(input.art)for(const [field,value]of Object.entries(input.art)){
  if(["schema_version","policy"].includes(field)||value===""||value==="unspecified"||value===null||Array.isArray(value)&&!value.length)continue;
  const path=`art.${field}`,applicable=!composition&&!(appearanceLocked&&["palette","texture"].includes(field));
  if(!applicable){effect(path,"not-applicable",composition?"Art is consumed by media generation":"Locked asset appearance has priority");continue;}
  if(field==="reference_images"||field==="native_preset"||!input.art.policy.mechanisms.includes("prompt-guidance")){effect(path,"not-applicable","No characterized style conditioning or native preset mapping");if(input.art.policy.importance==="required")throw Error("production_style_required_unavailable");continue;}
  projection[path]=value as z.infer<ReturnType<typeof z.json>>;prompt.push(`${field}: ${String(value)}`);effect(path,"prompt-guidance","Selected art field is included in the exact generation prompt");
 }
 if(input.brand){if(composition){projection.brand=input.brand;effect("brand","native-parameter","Brand is consumed by deterministic composition");}else if(input.brand.generation_palette){if(appearanceLocked)effect("brand.generation_palette","not-applicable","Locked asset material, costume or appearance has priority");else{projection.brand={colors:input.brand.colors,palette:input.brand.palette};prompt.push(`Supporting color palette, preserve subject identity: ${Object.values(input.brand.colors).join(", ")}, ${input.brand.palette.join(", ")}`);effect("brand.generation_palette","prompt-guidance","Palette guidance is in the generation prompt");}}}
 if(input.camera)for(const field of ["framing","angle","focal_intent","motion","strength","pacing","transition"] as const){const value=input.camera[field];if(value===""||value==="unspecified")continue;const applicable=!technical&&!composition&&(input.camera.applies_to.includes(input.purpose==="shot-video"?"video":"image"))&&field!=="transition";
  if(!applicable){effect(`camera.${field}`,"not-applicable",technical?"Technical angle and full subject framing take priority":field==="transition"?"Transition belongs to composition":"Camera field is not consumed by this node");continue;}
  if(!input.camera.policy.mechanisms.includes("prompt-guidance")){if(input.camera.policy.importance==="required")throw Error("production_style_required_unavailable");effect(`camera.${field}`,"not-applicable","No supported requested camera mechanism");continue;}
  projection[`camera.${field}`]=value;prompt.push(`${field}: ${value}`);effect(`camera.${field}`,"prompt-guidance","Camera direction is in the generation prompt");
 }
 if(input.layout){if(composition){projection.layout=z.json().parse(JSON.parse(JSON.stringify(input.layout)) as unknown);effect("layout","native-parameter","Layout is consumed by deterministic composition");}else effect("layout","not-applicable","Typography and subtitle layout are applied during composition");}
 return productionStyleProjectionSchema.parse({schema_version:1,compiler_version:"production-style-1",purpose:input.purpose,prompt:prompt.join("\n"),consumed_projection:projection,effects});
}
