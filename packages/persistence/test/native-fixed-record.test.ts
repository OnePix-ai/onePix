import {it,expect} from "vitest";
import {mkdtemp,realpath,mkdir} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DirectoryGuard} from "../src/atomic-json.js";
import {configureAgentRecordLeasePort} from "../src/agent-record-lease.js";
import {withFixedNativeRecord} from "../src/native-fixed-record.js";
it("fixed journal propagates native durability failure and keeps original guard through actual close",async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-fixed-record-")));const path=join(root,"task_original");await mkdir(path);
 const guard=(await DirectoryGuard.tryOpen(path))!;const reference={path,identity:guard.identityToken()};await guard.close();
 let closed=false;let original:import("node:fs/promises").FileHandle|undefined;
 configureAgentRecordLeasePort({acquire:async request=>{original=request.originalHandle;expect(request.taskId).toBe("task_original");expect((await original.stat()).isDirectory()).toBe(true);return{
  write:async()=>{throw Error("record_storage_failed");},delete:async()=>false,quarantine:async()=>false,
  close:async()=>{await Promise.resolve();expect((await original!.stat()).isDirectory()).toBe(true);closed=true;}
 };}});
 await expect(withFixedNativeRecord(root,reference,{kind:"publication",taskId:"task_original"},native=>native.write("project-output-intent.committed.json",{state:"committed"},true))).rejects.toThrow("record_storage_failed");
 expect(closed).toBe(true);await expect(original!.stat()).rejects.toThrow();
});
