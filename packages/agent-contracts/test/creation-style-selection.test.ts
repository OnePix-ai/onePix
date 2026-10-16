import {expect,it} from "vitest";
import {creationResourceSelectionIntentSchema,planningSkillSelectionSchema} from "../src/creation-resource-selection.js";

it("pins a bounded unique style closure containing its original root and excludes it from Skill planning",()=>{
 const ref={kind:"style" as const,id:"style.root",scope:{kind:"global" as const},revision:0,digest:"a".repeat(64)};
 const leaf={...ref,id:"style.layout"};
 const intent={schema_version:1,choices:[],rendering_fallback:ref,style_root:ref,style_pins:[ref,leaf]};
 expect(creationResourceSelectionIntentSchema.safeParse(intent).success).toBe(true);
 for(const pins of [[ref,ref],[leaf],[ref,{...leaf,kind:"skill"}],Array.from({length:65},(_,index)=>({...ref,id:`style.${index}`}))]){
  expect(creationResourceSelectionIntentSchema.safeParse({...intent,style_pins:pins}).success).toBe(false);
 }
 expect(creationResourceSelectionIntentSchema.safeParse({...intent,style_root:undefined}).success).toBe(false);
 expect(planningSkillSelectionSchema.safeParse({...intent,rendering_fallback:null}).success).toBe(false);
});
