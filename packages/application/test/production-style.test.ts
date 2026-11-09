import {expect,it} from "vitest";
import {defaultStyleBrand,defaultStyleLayout} from "@onepix/domain";
import {compileProductionStyle} from "../src/creation/production-style.js";
const camera={schema_version:1,framing:"close-up",angle:"low",focal_intent:"shallow depth of field",motion:"push-in",strength:0.8,pacing:"slow",transition:"cut",applies_to:["image","video"],policy:{importance:"preferred",mechanisms:["prompt-guidance"]}};
it.each(["front","left","back","three-quarter-left"])("limits an asset node to one %s view even when its asset describes a full view set",angle=>{
 const style=compileProductionStyle({schema_version:1,purpose:"asset-view",locked_invariants:[],technical_view:{angle,projection:"perspective",framing:"full-subject"}});
 expect(style.consumed_projection.technical_composition).toBe("single-view");expect(style.prompt).toContain(`ONLY the ${angle} view`);expect(style.prompt).toContain("exactly one instance of the subject");expect(style.prompt).toContain("No collage, contact sheet, grid, split panels or additional angles");
 const storyboard=compileProductionStyle({schema_version:1,purpose:"storyboard",locked_invariants:[]});expect(storyboard.prompt).not.toContain("No collage");
});
it("camera changes do not change the technical view consumed projection",()=>{
 const base={schema_version:1,purpose:"asset-view",camera,locked_invariants:[],technical_view:{angle:"front",projection:"orthographic",framing:"full-subject"}};
 const first=compileProductionStyle(base),second=compileProductionStyle({...base,camera:{...camera,motion:"pan",focal_intent:"deep focus"}});
 expect(first.consumed_projection).toEqual(second.consumed_projection);expect(first.prompt).not.toContain("push-in");expect(first.effects.find(x=>x.path==="camera.motion")).toMatchObject({mechanism:"not-applicable"});
 const storyboard=compileProductionStyle({...base,purpose:"storyboard"});expect(storyboard.prompt).toContain("close-up");expect(storyboard.prompt).not.toContain("orthographic");
});
it("locked material and appearance take priority over brand generation palette",()=>{
 const plan=compileProductionStyle({schema_version:1,purpose:"asset-view",brand:{...defaultStyleBrand,generation_palette:true},locked_invariants:[{id:"material",kind:"material",value:"brushed silver metal",locked:true}],technical_view:{angle:"front",projection:"orthographic",framing:"full-subject"}});
 expect(plan.prompt).toContain("brushed silver metal");expect(plan.effects.find(x=>x.path==="brand.generation_palette")).toMatchObject({mechanism:"not-applicable"});expect(plan.consumed_projection).not.toHaveProperty("brand");
});
it("layout is consumed only by composition and required unsupported native art is rejected",()=>{
 const art={schema_version:1,medium:"photographic",palette:"",texture:"",lighting:"soft",details:"",reference_images:[],native_preset:"unknown-preset",policy:{importance:"required",mechanisms:["native-parameter"]}};
 expect(()=>compileProductionStyle({schema_version:1,purpose:"storyboard",art,locked_invariants:[]})).toThrow("production_style_required_unavailable");
});

it("serializes optional layout fields into an exact portable composition projection",()=>{
 const layout={...defaultStyleLayout,typography:{...defaultStyleLayout.typography,panel:undefined}};
 const result=compileProductionStyle({schema_version:1,purpose:"composition",layout,locked_invariants:[]});
 expect(result.consumed_projection.layout).toEqual(JSON.parse(JSON.stringify(layout)));expect(result.effects.find(x=>x.path==="layout")?.mechanism).toBe("native-parameter");
});
it("keeps the environment in a technical scene-wide reference instead of requesting an isolated subject background",()=>{
 const style=compileProductionStyle({schema_version:1,purpose:"asset-view",locked_invariants:[],technical_view:{angle:"front",projection:"perspective",framing:"scene-wide"}});expect(style.prompt).toContain("Preserve the complete environment");expect(style.prompt).not.toContain("Plain background");expect(style.consumed_projection.technical_view).toMatchObject({framing:"scene-wide"});
});
