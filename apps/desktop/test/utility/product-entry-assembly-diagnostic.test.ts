import {expect,it,vi} from "vitest";
import {createProductEntryAssemblyDiagnostic} from "../../../../packages/node-engine/src/internal/utility/product-entry-assembly-diagnostic.js";
import {createCreationCompositionLocalFactory} from "../../../../packages/node-engine/src/internal/utility/composition/pipeline.js";

const frameResolution=vi.hoisted(()=>({failure:undefined as Error|undefined,calls:0}));
vi.mock("node:fs",async importOriginal=>{
 const actual=await importOriginal<typeof import("node:fs")>();
 return {...actual,realpathSync:new Proxy(actual.realpathSync,{apply(target,receiver,args){
  frameResolution.calls++;if(frameResolution.failure)throw frameResolution.failure;
  return Reflect.apply(target,receiver,args);
 }})};
});

const taskIdentity={task_id:`task_${"c".repeat(26)}`};
const compositionDiagnostic=(records:unknown[],admitOnly?:string)=>createProductEntryAssemblyDiagnostic({executionMode:"development",e2eTest:"1",enabled:"1",repositoryRoot:process.cwd(),write:value=>records.push(value),admitOnly})!;
const compositionStage=(stage:"composition.admit"|"composition.reconcile")=>stage;

it("observes the actual composition factory getter and preserves its unchanged first throw",async()=>{
 const records:unknown[]=[],diagnostic=compositionDiagnostic(records);
 const task=createCreationCompositionLocalFactory({port:()=>undefined,initializer:{} as never}).create("creation.compose","1.0.0")!;
 const port=(task.services as {readonly composition:import("@onepix/pipelines/creation-composition").CreationCompositionPipelinePort}).composition;
 const error=await diagnostic.run(compositionStage("composition.admit"),()=>port.admit({...taskIdentity,input:{} as never},new AbortController().signal),taskIdentity).catch(error=>error as Error);
 expect(error).toBeInstanceOf(Error);expect((error as Error).message).toBe("Creation composition host assembly is unavailable");
 expect(records).toEqual([expect.objectContaining({...taskIdentity,stage:"composition.admit",status:"started"}),expect.objectContaining({...taskIdentity,stage:"composition.admit",status:"failed",guard:"host_unavailable",frames:expect.arrayContaining([expect.stringMatching(/^packages\/node-engine\/src\/internal\/utility\/composition\/pipeline\.ts:/u)])})]);
});

it.each(["EACCES","PROTOCOL"])("composition diagnostics retain safe %s and exact repository throw frame without raw payload",async errno=>{
 const records:unknown[]=[],diagnostic=compositionDiagnostic(records),error=Object.assign(new Error("secret source body /private/source https://private.example"),{code:errno,stack:`Error: secret\n at actual (${process.cwd()}/packages/persistence/src/agent-record-file.ts:48:2)\n at user (/private/user.ts:1:2)`});
 await expect(diagnostic.run(compositionStage("composition.admit"),()=>{throw error;},taskIdentity)).rejects.toBe(error);
 expect(records.at(-1)).toMatchObject({...taskIdentity,stage:"composition.admit",status:"failed",errno,frames:["packages/persistence/src/agent-record-file.ts:48:2"]});expect(JSON.stringify(records)).not.toMatch(/secret|private|https/u);
});

it("composition diagnostic writer failure never replaces the real owner rejection",async()=>{
 const original=Error("composition_operation_authority_mismatch"),diagnostic=createProductEntryAssemblyDiagnostic({executionMode:"development",e2eTest:"1",enabled:"1",repositoryRoot:process.cwd(),write(){throw Error("diagnostic sink unavailable");}})!;
 await expect(diagnostic.run(compositionStage("composition.admit"),()=>{throw original;},taskIdentity)).rejects.toBe(original);
});

it("explicit composition test fence stops before materialization after a genuine admitted setup",async()=>{
 const records:unknown[]=[],diagnostic=compositionDiagnostic(records,"1");let admitted=false,materialized=false;
 await diagnostic.run(compositionStage("composition.admit"),()=>{admitted=true;},taskIdentity);
 await expect(diagnostic.run(compositionStage("composition.reconcile"),()=>{materialized=true;return {status:"pending",stage:"composition",reason:"publication"};},taskIdentity)).rejects.toThrow("controlled_composition_admitted_setup_boundary");
 expect(admitted).toBe(true);expect(materialized).toBe(false);expect(records.at(-1)).toMatchObject({...taskIdentity,stage:"composition.reconcile",status:"failed",intentional_test_stop:true});
});

