import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { NativeWorkspaceClient } from "../src/native-fs-guard/workspace-client.js";

it("sends commit only after admission and returns committed receipt even after cancellation", async () => {
  const input = new PassThrough(), output = new PassThrough(), stderr = new PassThrough();
  const controller = new AbortController();
  const frames: Record<string, unknown>[] = [];
  const operation_id = "a".repeat(64), binding_sha256 = "b".repeat(64);
  let admitted = false;
  input.on("data", bytes => {
    const frame = JSON.parse(String(bytes)); frames.push(frame);
    if (frame.type === "prepare") output.write(JSON.stringify({ schema_version: 2, type: "prepared", operation_id, binding_sha256 }) + "\n");
    if (frame.type === "commit") {
      expect(admitted).toBe(true); controller.abort();
      output.write(JSON.stringify({ schema_version: 2, type: "result", operation_id, binding_sha256, status: "committed", sha256: "c".repeat(64), byte_count: 5 }) + "\n");
    }
  });
  const client = new NativeWorkspaceClient({ leaseRoot: "/private/leases", resolver: {
    resolveForClient: async () => ({}), launchForClient: async () => ({ input, output, stderr, kill: () => true, waitForExit: async () => ({ code: 0, signal: null }), waitForClose: async () => ({ code: 0, signal: null }) }),
  } });
  const receipt = await client.mutate({ project_root: "/actual/root", root_identity: "nfi1:windows:ffffffffffffffff:ffffffffffffffffffffffffffffffff", lease_id: "project_01k00000000000000000000000", operation_id, binding_sha256, operation: "write", path: "notes.txt", source_kind: "file", expected_sha256: null, text: "hello" }, async () => { admitted = true; }, controller.signal);
  expect(receipt.status).toBe("committed");
  expect(frames.map(frame => frame.type)).toEqual(["prepare", "commit"]);
  expect(frames[0]).not.toHaveProperty("project_root");
});

it("joins original native close after early exit before completing the transport operation", async () => {
  const input = new PassThrough(), output = new PassThrough(), stderr = new PassThrough();
  const exited = Promise.withResolvers<{ code: number; signal: null }>();
  const childClosed = Promise.withResolvers<{ code: number; signal: null }>();
  const closed = Promise.withResolvers<void>();
  const operation_id = "a".repeat(64), binding_sha256 = "b".repeat(64);
  input.on("data", bytes => {
    const frame = JSON.parse(String(bytes));
    if (frame.type === "lookup") output.write(JSON.stringify({ schema_version: 2, type: "result", operation_id, binding_sha256, status: "missing", sha256: null, byte_count: 0 }) + "\n");
  });
  const client = new NativeWorkspaceClient({ leaseRoot: "/private/leases", resolver: {
    resolveForClient: async () => ({}), launchForClient: async () => ({ input, output, stderr, kill: () => { closed.resolve(); return true; }, waitForExit: () => exited.promise, waitForClose: () => childClosed.promise }),
  } });
  let completed = false;
  const pending = client.lookup({ project_root: "/actual/root", root_identity: "nfi1:windows:ffffffffffffffff:ffffffffffffffffffffffffffffffff", lease_id: "project_01k00000000000000000000000", operation_id, binding_sha256 }, new AbortController().signal).then(result => { completed = true; return result; });
  await closed.promise; await Promise.resolve(); await Promise.resolve();
  expect(completed).toBe(false);
  exited.resolve({ code: 0, signal: null });
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(completed).toBe(false);
  childClosed.resolve({ code: 0, signal: null });
  expect(await pending).toMatchObject({ status: "missing" });
});

