import {expect,it} from "vitest";
import {parseAgentExecutionRequest,agentExecutionRequestInputJsonSchema} from "../src/execution-request.js";
import {projectAgentExecutionCapabilities} from "../src/execution-capability-projection.js";
import {seriesProductionFixture} from "../../application/test/series-production-fixture.js";
it("exposes the strict original series pipeline with all consumed shared and episode model selections",async()=>{
 const f=await seriesProductionFixture(),request=parseAgentExecutionRequest({kind:"series-production",input:f.input});expect(request.kind).toBe("series-production");const capabilities=projectAgentExecutionCapabilities(request);expect(capabilities.some(row=>row.purpose==="text")).toBe(true);expect(capabilities.some(row=>row.purpose==="visual")).toBe(true);expect(capabilities.some(row=>row.purpose==="speech")).toBe(true);expect(capabilities.some(row=>row.purpose==="video")).toBe(true);expect(JSON.stringify(agentExecutionRequestInputJsonSchema)).toContain('"series-production"');
 expect(()=>parseAgentExecutionRequest({kind:"series-production",input:{...f.input,requested_episode_ids:["E4"]}})).toThrow();expect(()=>parseAgentExecutionRequest({kind:"series-production",input:{...f.input,grant:{unlimited:true}}})).toThrow();expect(()=>parseAgentExecutionRequest({kind:"series-production",input:{...f.input,requested_episode_ids:[]}})).toThrow();
});