it.each([undefined,"0"])("composition observation with admit-only %s preserves the actual successful return",async flag=>{
 const records:unknown[]=[],diagnostic=compositionDiagnostic(records,flag),actual={status:"pending",stage:"composition",reason:"publication"};
 await diagnostic.run(compositionStage("composition.admit"),async()=>undefined,taskIdentity);
 expect(await diagnostic.run(compositionStage("composition.reconcile"),async()=>actual,taskIdentity)).toBe(actual);
 expect(records).toContainEqual(expect.objectContaining({...taskIdentity,stage:"composition.reconcile",status:"completed"}));
});
it("composition fence requires the same valid task's actual successful admit",async()=>{
 const records:unknown[]=[],diagnostic=compositionDiagnostic(records,"1"),result={status:"pending"};let calls=0;
 expect(await diagnostic.run("composition.reconcile",()=>{calls++;return result;},taskIdentity)).toBe(result);
 await diagnostic.run("composition.admit",()=>undefined,taskIdentity);
 expect(await diagnostic.run("composition.reconcile",()=>{calls++;return result;},{task_id:"task_foreign"})).toBe(result);
 expect(await diagnostic.run("composition.reconcile",()=>{calls++;return result;},{task_id:"/private/unsafe"})).toBe(result);
 expect(calls).toBe(3);expect(JSON.stringify(records)).not.toContain("private");
});
it("composition diagnostics preserve success when the sink fails and omit unrecognized error classification",async()=>{
 const records:unknown[]=[],diagnostic=compositionDiagnostic(records),error=Object.assign(Error("secret arbitrary guard"),{code:"secret"});
 await expect(diagnostic.run("composition.admit",()=>{throw error;},taskIdentity)).rejects.toBe(error);
 expect(records.at(-1)).toMatchObject({status:"failed",frames:[]});expect(records.at(-1)).not.toHaveProperty("errno");expect(records.at(-1)).not.toHaveProperty("guard");
 const broken=createProductEntryAssemblyDiagnostic({executionMode:"development",e2eTest:"1",enabled:"1",repositoryRoot:process.cwd(),write(){throw Error("sink");}})!;
 const result={actual:"result"};expect(await broken.run("composition.admit",()=>result,taskIdentity)).toBe(result);
});
it("binds Main render diagnostics to the actual request without changing its original failure",async()=>{
 const records:unknown[]=[],identity={request_id:`render_${"a".repeat(26)}`,correlation_id:`correlation_${"b".repeat(26)}`,task_id:`task_${"c".repeat(26)}`};
 const d=createProductEntryAssemblyDiagnostic({executionMode:"development",e2eTest:"1",enabled:"1",role:"main",repositoryRoot:process.cwd(),write:value=>records.push(value)})!;
 const error=Object.assign(new Error("secret payload"),{stack:`Error: secret\n at actual (${process.cwd()}/apps/desktop/src/main/render-window/bridge.ts:12:4)`});
 await expect(d.run("render.pool",()=>{throw error;},identity)).rejects.toBe(error);
 expect(records).toEqual([{role:"main",...identity,stage:"render.pool",status:"failed",error_type:"Error",frames:["apps/desktop/src/main/render-window/bridge.ts:12:4"]}]);
 expect(JSON.stringify(records)).not.toContain("secret");
});
it("restricts assembly diagnostics to explicit unpackaged E2E and strips messages, user paths and URLs",async()=>{
 const records:unknown[]=[];const config={executionMode:"development" as const,e2eTest:"1",enabled:"1",admitOnly:"1",repositoryRoot:process.cwd(),write:(value:unknown)=>records.push(value)};
 for(const input of [{...config,executionMode:"packaged" as const},{...config,e2eTest:undefined},{...config,enabled:undefined}])expect(createProductEntryAssemblyDiagnostic(input)).toBeUndefined();
 const d=createProductEntryAssemblyDiagnostic(config)!;
 const original=Object.assign(new TypeError("secret token https://credential.example /private/user"),{code:"secret-token",stack:`TypeError: secret\n at f (${process.cwd()}/packages/node-engine/src/internal/utility/assembly.ts:42:2)\n at secret (/private/user/file.ts:1:2)\n at remote (https://secret.example/file.js:1:2)\n at injected (${process.cwd()}/packages/node-engine/src/internal/utility/secret-token.ts:1:2)`});
 await expect(d.run("resources.host",async()=>{throw original;})).rejects.toBe(original);
 expect(records).toEqual([{stage:"resources.host",status:"failed",error_type:"TypeError",frames:["packages/node-engine/src/internal/utility/assembly.ts:42:2"]}]);
 expect(JSON.stringify(records)).not.toMatch(/secret|private|https/);
 for(let i=0;i<40;i++)await d.run("commands",async()=>1);
 expect(records).toHaveLength(32);expect(records.every(value=>Buffer.byteLength(JSON.stringify(value))<=4096)).toBe(true);
});