it("finishes the owned stream when prepare returns bound original evidence before content admission", async () => {
  const input = new PassThrough(), output = new PassThrough(), stderr = new PassThrough();
  const operation_id = "a".repeat(64), binding_sha256 = "b".repeat(64); let consumed = false; let commits = 0;
  input.on("data", bytes => {
    const frame = JSON.parse(String(bytes));
    if (frame.type === "prepare") output.write(JSON.stringify({ schema_version: 2, type: "result", operation_id, binding_sha256, status: "retained", sha256: "c".repeat(64), byte_count: 5 }) + "\n");
    if (frame.type === "commit") commits++;
  });
  const client = new NativeWorkspaceClient({ leaseRoot: "/private/leases", resolver: { resolveForClient: async () => ({}), launchForClient: async () => ({ input, output, stderr, kill: () => true, waitForExit: async () => ({ code: 0, signal: null }), waitForClose: async () => ({ code: 0, signal: null }) }) } });
  const result = await client.mutate({ project_root: "/actual/root", root_identity: "nfi1:windows:ffffffffffffffff:ffffffffffffffffffffffffffffffff", lease_id: "project_01k00000000000000000000000", operation_id, binding_sha256, operation: "write", path: "voice.wav", source_kind: "file", expected_sha256: null, content: { byte_count: 5, sha256: "c".repeat(64), chunks: async function* () { yield Buffer.from("hello"); consumed = true; } } }, async () => { throw Error("no new effect"); }, new AbortController().signal);
  expect(result.status).toBe("retained"); expect(consumed).toBe(true); expect(commits).toBe(0);
});

it("retains original close after the existing kill deadline and reports exit unknown", async () => {
  vi.useFakeTimers();
  const input = new PassThrough(), output = new PassThrough(), stderr = new PassThrough();
  const childClosed = Promise.withResolvers<{ code: number; signal: "SIGKILL" }>();
  const closing = Promise.withResolvers<void>();
  const kill = vi.fn(() => { closing.resolve(); return true; });
  const operation_id = "a".repeat(64), binding_sha256 = "b".repeat(64);
  input.on("data", bytes => {
    if (JSON.parse(String(bytes)).type === "lookup") {
      output.write(JSON.stringify({ schema_version: 2, type: "result", operation_id,
        binding_sha256, status: "missing", sha256: null, byte_count: 0 }) + "\n");
    }
  });
  const client = new NativeWorkspaceClient({ leaseRoot: "/private/leases", resolver: {
    resolveForClient: async () => ({}), launchForClient: async () => ({ input, output, stderr, kill,
      waitForExit: async () => ({ code: 0, signal: null }), waitForClose: () => childClosed.promise }),
  } });
  let settled = false;
  const pending = client.lookup({ project_root: "/actual/root", root_identity: "nfi1:windows:ffffffffffffffff:ffffffffffffffffffffffffffffffff",
    lease_id: "project_01k00000000000000000000000", operation_id, binding_sha256 },
    new AbortController().signal).then(
      () => { settled = true; return Error("unexpected success"); },
      error => { settled = true; return error as Error; },
    );
  try {
    await closing.promise;
    await vi.advanceTimersByTimeAsync(5000);
    expect(kill).toHaveBeenLastCalledWith("SIGKILL");
    expect(settled).toBe(false);
    childClosed.resolve({ code: 1, signal: "SIGKILL" });
    expect(await pending).toMatchObject({ message: "workspace_native_exit_unknown" });
  } finally {
    childClosed.resolve({ code: 1, signal: "SIGKILL" });
    await pending;
    vi.useRealTimers();
  }
});


it("does not forget original native EOF while awaiting admission",async()=>{
 vi.useFakeTimers();
 const input=new PassThrough(),output=new PassThrough(),stderr=new PassThrough();
 const operation_id="a".repeat(64),binding_sha256="b".repeat(64),frames:Record<string,unknown>[]=[];
 const admitted=Promise.withResolvers<void>();let outcome="pending",caught:unknown;
 input.on("data",bytes=>{const frame=JSON.parse(String(bytes));frames.push(frame);if(frame.type==="prepare")output.write(JSON.stringify({schema_version:2,type:"prepared",operation_id,binding_sha256})+"\n");});
 const client=new NativeWorkspaceClient({leaseRoot:"/private/leases",resolver:{resolveForClient:async()=>({}),launchForClient:async()=>({input,output,stderr,kill:()=>true,waitForExit:async()=>({code:1,signal:null}),waitForClose:async()=>({code:1,signal:null})})}});
 const pending=client.mutate({project_root:"/actual/root",root_identity:"nfi1:windows:ffffffffffffffff:ffffffffffffffffffffffffffffffff",lease_id:"project_01k00000000000000000000000",operation_id,binding_sha256,operation:"write",path:"notes.txt",source_kind:"file",expected_sha256:null,text:"hello"},async()=>{await new Promise<void>(resolve=>{output.once("end",resolve);output.end();});admitted.resolve();},new AbortController().signal).then(()=>{outcome="succeeded";},error=>{outcome="unknown";caught=error;});
 try{
  await admitted.promise;
  for(let i=0;i<20;i++)await Promise.resolve();
  expect(outcome).toBe("unknown");expect(caught).toMatchObject({message:"workspace_native_outcome_unknown"});expect(frames.map(frame=>frame.type)).toEqual(["prepare"]);
 }finally{await vi.advanceTimersByTimeAsync(600000);await pending;vi.useRealTimers();}
});

