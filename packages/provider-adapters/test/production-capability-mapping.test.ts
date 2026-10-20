import {expect,it} from "vitest";
import {openAiImageProductionCapability} from "../src/openai-image/production-capability.js";
import {dashScopeProductionCapability} from "../src/dashscope/production-capability.js";
it("declares only the exact characterized OpenAI image and DashScope first-frame audio mappings",()=>{
 expect(openAiImageProductionCapability.routes[0]).toMatchObject({reference_derivation:true,inputs:[{role:"reference_image",max:16}]});
 const talking=dashScopeProductionCapability("wan2.7-i2v-2026-04-25","2026-04-25");expect(talking?.routes.find(x=>x.id==="first-frame-driving-audio")).toMatchObject({subjects:["human"],lip_sync:"first-frame-driving-audio",inputs:[{role:"first_frame",min:1,max:1},{role:"driving_audio",min:1,max:1}]});
 expect(talking?.adapter.id).toBe("dashscope-media");expect(talking?.routes[1]?.inputs[1]?.media_types).not.toContain("audio/aac");
 expect(dashScopeProductionCapability("workflow-implies-human","1")).toBeUndefined();expect(dashScopeProductionCapability("wan2.7-i2v-2026-04-25","unreviewed-version")).toBeUndefined();
});