// These are observation contracts, not evidence that a historical completion
// callback acquired live ownership or successfully verified its publication.
const completionStages=["completion.owner","completion.delivery","completion.observe","composition.verify"] as const;
const observedCompletionStage=(stage:typeof completionStages[number])=>stage as import("../../../../packages/node-engine/src/internal/utility/product-entry-assembly-diagnostic.js").ProductEntryAssemblyStage;
const checkpointStage = "checkpoint.save" as import("../../../../packages/node-engine/src/internal/utility/product-entry-assembly-diagnostic.js").ProductEntryAssemblyStage;
it.each(["producer_checkpoint_publication_mismatch", "producer_checkpoint_runtime_owner_mismatch", "composition_operation_authority_mismatch"])("checkpoint observation preserves the original %s before pipeline error redaction", async guard => {
 const records:unknown[]=[],diagnostic=compositionDiagnostic(records),error=Object.assign(Error(guard),{stack:`Error: private payload\n at original (${process.cwd()}/packages/node-engine/src/internal/utility/composition/producer-checkpoint-store.ts:19:2)`});
 await expect(diagnostic.run(checkpointStage,()=>{throw error;},taskIdentity)).rejects.toBe(error);
 expect(records[0]).toEqual({...taskIdentity,stage:"checkpoint.save",status:"started"});
 expect(records.at(-1)).toMatchObject({...taskIdentity,stage:"checkpoint.save",status:"failed",guard:guard==="composition_operation_authority_mismatch"?"operation_authority_mismatch":guard,frames:["packages/node-engine/src/internal/utility/composition/producer-checkpoint-store.ts:19:2"]});
 expect(JSON.stringify(records)).not.toMatch(/private|payload/u);
});
it("checkpoint observation sink failures preserve original success and storage rejection",async()=>{
 const error=Object.assign(Error("private source payload"),{name:"StorageFailure",code:"STORAGE_FAILED"}),diagnostic=createProductEntryAssemblyDiagnostic({executionMode:"development",e2eTest:"1",enabled:"1",repositoryRoot:process.cwd(),write(){throw Error("sink failed");}})!;
 const result={original:true};expect(await diagnostic.run(checkpointStage,()=>result,taskIdentity)).toBe(result);
 await expect(diagnostic.run(checkpointStage,()=>{throw error;},taskIdentity)).rejects.toBe(error);
});
it.each([false,true])("checkpoint frame-resolution failure preserves the original rejection with exhausted=%s",async exhausted=>{
 const records:unknown[]=[],diagnostic=compositionDiagnostic(records);
 if(exhausted)for(let i=0;i<16;i++)await diagnostic.run(checkpointStage,()=>i,taskIdentity);
 const original=Object.assign(Error("producer_checkpoint_publication_mismatch"),{stack:`Error: private\n at original (${process.cwd()}/packages/node-engine/src/internal/utility/composition/producer-checkpoint-store.ts:19:2)`});
 const operation=vi.fn(()=>{throw original;});
 frameResolution.calls=0;frameResolution.failure=Error("diagnostic frame path disappeared");
 try{
  await expect(diagnostic.run(checkpointStage,operation,taskIdentity)).rejects.toBe(original);
  expect(operation).toHaveBeenCalledOnce();
  expect(frameResolution.calls).toBe(exhausted?0:1);
  expect(records).toHaveLength(exhausted?32:1);
  expect(JSON.stringify(records)).not.toMatch(/private|disappeared/u);
 }finally{frameResolution.failure=undefined;frameResolution.calls=0;}
});
it.each(completionStages)("completion observation %s includes start and the unchanged actual return",async stage=>{
 const records:unknown[]=[],diagnostic=compositionDiagnostic(records),actual={original:true};
 expect(await diagnostic.run(observedCompletionStage(stage),()=>actual,taskIdentity)).toBe(actual);
 expect(records).toEqual([{...taskIdentity,stage,status:"started"},{...taskIdentity,stage,status:"completed"}]);
});
it("completion observation saves a safe native/static guard and exact throw frame while rethrowing the identical object",async()=>{
 const records:unknown[]=[],diagnostic=compositionDiagnostic(records),error=Object.assign(Error("execution_owner_expired"),{code:"NATIVE_FS_GUARD_FAILED",name:"NativeFsGuardClientError",stack:`NativeFsGuardClientError: source body secret\n at original (${process.cwd()}/packages/node-engine/src/execution-ownership.ts:29:2)\n at user (/private/user.ts:1:2)`});
 await expect(diagnostic.run(observedCompletionStage("completion.owner"),()=>{throw error;},taskIdentity)).rejects.toBe(error);
 expect(records.at(-1)).toEqual({...taskIdentity,stage:"completion.owner",status:"failed",error_type:"NativeFsGuardClientError",frames:["packages/node-engine/src/execution-ownership.ts:29:2"],guard:"execution_owner_expired",native_guard:"NATIVE_FS_GUARD_FAILED"});
 expect(JSON.stringify(records)).not.toMatch(/secret|private|source body/u);
});
it("completion observation sink failure preserves both the successful value and exact publication rejection",async()=>{
 const original=Error("Completed composition original source receipt missing"),diagnostic=createProductEntryAssemblyDiagnostic({executionMode:"development",e2eTest:"1",enabled:"1",repositoryRoot:process.cwd(),write(){throw Error("diagnostic sink unavailable");}})!;
 await expect(diagnostic.run(observedCompletionStage("composition.verify"),()=>{throw original;},taskIdentity)).rejects.toBe(original);
 const actual={original:true};expect(await diagnostic.run(observedCompletionStage("composition.verify"),()=>actual,taskIdentity)).toBe(actual);
});
it("independent assembly and completion streams each retain their fixed32 records and privacy bound without resetting",async()=>{
 const assembly:unknown[]=[],completion:unknown[]=[],first=compositionDiagnostic(assembly),second=compositionDiagnostic(completion);
 for(let i=0;i<40;i++)await first.run("commands",()=>i);
 for(let i=0;i<40;i++)await second.run(observedCompletionStage("composition.verify"),()=>i,taskIdentity);
 expect(assembly).toHaveLength(32);expect(completion).toHaveLength(32);
 expect(completion[0]).toEqual({...taskIdentity,stage:"composition.verify",status:"started"});
 expect([...assembly,...completion].every(value=>Buffer.byteLength(JSON.stringify(value))<=4096)).toBe(true);
 await first.run("commands",()=>true);await second.run(observedCompletionStage("completion.observe"),()=>true,taskIdentity);
 expect(assembly).toHaveLength(32);expect(completion).toHaveLength(32);
});
it("completion observation waits for actual ownership then delivery and observation and stops on the original first error",async()=>{
 const records:unknown[]=[],diagnostic=compositionDiagnostic(records),order:string[]=[],original=Error("execution_owner_expired");
 const callback=async()=>{
  await diagnostic.run(observedCompletionStage("completion.owner"),()=>{order.push("owner");throw original;},taskIdentity);
  await diagnostic.run(observedCompletionStage("completion.delivery"),()=>{order.push("delivery");},taskIdentity);
  await diagnostic.run(observedCompletionStage("completion.observe"),()=>{order.push("observe");},taskIdentity);
 };
 await expect(callback()).rejects.toBe(original);expect(order).toEqual(["owner"]);
 expect(records).toEqual([{...taskIdentity,stage:"completion.owner",status:"started"},expect.objectContaining({stage:"completion.owner",status:"failed",guard:"execution_owner_expired"})]);
});