it("consumes a queued original terminal receipt when native output then ends",async()=>{
 const input=new PassThrough(),output=new PassThrough(),stderr=new PassThrough();
 const operation_id="a".repeat(64),binding_sha256="b".repeat(64);
 input.on("data",bytes=>{const frame=JSON.parse(String(bytes));if(frame.type==="prepare")output.end(JSON.stringify({schema_version:2,type:"result",operation_id,binding_sha256,status:"retained",sha256:null,byte_count:0})+"\n");});
 const client=new NativeWorkspaceClient({leaseRoot:"/private/leases",resolver:{resolveForClient:async()=>({}),launchForClient:async()=>({input,output,stderr,kill:()=>true,waitForExit:async()=>({code:0,signal:null}),waitForClose:async()=>({code:0,signal:null})})}});
 expect(await client.mutate({project_root:"/actual/root",root_identity:"nfi1:windows:ffffffffffffffff:ffffffffffffffffffffffffffffffff",lease_id:"project_01k00000000000000000000000",operation_id,binding_sha256,operation:"write",path:"notes.txt",source_kind:"file",expected_sha256:null,text:"hello"},async()=>{throw Error("No new admission");},new AbortController().signal)).toMatchObject({status:"retained"});
});


it.each(["commit","denied","aborted"] as const)("keeps only the original native prepared admission alive for %s",async outcome=>{
 const {mkdtemp,mkdir,realpath,readFile}=await import("node:fs/promises");
 const {tmpdir}=await import("node:os");const {join,resolve}=await import("node:path");
 const {NativeFsGuardResolver}=await import("../src/native-fs-guard/resolver.js");const {nativeFsGuardTarget}=await import("../src/native-fs-guard/startup.js");
 const base=await realpath(await mkdtemp(join(tmpdir(),"native-admission-")));const root=join(base,"root"),leases=join(base,"leases");await mkdir(root);await mkdir(leases);
 const target=nativeFsGuardTarget(process.platform,process.arch),resolver=new NativeFsGuardResolver({platform:process.platform,target,executionMode:"development",resourcesRoot:resolve(".cache/native-fs-guard",target)}),controller=new AbortController(),frames:Record<string,unknown>[]=[];
 const client=new NativeWorkspaceClient({leaseRoot:leases,resolver:{resolveForClient:identity=>resolver.resolveForClient(identity),launchForClient:async(...args)=>{const child=await resolver.launchForClient(...args);const write=child.input.write.bind(child.input);child.input.write=((...values:Parameters<typeof write>)=>{frames.push(JSON.parse(String(values[0])));return write(...values);}) as typeof child.input.write;return child;}}});
 const {NativeSourceClient}=await import("../../../packages/node-engine/src/internal/native-fs-guard/source-client.js");const binding={project_root:root,root_identity:await new NativeSourceClient(resolver).root(root),lease_id:"original-native-admission",operation_id:"a".repeat(64),binding_sha256:"b".repeat(64)};
 try{
  const mutation=client.mutate({...binding,operation:"write",path:"note.txt",source_kind:"file",expected_sha256:null,text:"Original note"},async()=>{
   await new Promise<void>(resolve=>setTimeout(resolve,2300));
   expect(frames.filter(frame=>frame.type==="keepalive").length).toBeGreaterThanOrEqual(3);
   expect(frames.filter(frame=>frame.type==="keepalive").every(frame=>frame.operation_id===binding.operation_id&&frame.binding_sha256===binding.binding_sha256)).toBe(true);
   await expect(readFile(join(root,"note.txt"))).rejects.toMatchObject({code:"ENOENT"});
   if(outcome==="denied")throw Error("Original admission denied");if(outcome==="aborted")controller.abort(Error("Original admission cancelled"));
  },controller.signal);
  if(outcome==="commit"){
   const result=await mutation;expect(result.status).toBe("committed");expect(await readFile(join(root,"note.txt"),"utf8")).toBe("Original note");
   const settled=frames.length;await new Promise<void>(resolve=>setTimeout(resolve,550));expect(frames.length).toBe(settled);
   expect(await client.lookup(binding,new AbortController().signal)).toEqual({...result,status:"exact-effect-proof"});expect(frames.filter(frame=>frame.type==="commit")).toHaveLength(1);
  }else{
   await expect(mutation).rejects.toThrow(outcome==="denied"?"Original admission denied":"Original admission cancelled");
   expect(frames.some(frame=>frame.type==="commit")).toBe(false);await expect(readFile(join(root,"note.txt"))).rejects.toMatchObject({code:"ENOENT"});
   const settled=frames.length;await new Promise<void>(resolve=>setTimeout(resolve,550));expect(frames.length).toBe(settled);
  }
 }finally{controller.abort();/* Preserve this unit's original fixture, including failures. */}
},15000);


