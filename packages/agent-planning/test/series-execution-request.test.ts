import {expect,it} from "vitest";
import {parseAgentExecutionRequest,agentExecutionRequestInputJsonSchema} from "../src/execution-request.js";
import {projectAgentExecutionCapabilities} from "../src/execution-capability-projection.js";
import {seriesProductionFixture} from "../../application/test/series-production-fixture.js";
it("exposes the strict original series pipeline with all consumed shared and episode model selections",async()=>{
 const f=await seriesProductionFixture(),request=parseAgentExecutionRequest({kind:"series-production",input:f.input});expect(request.kind).toBe("series-production");const capabilities=projectAgentExecutionCapabilities(request);expect(capabilities.some(row=>row.purpose==="text")).toBe(true);expect(capabilities.some(row=>row.purpose==="visual")).toBe(true);expect(capabilities.some(row=>row.purpose==="speech")).toBe(true);expect(capabilities.some(row=>row.purpose==="video")).toBe(true);expect(JSON.stringify(agentExecutionRequestInputJsonSchema)).toContain('"series-production"');
 expect(()=>parseAgentExecutionRequest({kind:"series-production",input:{...f.input,requested_episode_ids:["E4"]}})).toThrow();expect(()=>parseAgentExecutionRequest({kind:"series-production",input:{...f.input,grant:{unlimited:true}}})).toThrow();expect(()=>parseAgentExecutionRequest({kind:"series-production",input:{...f.input,requested_episode_ids:[]}})).toThrow();
});
it("keeps original selected episode dependencies and rejects reverse, duplicate or unselected edges",async()=>{
 const {seriesProductionInputSchema}=await import("@onepix/application"),f=await seriesProductionFixture(),dependency={from:"E1",to:"E2",kind:"quality"};
 expect(seriesProductionInputSchema.parse({...f.input,dependencies:[dependency]}).dependencies).toEqual([dependency]);
 for(const dependencies of [[dependency,dependency],[{...dependency,from:"E2",to:"E1"}],[{...dependency,to:"E4"}]])expect(seriesProductionInputSchema.safeParse({...f.input,dependencies}).success).toBe(false);
});
it("rejects unrequested future script preparation before any model call",async()=>{const {seriesProductionInputSchema}=await import("@onepix/application"),f=await seriesProductionFixture();expect(seriesProductionInputSchema.safeParse({...f.input,requested_episode_ids:["E2"],episodes:f.input.episodes.filter(row=>row.episode_id==="E2")}).success).toBe(false);const selected={...f.input,requested_episode_ids:["E2"],episodes:f.input.episodes.filter(row=>row.episode_id==="E2"),scripts:f.input.scripts.filter(row=>row.context.outline.episode_id==="E2")};expect(seriesProductionInputSchema.safeParse(selected).success).toBe(true);});
