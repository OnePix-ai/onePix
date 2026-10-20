import {expect,it} from "vitest";
import {parseAgentExecutionRequest,agentExecutionRequestInputJsonSchema} from "../src/execution-request.js";
import {projectAgentExecutionCapabilities} from "../src/execution-capability-projection.js";
import {productionAuthoringFixture} from "../../application/test/production-authoring-fixture.js";
import {assetWorkFixture} from "../../domain/test/production-work-fixture.js";
import {digest} from "../../application/test/production-snapshot-fixture.js";
it("admits typed drama and standalone object preparation through the original pipeline command schema",()=>{
 const input=productionAuthoringFixture(),request=parseAgentExecutionRequest({kind:"short-drama",input});expect(request.kind).toBe("short-drama");
 const capabilities=projectAgentExecutionCapabilities(request);expect(capabilities.some(row=>row.purpose==="speech")).toBe(true);expect(capabilities.some(row=>row.purpose==="video")).toBe(true);
 const work=assetWorkFixture(),asset=parseAgentExecutionRequest({kind:"asset-preparation",input:{schema_version:1,work:{id:work.id,revision:0,digest:digest(work)},plan:work.preparation,width:1024,height:1024,projection:"orthographic",framing:"full-subject"}});expect(asset.kind).toBe("asset-preparation");expect(JSON.stringify(asset)).not.toMatch(/timeline|screenplay|audio_tracks/);
 const schema=JSON.stringify(agentExecutionRequestInputJsonSchema);expect(schema).toContain('short-drama');expect(schema).toContain('asset-preparation');
 expect(()=>parseAgentExecutionRequest({...request,input:{...input,capability_plan:{granted:true}}})).toThrow();
 expect(()=>parseAgentExecutionRequest({...request,input:{...input,style:{schema_version:1,locked_invariants:[],generation_requested:false}}})).toThrow();
});