it.each(["denied","aborted"] as const)("stops the bound admission keepalive before %s original commit",async outcome=>{
 vi.useFakeTimers();const input=new PassThrough(),output=new PassThrough(),stderr=new PassThrough(),controller=new AbortController();
 const operation_id="a".repeat(64),binding_sha256="b".repeat(64),frames:Record<string,unknown>[]=[],started=Promise.withResolvers<void>(),settle=Promise.withResolvers<void>();
 input.on("data",bytes=>{const frame=JSON.parse(String(bytes));frames.push(frame);if(frame.type==="prepare")output.write(JSON.stringify({schema_version:2,type:"prepared",operation_id,binding_sha256})+"\n");});
 const client=new NativeWorkspaceClient({leaseRoot:"/private/leases",resolver:{resolveForClient:async()=>({}),launchForClient:async()=>({input,output,stderr,kill:()=>true,waitForExit:async()=>({code:1,signal:null}),waitForClose:async()=>({code:1,signal:null})})}});
 const running=client.mutate({project_root:"/actual/root",root_identity:"nfi1:windows:ffffffffffffffff:ffffffffffffffffffffffffffffffff",lease_id:"project_01k00000000000000000000000",operation_id,binding_sha256,operation:"write",path:"note.txt",source_kind:"file",expected_sha256:null,text:"hello"},async()=>{started.resolve();await settle.promise;},controller.signal).then(()=>({message:"unexpected success"}),error=>error as Error);
 try{
  await started.promise;await vi.advanceTimersByTimeAsync(1500);
  expect(frames.filter(frame=>frame.type==="keepalive")).toEqual(Array(3).fill({schema_version:2,type:"keepalive",operation_id,binding_sha256}));
  if(outcome==="aborted"){controller.abort(Error("Original admission cancelled"));settle.resolve();}else settle.reject(Error("Original admission denied"));
  expect(await running).toMatchObject({message:outcome==="aborted"?"Original admission cancelled":"Original admission denied"});
  const stopped=frames.length;await vi.advanceTimersByTimeAsync(2000);expect(frames.length).toBe(stopped);expect(frames.some(frame=>frame.type==="commit")).toBe(false);
 }finally{settle.resolve();controller.abort();await vi.advanceTimersByTimeAsync(600000);await running;vi.useRealTimers();}
});


