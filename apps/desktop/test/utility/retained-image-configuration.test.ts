import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { taskRunSchema } from "@onepix/domain";
import { canonicalProviderJson, createProviderConfigSnapshot } from "@onepix/provider-adapters";
import { createRetainedImageConfigurationReader } from "../../../../packages/node-engine/src/internal/utility/composition/retained-image-configuration.js";

function fixture() {
 const snapshot=createProviderConfigSnapshot({schema_version:6,revision:1,profiles:[],defaults:{},agent_defaults:{}});
 const expected={id:snapshot.snapshot_id,digest:createHash("sha256").update(canonicalProviderJson(snapshot)).digest("hex")};
 const run=taskRunSchema.parse({schema_version:1,task_id:"task_original",pipeline_id:"standard",pipeline_version:"1.0.0",provider_invocation_scope:"agent-interactive",status:"running",created_at:"2026-10-27T00:00:00.000Z",updated_at:"2026-10-27T00:00:00.000Z"});
 const configuration={schema_version:1 as const,id:"original",version:"1",dimensions:{kind:"sizes" as const,sizes:[{width:1024,height:1920}]}};
 const imageConfiguration=vi.fn(()=>configuration),release=vi.fn(),restore=vi.fn(async()=>({imageConfiguration,release})),snapshots={loadForTask:vi.fn(async()=>snapshot)},tasks={loadRun:vi.fn(async()=>run)};
 const selection={profile_id:`provider_profile_${"a".repeat(26)}` as const,provider_id:"original",model_id:"original"};
 return {snapshot,expected,run,configuration,imageConfiguration,release,restore,snapshots,tasks,selection,read:createRetainedImageConfigurationReader({snapshots,tasks,providers:{restore}})};
}
it("reads the original task snapshot and invocation scope without a current-registry fallback",async()=>{
 const f=fixture();expect(await f.read(f.run.task_id,f.selection,f.expected,new AbortController().signal)).toEqual(f.configuration);
 expect(f.snapshots.loadForTask).toHaveBeenCalledWith(f.run.task_id);expect(f.restore).toHaveBeenCalledWith(f.snapshot,f.run.task_id,"agent-interactive");expect(f.imageConfiguration).toHaveBeenCalledWith(f.selection);expect(f.release).toHaveBeenCalledOnce();
});
it.each(["digest","snapshot-id","missing-snapshot","missing-run","aborted"])("rejects %s before restoring a registry",async defect=>{
 const f=fixture(),controller=new AbortController();
 if(defect==="digest")f.expected.digest="f".repeat(64);
 if(defect==="snapshot-id")Object.assign(f.expected,{id:`provider_snapshot_${"f".repeat(64)}`});
 if(defect==="missing-snapshot")f.snapshots.loadForTask.mockResolvedValue(undefined as never);
 if(defect==="missing-run")f.tasks.loadRun.mockResolvedValue(undefined as never);
 if(defect==="aborted")controller.abort();
 await expect(f.read(f.run.task_id,f.selection,f.expected,controller.signal)).rejects.toBeDefined();expect(f.restore).not.toHaveBeenCalled();
});
it("releases the retained lease when the selected image capability fails",async()=>{
 const f=fixture();f.imageConfiguration.mockImplementation(()=>{throw Error("unavailable");});
 await expect(f.read(f.run.task_id,f.selection,f.expected,new AbortController().signal)).rejects.toThrow("unavailable");expect(f.release).toHaveBeenCalledOnce();
});
