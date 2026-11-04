import {expect,it} from "vitest";
import {productionDigest} from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import {dramaCreationFlowFixture} from "./drama-creation-flow-fixture.js";

it("requires a separately captured controlled provider publication and binds request and actual video bytes",async()=>{
 const f=await dramaCreationFlowFixture(),signal=new AbortController().signal;
 try{
  const request={schema_version:1,task_id:f.admission.task_id,correlation_id:`correlation_${"v".repeat(26)}`,selection:{provider_id:"controlled",profile_id:"controlled",model_id:"controlled"},parameters:{duration:1},inputs:[]};
  const authenticate=f.options.authenticateGeneration;
  expect(authenticate).toBeTypeOf("function");
  const output=await f.options.standardTaskServices.create(f.lease).services.assets.generateVideo(request as never,signal);
  const input={admission:f.admission,request,artifact:output.artifact,call_id:`drama_${productionDigest(request).slice(0,48)}`,execution:{kind:"generated" as const}};
  const proof=await authenticate(input,signal);expect(proof.kind).toBe("provider-result");
  await expect(authenticate({...input,request:{...request,parameters:{duration:2}}},signal)).rejects.toThrow("controlled_original_publication");
  await expect(authenticate({...input,artifact:{...output.artifact,digest:"0".repeat(64)} as typeof output.artifact},signal)).rejects.toThrow("controlled_original_publication");
  const original=(await f.artifacts.list(f.admission.task_id)).find(row=>row.sha256===output.artifact.digest)!;
  await (await import("node:fs/promises")).writeFile((await import("node:path")).join(f.tasksRoot,f.admission.task_id,original.path),new Uint8Array([1,2,3]));
  await expect(authenticate(input,signal)).rejects.toThrow();
 }finally{await f.close();}
},60_000);

it("scopes retained original terminal events separately from caption and voice child tasks",async()=>{
 const f=await dramaCreationFlowFixture();
 try{
  const original={kind:"pipeline" as const,event:{schema_version:1 as const,sequence:0,timestamp:f.clock.now().toISOString(),type:"pipeline.completed" as const,output:{task_id:f.admission.task_id}}},child={kind:"pipeline" as const,task_id:`task_${"c".repeat(26)}`,event:{schema_version:1 as const,sequence:0,timestamp:f.clock.now().toISOString(),type:"pipeline.completed" as const,output:{task_id:`task_${"c".repeat(26)}`}}};
  f.events.push(original,child);
  expect(await f.entry.dependencies.events!.read(f.admission.task_id)).toEqual([original]);
  expect(await f.entry.dependencies.events!.read(child.task_id)).toEqual([child]);
  expect(await f.entry.dependencies.events!.read(`task_${"v".repeat(26)}`)).toEqual([]);
 }finally{await f.close();}
},60_000);
