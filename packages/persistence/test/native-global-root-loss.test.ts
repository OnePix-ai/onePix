import {it,expect} from "vitest";
import {mkdtemp,mkdir,realpath,rename,readFile,readdir,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {initializeNativeGlobalWorkspace,registerNativeGlobalWorkspace} from "../src/native-workspace-registration.js";
import {NativeSourceClient} from "../../node-engine/src/internal/native-fs-guard/source-client.js";
import {testRecordLeaseResolver} from "../../../tests/support/configure-record-lease.js";
it.each(["replacement","missing"])("registered global %s is unavailable without rewriting original registration",async mode=>{
 const base=await realpath(await mkdtemp(join(tmpdir(),"onepix-global-root-loss-"))),root=join(base,"agent"),global=join(base,"global");await mkdir(root);await mkdir(global);await writeFile(join(global,"media.bin"),"original media");
 const source=new NativeSourceClient(testRecordLeaseResolver);const registered=await registerNativeGlobalWorkspace(root,global,expected=>source.root(global,expected));expect(registered).toMatch(/^nfi1:/);
 const directory=join(root,"workspace-root-registrations-v2");const originals=new Map(await Promise.all((await readdir(directory)).map(async name=>[name,await readFile(join(directory,name))] as const)));
 await rename(global,join(base,"original-global"));if(mode==="replacement")await mkdir(global);
 expect(await initializeNativeGlobalWorkspace(root,global,expected=>source.root(global,expected))).toBeUndefined();
 for(const [name,bytes] of originals)expect(await readFile(join(directory,name))).toEqual(bytes);
 expect(await readFile(join(base,"original-global","media.bin"),"utf8")).toBe("original media");
});

it.each(["source_identity_changed","source_root_missing","protocol corruption","storage failure"])("does not isolate an untyped %s failure",async message=>{
 const base=await realpath(await mkdtemp(join(tmpdir(),"onepix-global-strict-error-"))),root=join(base,"agent"),global=join(base,"global");await mkdir(root);await mkdir(global);
 const source=new NativeSourceClient(testRecordLeaseResolver);await registerNativeGlobalWorkspace(root,global,expected=>source.root(global,expected));
 await expect(initializeNativeGlobalWorkspace(root,global,async()=>{throw new Error(message);})).rejects.toThrow(message);
});
