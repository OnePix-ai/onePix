import {z} from "zod";
const edge=z.number().int().positive().max(16384);
export const imageGenerationSizeSchema=z.object({width:edge,height:edge}).strict();
export const imageGenerationConstraintsSchema=z.object({
 schema_version:z.literal(1),id:z.string().min(1).max(128),version:z.string().min(1).max(64),
 include_in_unchanged_request: z.literal(false).optional(),
 dimensions:z.discriminatedUnion("kind",[
  z.object({kind:z.literal("sizes"),sizes:z.array(imageGenerationSizeSchema).min(1).max(64)}).strict(),
  z.object({kind:z.literal("range"),multiple:edge,min_edge:edge,max_edge:edge,min_pixels:z.number().int().positive().max(16384**2),max_pixels:z.number().int().positive().max(16384**2),max_aspect_ratio:z.number().min(1).max(16384)}).strict(),
 ]),
}).strict().superRefine((value,ctx)=>{const d=value.dimensions;if(d.kind==="range"&&(d.min_edge>d.max_edge||d.min_pixels>d.max_pixels))ctx.addIssue({code:"custom",message:"Image dimension bounds are reversed"});});
export type ImageGenerationConstraints=z.infer<typeof imageGenerationConstraintsSchema>;
export type ImageGenerationSize=z.infer<typeof imageGenerationSizeSchema>;
/** Pure, bounded selection. Output dimensions are only a preference, never mutated. */
export function selectImageGenerationSize(output:ImageGenerationSize,raw?:ImageGenerationConstraints,explicit?:ImageGenerationSize):ImageGenerationSize&{dimension_constraints?:ImageGenerationConstraints}{
 const preferred=imageGenerationSizeSchema.parse(output),locked=explicit&&imageGenerationSizeSchema.parse(explicit);
 if(!raw)return locked??preferred;
 const constraints=imageGenerationConstraintsSchema.parse(raw),d=constraints.dimensions;
 const allowed=({width:w,height:h}:ImageGenerationSize)=>d.kind==="sizes"?d.sizes.some(s=>s.width===w&&s.height===h):w%d.multiple===0&&h%d.multiple===0&&Math.min(w,h)>=d.min_edge&&Math.max(w,h)<=d.max_edge&&w*h>=d.min_pixels&&w*h<=d.max_pixels&&Math.max(w,h)<=Math.min(w,h)*d.max_aspect_ratio;
 const original = locked ?? preferred;
 const withEvidence = (size: ImageGenerationSize) => {
  if (constraints.include_in_unchanged_request === false && size.width === original.width && size.height === original.height) return size;
  return { ...size, dimension_constraints: constraints };
 };
 if(locked){if(!allowed(locked))throw Error("image_generation_dimensions_unavailable");return withEvidence(locked);}
 let best:ImageGenerationSize|undefined,score=Infinity;
 const consider=(size:ImageGenerationSize)=>{if(!allowed(size))return;const distance=((size.width-preferred.width)/preferred.width)**2+((size.height-preferred.height)/preferred.height)**2;if(distance<score||distance===score&&size.width*size.height>(best?.width??0)*(best?.height??0)){best=size;score=distance;}};
 if(d.kind==="sizes")for(const size of d.sizes)consider(size);
 else for(let width=Math.ceil(d.min_edge/d.multiple)*d.multiple;width<=d.max_edge;width+=d.multiple){
  const lower=Math.ceil(Math.max(d.min_edge,d.min_pixels/width,width/d.max_aspect_ratio)/d.multiple)*d.multiple;
  const upper=Math.floor(Math.min(d.max_edge,d.max_pixels/width,width*d.max_aspect_ratio)/d.multiple)*d.multiple;
  if(lower>upper)continue;
  for(const height of [Math.max(lower,Math.min(upper,Math.floor(preferred.height/d.multiple)*d.multiple)),Math.max(lower,Math.min(upper,Math.ceil(preferred.height/d.multiple)*d.multiple))])consider({width,height});
 }
 if(!best)throw Error("image_generation_dimensions_unavailable");return withEvidence(best);
}
