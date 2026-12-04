import {expect,it} from "vitest";
import {imageGenerationConstraintsSchema,selectImageGenerationSize} from "../src/generation/image-configuration.js";
const constraints={schema_version:1,id:"openai-image.gpt-image-2",version:"1",dimensions:{kind:"range",multiple:16,min_edge:16,max_edge:3840,min_pixels:655360,max_pixels:8294400,max_aspect_ratio:3}};
it("chooses legal material dimensions independently of the final portrait output and binds the declaration",()=>{
 const output={width:1080,height:1920},declared=imageGenerationConstraintsSchema.parse(constraints);
 expect(selectImageGenerationSize(output,declared)).toEqual({width:1088,height:1920,dimension_constraints:declared});expect(output).toEqual({width:1080,height:1920});
 expect(()=>selectImageGenerationSize(output,declared,output)).toThrow("image_generation_dimensions_unavailable");
 expect(selectImageGenerationSize(output,undefined)).toEqual(output);
});
it("bounds set/range selection, rejects impossible ranges and preserves an explicit legal size",()=>{
 const set=imageGenerationConstraintsSchema.parse({...constraints,dimensions:{kind:"sizes",sizes:[{width:1024,height:1024},{width:1024,height:1536}]}});
 expect(selectImageGenerationSize({width:1080,height:1920},set)).toMatchObject({width:1024,height:1536});
 const exact={width:1024,height:1024};expect(selectImageGenerationSize({width:1080,height:1920},set,exact)).toMatchObject(exact);
 const impossible=imageGenerationConstraintsSchema.parse({...constraints,dimensions:{kind:"range",multiple:16,min_edge:16,max_edge:32,min_pixels:655360,max_pixels:8294400,max_aspect_ratio:3}});
 expect(()=>selectImageGenerationSize(exact,impossible)).toThrow("image_generation_dimensions_unavailable");
 expect(()=>imageGenerationConstraintsSchema.parse({...constraints,dimensions:{...constraints.dimensions,max_edge:1000000}})).toThrow();
});

it("can omit redundant evidence while retaining the declaration for adjusted dimensions", () => {
  const declared = imageGenerationConstraintsSchema.parse({ ...constraints, include_in_unchanged_request: false });
  const unsupported = { width: 1080, height: 1920 };
  const supported = { width: 1088, height: 1920 };

  expect(selectImageGenerationSize(supported, declared)).toEqual(supported);
  expect(selectImageGenerationSize(unsupported, declared, supported)).toEqual(supported);
  expect(() => selectImageGenerationSize(supported, declared, unsupported)).toThrow("image_generation_dimensions_unavailable");
  expect(selectImageGenerationSize(unsupported, declared)).toEqual({ ...supported, dimension_constraints: declared });
});
