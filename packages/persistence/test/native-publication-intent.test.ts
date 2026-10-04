import {it,expect} from "vitest";
import {mkdtemp,realpath,open,readFile,readdir,writeFile,mkdir} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {FsProjectOutputIntentStore,type ProjectOutputIntentPreparation} from "../src/project-output-intent-store.js";
import {configureAgentRecordLeasePort} from "../src/agent-record-lease.js";
import {readNativeWorkspaceRegistration} from "../src/native-workspace-registration.js";
it("original reconcile completion binds retained and prepared exact bytes without rewriting either",async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-original-intent-")));
 // Persistence contract test port. Actual native syscall coverage lives in Rust/current-binary tests.
 configureAgentRecordLeasePort({acquire:async request=>({write:async input=>{const file=await open(join(request.directory.realPath,input.name),input.createOnly?"wx":"w");try{await file.writeFile(input.bytes);await file.sync();}finally{await file.close();}return {identity:"nfi1:darwin:0000000000000001:0000000000000000:00000000000000000000000000000001"};},delete:async()=>false,quarantine:async()=>false,close:async()=>{await request.originalHandle.stat();}})});
 const store=new FsProjectOutputIntentStore(root,{now:()=>new Date("2026-10-04T00:00:00.000Z")});
 const binding:ProjectOutputIntentPreparation={schema_version:1,protocol_version:"2.0",artifact_count:1,attempt_id:"original",expected_project_revision:0,expected_root_identity:"nfi1:windows:ffffffffffffffff:fedcba98765432100123456789abcdef",manifest_sha256:"a".repeat(64),output_owner_task_id:"owner_original",project_id:"project_01k00000000000000000000000",slot:0,task_id:"task_original",total_bytes:5};
 await store.prepare(binding);await store.markRetained(binding);
 const directory=join(root,binding.task_id);const names=await readdir(directory);const before=await Promise.all(names.map(name=>readFile(join(directory,name))));
 expect((await store.load(binding.task_id))?.state).toBe("retained");expect(await readdir(directory)).toEqual(names);
 await store.markReconciled(binding);expect((await store.load(binding.task_id))?.state).toBe("committed");
 for(let index=0;index<names.length;index++)expect(await readFile(join(directory,names[index]!))).toEqual(before[index]);
 const retained=join(directory,"project-output-intent.retained.json");await writeFile(retained,(await readFile(retained,"utf8"))+" ");
 expect((await store.load(binding.task_id))?.state).toBe("retained");
});
it("a partial global registration blocks first enrollment after restart",async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-registration-unknown-")));await mkdir(join(root,"workspace-root-registrations-v2"));await writeFile(join(root,"workspace-root-registrations-v2",".original.tmp"),"partial original");
 await expect(readNativeWorkspaceRegistration(root)).rejects.toThrow("workspace_registration_unknown");
 expect(await readFile(join(root,"workspace-root-registrations-v2",".original.tmp"),"utf8")).toBe("partial original");
});