it.each(["accepted","revoked"] as const)("re-admits %s original reconcile only after native lease-ready and waits for close",async admission=>{
 const input=new PassThrough(),output=new PassThrough(),stderr=new PassThrough();
 const operation_id="a".repeat(64),binding_sha256="b".repeat(64),frames:Record<string,unknown>[]=[];
 const close=Promise.withResolvers<{code:number;signal:null}>(),closing=Promise.withResolvers<void>();let admitted=false,settled=false;
 input.on("data",bytes=>{const frame=JSON.parse(String(bytes));frames.push(frame);
  if(frame.type==="reconcile")output.write(JSON.stringify({schema_version:2,type:"reconcile_ready",operation_id,binding_sha256})+"\n");
  if(frame.type==="complete_reconcile"){expect(admitted).toBe(true);output.write(JSON.stringify({schema_version:2,type:"result",operation_id,binding_sha256,status:"committed",sha256:"c".repeat(64),byte_count:8})+"\n");}
 });
 const client=new NativeWorkspaceClient({leaseRoot:"/private/leases",resolver:{resolveForClient:async()=>({}),launchForClient:async()=>({input,output,stderr,kill:()=>{closing.resolve();return true;},waitForExit:async()=>({code:0,signal:null}),waitForClose:()=>close.promise})}});
 const pending=client.reconcile({project_root:"/actual/root",root_identity:"nfi1:windows:ffffffffffffffff:ffffffffffffffffffffffffffffffff",lease_id:"original",operation_id,binding_sha256},async()=>{
  expect(frames.map(frame=>frame.type)).toEqual(["reconcile"]);if(admission==="revoked")throw Error("original grant revoked");admitted=true;
 },new AbortController().signal).then(value=>{settled=true;return value;},error=>{settled=true;return error as Error;});
 await closing.promise;expect(settled).toBe(false);close.resolve({code:0,signal:null});
 if(admission==="accepted"){expect(await pending).toMatchObject({status:"committed"});expect(frames.map(frame=>frame.type)).toEqual(["reconcile","complete_reconcile"]);}
 else{expect(await pending).toMatchObject({message:"original grant revoked"});expect(frames.map(frame=>frame.type)).toEqual(["reconcile"]);}
});


