import {it,expect} from "vitest";
import {WorkspaceHost} from "../../src/main/workspace-host.js";
it("readable native proof without original host completion stays retained until original execution reconciles",async()=>{
 const identity="nfi1:windows:ffffffffffffffff:fedcba98765432100123456789abcdef";
 const request={session_id:"creation_abc",action_id:"action_abc",command:{schema_version:1,root_id:"root_global",operation:"write",path:"a.txt",text:"hello",expected_sha256:null}};
 let original:any;let completion:any;let proof:any;let reconciles=0;let mutations=0;let writes=0;
 const host=new WorkspaceHost({now:()=>Date.parse("2026-10-04T00:00:00Z"),
  authenticate:async()=>({scope:{kind:"global"},operation_id:"a".repeat(64),lease_id:"project_01k00000000000000000000000",grant:{schema_version:1,grant_id:"grant_abc",root_id:"root_global",root_identity:identity,root_revision:0,task_id:"task_original",session_id:"creation_abc",readable_prefixes:[""],writable_prefixes:[""],operations:["write"],expires_at:"2026-10-05T00:00:00.000Z",revision:0,max_operations:5,max_bytes:262144}}),
  files:{workspaceRoot:async()=>({canonical:"/original",root_identity:identity,revision:0}),assertPermissionPathSpelling:async()=>undefined,invalidatePaths:()=>{}} as never,
  evidence:{get:async()=>original,create:async value=>{original??=value;return original;},getCompletion:async()=>completion,finishCompletion:async(_id,value)=>{writes++;completion=value;}},
  native:{lookup:async binding=>proof??{schema_version:1,operation_id:binding.operation_id,binding_sha256:binding.binding_sha256,status:"missing",sha256:null,byte_count:0},
   mutate:async(binding,admit)=>{mutations++;await admit();proof={schema_version:1,operation_id:binding.operation_id,binding_sha256:binding.binding_sha256,status:"exact-effect-proof",sha256:"b".repeat(64),byte_count:5};throw Error("original_response_lost");},
   reconcile:async(_binding,admit)=>{reconciles++;await admit();return {...proof,status:"committed"};},digest:async()=>{throw Error("unused");}},
 });
 const signal=new AbortController().signal;
 await expect(host.execute(request,signal)).rejects.toThrow("original_response_lost");
 expect((await host.lookup(request,signal)).status).toBe("retained");expect(reconciles).toBe(0);expect(writes).toBe(0);
 expect(await host.execute(request,signal)).toMatchObject({status:"committed"});expect(mutations).toBe(1);expect(reconciles).toBe(1);expect(writes).toBe(1);
 expect((await host.lookup(request,signal)).status).toBe("committed");expect(reconciles).toBe(1);expect(writes).toBe(1);
});
