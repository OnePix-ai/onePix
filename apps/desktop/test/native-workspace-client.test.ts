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
