import { mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { FsTaskStore } from "../src/task-store.js";
import type { TaskRunV1 } from "@onepix/domain";
const roots: string[] = [];
const taskId = `task_${"r".repeat(26)}`;
const now = "2026-10-04T00:00:00.000Z";
const run: TaskRunV1 = { schema_version: 1, task_id: taskId, pipeline_id: "standard", pipeline_version: "1.0.0", provider_invocation_scope: "direct", origin: { kind: "standalone" }, status: "running", created_at: now, updated_at: now };
async function original() {
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-run-recovery-")));roots.push(root);
 const store=new FsTaskStore(root);await store.saveRun(run);
 const path=join(root,taskId,"run.json"),bytes=await readFile(path);
 const observed=await store.observeRunForRecovery(taskId);expect(observed?.run).toEqual(run);
 return { root,store,path,bytes,observed:observed! };
}
afterEach(async()=>{await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});
it("transitions only the exact observed orphan once at actual commit admission",async()=>{
 const h=await original();let admissions=0;
 await h.store.interruptObservedRun(h.observed,now,async()=>{admissions++;},()=>{});
 expect(admissions).toBeGreaterThan(0);expect((await h.store.loadRun(taskId))?.status).toBe("interrupted");
 await expect(h.store.interruptObservedRun(h.observed,now,async()=>{},()=>{})).rejects.toMatchObject({code:"STORAGE_FAILED"});
});
it.each(["format","replacement","corrupt","missing","directory"])("refuses a changed original (%s) without rewriting it",async change=>{
 const h=await original();
 if(change==="format")await writeFile(h.path,JSON.stringify(run,null,4));
 if(change==="replacement"){await writeFile(`${h.path}.replacement`,h.bytes);await rename(`${h.path}.replacement`,h.path);}
 if(change==="corrupt")await writeFile(h.path,"{");
 if(change==="missing")await rm(h.path);
 if(change==="directory"){await rename(join(h.root,taskId),join(h.root,`${taskId}.original`));await h.store.saveRun(run);}
 const before=await readFile(h.path).catch(()=>undefined);
 await expect(h.store.interruptObservedRun(h.observed,now,async()=>{},()=>{})).rejects.toMatchObject({code:"STORAGE_FAILED"});
 expect(await readFile(h.path).catch(()=>undefined)).toEqual(before);
});
it.each(["TASK_CANCELLED","TASK_INTERRUPTED","EXECUTION_OWNER_EXPIRED"])("refuses %s at atomic admission and preserves the original",async code=>{
 const h=await original();
 await expect(h.store.interruptObservedRun(h.observed,now,async()=>{throw Object.assign(Error(code),{code});},()=>{})).rejects.toMatchObject({code:"STORAGE_FAILED"});
 expect(await readFile(h.path)).toEqual(h.bytes);
});
it("revalidates bytes after an awaited ownership admission and refuses foreign store observations",async()=>{
 const h=await original();const foreign=new FsTaskStore(h.root);
 await expect(foreign.interruptObservedRun(h.observed,now,async()=>{},()=>{})).rejects.toMatchObject({code:"STORAGE_FAILED"});
 await expect(h.store.interruptObservedRun(h.observed,now,async()=>{await writeFile(h.path,JSON.stringify({...run,updated_at:"2026-10-04T00:01:00.000Z"}));},()=>{})).rejects.toMatchObject({code:"STORAGE_FAILED"});
 expect((await h.store.loadRun(taskId))?.updated_at).toBe("2026-10-04T00:01:00.000Z");
});
