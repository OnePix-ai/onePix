import {it,expect} from "vitest";
import {mkdtemp,realpath,mkdir,writeFile,readdir} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {readNativeWorkspaceRegistration,registerNativeGlobalWorkspace} from "../src/native-workspace-registration.js";
import {configureAgentRecordLeasePort} from "../src/agent-record-lease.js";
const identity="nfi1:windows:ffffffffffffffff:fedcba98765432100123456789abcdef";
it.each(["empty","lock","tmp"])("existing %s initial namespace refuses root capture or reenrollment",async kind=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-initial-unknown-")));const child=join(root,"workspace-root-registrations-v2");await mkdir(child);
 if(kind!=="empty")await writeFile(join(child,kind==="lock"?"record-namespace.lock":"partial.tmp"),"original");
 let captured=0;
 await expect(readNativeWorkspaceRegistration(root)).rejects.toThrow("workspace_registration_unknown");
 await expect(registerNativeGlobalWorkspace(root,join(root,"global"),async()=>{captured++;return identity;})).rejects.toThrow("workspace_registration_unknown");expect(captured).toBe(0);
});
it("failed initial namespace acknowledgment never captures a root and retains parent until actual close",async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-initial-lost-")));let captured=0,closed=false;
 configureAgentRecordLeasePort({acquire:async request=>{
  expect(request.namespace).toBe("workspace-root-registrations-v2-initial");expect(request.directory.realPath).toBe(root);
  await mkdir(join(root,"workspace-root-registrations-v2"));
  // The port contract rejects only after the original child has actually closed.
  await Promise.resolve();expect((await request.originalHandle.stat()).isDirectory()).toBe(true);closed=true;throw Error("original initial acknowledgment lost");
 }});
 await expect(registerNativeGlobalWorkspace(root,join(root,"global"),async()=>{captured++;return identity;})).rejects.toThrow("original initial acknowledgment lost");
 expect(closed).toBe(true);expect(captured).toBe(0);expect(await readdir(root)).toEqual(["workspace-root-registrations-v2"]);
 await expect(registerNativeGlobalWorkspace(root,join(root,"global"),async()=>{captured++;return identity;})).rejects.toThrow("workspace_registration_unknown");expect(captured).toBe(0);
});

it("loss after durable initial acquisition captures once and never rebinds on restart",async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-initial-binding-lost-")));let captured=0,closed=false;let original:import("node:fs/promises").FileHandle|undefined;
 configureAgentRecordLeasePort({acquire:async request=>{
  original=request.originalHandle;await mkdir(join(root,"workspace-root-registrations-v2"));
  return{write:async()=>{throw Error("original binding response lost");},delete:async()=>false,quarantine:async()=>false,close:async()=>{expect((await original!.stat()).isDirectory()).toBe(true);closed=true;}};
 }});
 await expect(registerNativeGlobalWorkspace(root,join(root,"global"),async()=>{captured++;return identity;})).rejects.toThrow("original binding response lost");expect(closed).toBe(true);await expect(original!.stat()).rejects.toThrow();
 await expect(registerNativeGlobalWorkspace(root,join(root,"global"),async()=>{captured++;return identity;})).rejects.toThrow("workspace_registration_unknown");expect(captured).toBe(1);
});

it("startup isolates only typed unknown registration and propagates original integrity failures",async()=>{
 const {initializeNativeGlobalWorkspace}=await import("../src/native-workspace-registration.js");
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-initial-integrity-")));let captures=0;
 configureAgentRecordLeasePort({acquire:async()=>{throw Error("original parent integrity failure");}});
 await expect(initializeNativeGlobalWorkspace(root,join(root,"global"),async()=>{captures++;return identity;})).rejects.toThrow("original parent integrity failure");expect(captures).toBe(0);
 await mkdir(join(root,"workspace-root-registrations-v2"));
 await expect(initializeNativeGlobalWorkspace(root,join(root,"global"),async()=>{captures++;return identity;})).resolves.toBeUndefined();expect(captures).toBe(0);
});