it.each(["valid","foreign-owner","foreign-witness","truncated","ordinary-receipt","duplicate-entry"] as const)("keeps the original native history protocol separate with %s frames",async variant=>{
 const input=new PassThrough(),output=new PassThrough(),stderr=new PassThrough(),frames:Record<string,unknown>[]=[],controller=new AbortController();let launches=0,closes=0;
 const identity="nfi1:windows:ffffffffffffffff:ffffffffffffffffffffffffffffffff",operation_id="a".repeat(64),binding_sha256="b".repeat(64);
 const owner={session_id:"task_session_original",task_id:"task_original",action_id:"move_original",command_sha256:"c".repeat(64)},witness={schema_version:1 as const,custody_root_identity:identity,custody_namespace_identity:identity,record_identity:identity,record_sha256:"d".repeat(64),operation_id,binding_sha256};
 const entry={operation_id,binding_sha256,owner,witness,current_trash:false};
 const receipt={schema_version:2,type:"result",operation_id,binding_sha256,status:"committed",sha256:"e".repeat(64),byte_count:8};
 input.on("data",bytes=>{const frame=JSON.parse(String(bytes));frames.push(frame);const proof={operation_id,binding_sha256,owner:{...owner},witness:{...witness},source_identity:identity,target_identity:identity,operation:"move",path:"a.txt",destination:"b.txt",trash_operation_id:null,receipt,current_trash:false};if(variant==="foreign-owner")proof.owner.action_id="foreign";if(variant==="foreign-witness")proof.witness.record_sha256="f".repeat(64);
 if(variant==="truncated"){output.end('{"schema_version":1');return;}output.write(JSON.stringify(variant==="ordinary-receipt"?receipt:{schema_version:1,type:"historical-transition-proof",root_identity:identity,lease_id:"project_a",proofs:[proof]})+"\n");});
 const client=new NativeWorkspaceClient({leaseRoot:"/private/leases",resolver:{resolveForClient:async()=>({}),launchForClient:async()=>{launches++;return {input,output,stderr,kill:()=>true,waitForExit:async()=>({code:0,signal:null}),waitForClose:async()=>{closes++;return {code:0,signal:null};}};}}});
 const request={project_root:"/actual/root",root_identity:identity,lease_id:"project_a",entries:variant==="duplicate-entry"?[entry,entry]:[entry]};
 if(variant==="valid"){const proofs=await client.history(request,controller.signal);expect(proofs[0]?.receipt).toEqual({schema_version:1,operation_id,binding_sha256,status:"committed",sha256:"e".repeat(64),byte_count:8});}
 else await expect(client.history(request,controller.signal)).rejects.toThrow();
 expect(frames.map(frame=>frame.type)).toEqual(variant==="duplicate-entry"?[]:["observe_workspace_history"]);expect(launches).toBe(variant==="duplicate-entry"?0:1);expect(closes).toBe(launches);
});
it("aborts an unfinished history read and joins its original native close without an admission frame",async()=>{
 const input=new PassThrough(),output=new PassThrough(),stderr=new PassThrough(),started=Promise.withResolvers<void>(),closed=Promise.withResolvers<{code:number;signal:null}>(),controller=new AbortController();let settled=false;const frames:unknown[]=[];
 input.on("data",bytes=>{frames.push(JSON.parse(String(bytes)));started.resolve();});
 const client=new NativeWorkspaceClient({leaseRoot:"/private/leases",resolver:{resolveForClient:async()=>({}),launchForClient:async()=>({input,output,stderr,kill:()=>true,waitForExit:async()=>({code:0,signal:null}),waitForClose:()=>closed.promise})}});
 const identity="nfi1:windows:ffffffffffffffff:ffffffffffffffffffffffffffffffff",operation_id="a".repeat(64),binding_sha256="b".repeat(64);
 const pending=client.history({project_root:"/actual/root",root_identity:identity,lease_id:"project_a",entries:[{operation_id,binding_sha256,owner:{session_id:"s",task_id:"t",action_id:"a",command_sha256:"c".repeat(64)},witness:{schema_version:1,custody_root_identity:identity,custody_namespace_identity:identity,record_identity:identity,record_sha256:"d".repeat(64),operation_id,binding_sha256},current_trash:false}]},controller.signal).then(()=>{settled=true;return "success";},error=>{settled=true;return String(error);});
 await started.promise;controller.abort();await Promise.resolve();await Promise.resolve();expect(settled).toBe(false);closed.resolve({code:0,signal:null});expect(await pending).toContain("workspace_native_cancelled");expect(frames).toHaveLength(1);
});

it("rejects history cancelled after full proof only after the original held close settles",async()=>{
 const input=new PassThrough(),output=new PassThrough(),stderr=new PassThrough();
 const closing=Promise.withResolvers<void>(),closed=Promise.withResolvers<{code:number;signal:null}>(),controller=new AbortController();
 const frames:Record<string,unknown>[]=[];let settled=false,closeCalls=0;
 const identity="nfi1:windows:ffffffffffffffff:ffffffffffffffffffffffffffffffff",operation_id="a".repeat(64),binding_sha256="b".repeat(64);
 const owner={session_id:"task_session_original",task_id:"task_original",action_id:"move_original",command_sha256:"c".repeat(64)};
 const witness={schema_version:1 as const,custody_root_identity:identity,custody_namespace_identity:identity,record_identity:identity,record_sha256:"d".repeat(64),operation_id,binding_sha256};
 input.on("data",bytes=>{
  const frame=JSON.parse(String(bytes));frames.push(frame);
  output.end(JSON.stringify({schema_version:1,type:"historical-transition-proof",root_identity:identity,lease_id:"project_original",proofs:[{operation_id,binding_sha256,owner,witness,source_identity:identity,target_identity:identity,operation:"move",path:"a.txt",destination:"b.txt",trash_operation_id:null,current_trash:false,receipt:{schema_version:2,type:"result",operation_id,binding_sha256,status:"committed",sha256:"e".repeat(64),byte_count:8}}]})+"\n");
 });
 const client=new NativeWorkspaceClient({leaseRoot:"/private/leases",resolver:{resolveForClient:async()=>({}),launchForClient:async()=>({input,output,stderr,kill:()=>true,waitForExit:async()=>({code:0,signal:null}),waitForClose:()=>{closeCalls++;closing.resolve();return closed.promise;}})}});
 const reason=Error("history aborted during original close");
 const pending=client.history({project_root:"/actual/root",root_identity:identity,lease_id:"project_original",entries:[{operation_id,binding_sha256,owner,witness,current_trash:false}]},controller.signal).then(value=>{settled=true;return {kind:"resolved" as const,value};},error=>{settled=true;return {kind:"rejected" as const,error};});
 await closing.promise;expect(closeCalls).toBe(1);expect(settled).toBe(false);
 controller.abort(reason);await Promise.resolve();await Promise.resolve();expect(settled).toBe(false);
 closed.resolve({code:0,signal:null});const result=await pending;
 expect(result.kind).toBe("rejected");if(result.kind==="rejected")expect(result.error).toBe(reason);
 expect(closeCalls).toBe(1);expect(frames.map(frame=>frame.type)).toEqual(["observe_workspace_history"]);
});

