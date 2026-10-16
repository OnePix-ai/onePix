import {expect,it} from "vitest";
import {buildTaskComposition} from "../../src/renderer/src/features/tasks/task-source-composition.js";
it("builds exact guidance without legacy execution selection and retains model overrides",()=>{
 const ref={kind:"skill" as const,id:"method",scope:{kind:"global" as const},revision:3,digest:"a".repeat(64)};
 const value=buildTaskComposition({knowledge:[],skills:[ref]},{schema_version:2,planning:null});
 expect(value).toEqual({schema_version:3,source_selections:{knowledge:[],skills:[ref]},model_overrides:{schema_version:2,planning:null}});
 expect(value).not.toHaveProperty("selected_skills");
});
it("stores one canonical preset and explicit component clears",()=>{
 const preset={kind:"style" as const,id:"cinema",scope:{kind:"global" as const},revision:2,digest:"b".repeat(64)};
 const value=buildTaskComposition({knowledge:[],skills:[],style:{schema_version:1,preset,components:{art:null}}});
 expect(value.source_selections.style).toEqual({schema_version:1,preset,components:{art:null}});
 expect(value.source_selections).not.toHaveProperty("styles");
});