// Controlled transport units: these fabricated frames test only strict client framing, not Native custody.
it.each(["valid","owner","witness","receipt","extra","truncated","duplicate","late","abort"] as const)("keeps directory setup read existing-only and joins close for %s transport",async variant=>{
 const input=new PassThrough(),output=new PassThrough(),stderr=new PassThrough(),controller=new AbortController(),closing=Promise.withResolvers<void>(),closed=Promise.withResolvers<{code:number;signal:null}>();
 const frames:Record<string,unknown>[]=[];let settled=false;
 const identity="nfi1:windows:ffffffffffffffff:ffffffffffffffffffffffffffffffff",operation_id="a".repeat(64),binding_sha256="b".repeat(64);
 const setup={schema_version:1 as const,kind:"trial-directory-setup" as const,owner:{session_id:"session",task_id:"task",action_id:"setup",command_sha256:"c".repeat(64)},trial_id:"trial",original_owner_digest:"d".repeat(64),trial_action_id:"trial-action",trial_operation_id:"trial-operation",candidate_sha256:"e".repeat(64),page_sha256:"f".repeat(64),path:"scratch"};
 const witness={schema_version:1 as const,kind:"directory-setup-witness" as const,custody:{schema_version:1 as const,custody_root_identity:identity,custody_namespace_identity:identity,record_identity:identity,record_sha256:"d".repeat(64),operation_id,binding_sha256},root_identity:identity,path:"scratch",target_identity:identity,parents:[],parent_identity:identity};
 const guard={schema_version:1 as const,kind:"trial-directory-setup-guard" as const,setup,witness};
 input.on("data",bytes=>{frames.push(JSON.parse(String(bytes)));const proof={schema_version:1,kind:"historical-directory-setup-proof",guard:structuredClone(guard),receipt:{schema_version:2,type:"result",operation_id,binding_sha256,status:"committed",sha256:null,byte_count:0}};
  if(variant==="owner")proof.guard.setup.owner.action_id="foreign";if(variant==="witness")proof.guard.witness.custody.record_sha256="e".repeat(64);if(variant==="receipt")proof.receipt.status="retained";
  const frame={schema_version:1,type:"historical-directory-setup-proof",root_identity:identity,lease_id:"original",proof,...(variant==="extra"?{extra:true}:{})};
  if(variant==="truncated"){output.end('{"schema_version":1');return;}
  output.write(JSON.stringify(frame)+"\n");if(variant==="duplicate")output.write(JSON.stringify(frame)+"\n");
 });
 const client=new NativeWorkspaceClient({leaseRoot:"/private/leases",resolver:{resolveForClient:async()=>({}),launchForClient:async()=>({input,output,stderr,kill:()=>true,waitForExit:async()=>({code:0,signal:null}),waitForClose:()=>{closing.resolve();return closed.promise;}})}});
 const pending=client.trialSetup({project_root:"/actual/root",root_identity:identity,lease_id:"original",guard},controller.signal).then(value=>{settled=true;return {ok:true as const,value};},error=>{settled=true;return {ok:false as const,error};});
 await closing.promise;expect(settled).toBe(false);if(variant==="late")output.write("unexpected late bytes");if(variant==="abort")controller.abort(Error("cancelled after proof"));closed.resolve({code:0,signal:null});
 const result=await pending;expect(result.ok).toBe(variant==="valid");if(result.ok)expect(result.value).toEqual({schema_version:1,kind:"historical-directory-setup-proof",guard,receipt:{schema_version:1,operation_id,binding_sha256,status:"committed",sha256:null,byte_count:0}});
 expect(frames.map(frame=>frame.type)).toEqual(["observe_trial_setup"]);expect(frames[0]).not.toHaveProperty("project_root");
});

it.each(["revoked","cancelled"] as const)("has zero visible guarded trial write after %s real Native admission",async outcome=>{
 const {mkdtemp,mkdir,realpath,readFile}=await import("node:fs/promises"),{tmpdir}=await import("node:os"),{join,resolve}=await import("node:path");
 const {NativeFsGuardResolver}=await import("../src/native-fs-guard/resolver.js"),{nativeFsGuardTarget}=await import("../src/native-fs-guard/startup.js"),{NativeSourceClient}=await import("../../../packages/node-engine/src/internal/native-fs-guard/source-client.js");
 const base=await realpath(await mkdtemp(join(tmpdir(),"native-trial-setup-admission-"))),root=join(base,"root"),leaseRoot=join(base,"leases");await mkdir(root);await mkdir(leaseRoot);
 const target=nativeFsGuardTarget(process.platform,process.arch),resolver=new NativeFsGuardResolver({platform:process.platform,target,executionMode:"development",resourcesRoot:resolve(".cache/native-fs-guard",target)}),client=new NativeWorkspaceClient({leaseRoot,resolver});
 const root_identity=await new NativeSourceClient(resolver).root(root),binding={project_root:root,root_identity,lease_id:"trial-original",operation_id:"a".repeat(64),binding_sha256:"b".repeat(64)},signal=new AbortController().signal;
 const setup={schema_version:1 as const,kind:"trial-directory-setup" as const,owner:{session_id:"session",task_id:"task",action_id:"setup",command_sha256:"c".repeat(64)},trial_id:"trial",original_owner_digest:"d".repeat(64),trial_action_id:"trial-action",trial_operation_id:"trial-operation",candidate_sha256:"e".repeat(64),page_sha256:"f".repeat(64),path:"scratch"};
 const completed=await client.mutate({...binding,operation:"mkdir",source_kind:"directory",path:"scratch",expected_sha256:null,trial_setup:setup},async()=>{},signal);expect(completed.status).toBe("committed");expect(completed.setup_witness).toBeDefined();
 const guard={schema_version:1 as const,kind:"trial-directory-setup-guard" as const,setup,witness:completed.setup_witness!};expect((await client.trialSetup({...binding,guard},signal)).guard).toEqual(guard);
 const controller=new AbortController();let admitted=0;
 await expect(client.mutate({...binding,operation_id:"c".repeat(64),binding_sha256:"d".repeat(64),operation:"write",source_kind:"file",path:"scratch/note.txt",expected_sha256:null,text:"Original method proof",trial_setup_guard:guard},async()=>{admitted++;await expect(readFile(join(root,"scratch/note.txt"))).rejects.toMatchObject({code:"ENOENT"});if(outcome==="revoked")throw Error("current trial owner revoked");controller.abort(Error("current trial cancelled"));},controller.signal)).rejects.toThrow(outcome==="revoked"?"current trial owner revoked":"current trial cancelled");
 expect(admitted).toBe(1);await expect(readFile(join(root,"scratch/note.txt"))).rejects.toMatchObject({code:"ENOENT"});expect((await client.trialSetup({...binding,guard},signal)).guard).toEqual(guard);
 // Preserve original setup, protected records and failed operation slot.
},15000);
