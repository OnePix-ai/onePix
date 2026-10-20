import { mkdtemp, mkdir, lstat, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { FileCompositionExecutionStore, FilePipelineRunCompositionStore } from "@onepix/persistence";
import { DesktopPipelineRunCompositionPort } from "../../src/utility/composition/full-pipeline-port.js";
import { compositionDigest } from "../../src/utility/media/creation-composition-authority.js";
import { phaseFeedbackFixture } from "./phase-feedback-fixture.js";

afterEach(()=>vi.restoreAllMocks());
// A status-boundary test with real directory identity. Receipt verification is
// deliberately unavailable; reaching that read grants no publication or effect.
it.each([
 {status:"failed",recovery:true,read:true},
 {status:"interrupted",recovery:true,read:true},
 {status:"failed",recovery:false,read:false},
 {status:"interrupted",recovery:false,read:false},
 {status:"cancelled",recovery:true,read:false},
 {status:"pending",recovery:true,read:false},
])("reads retained storyboard evidence for $status only through recovery=$recovery",async({status,recovery,read})=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-stopped-storyboard-")));
 try{
  const h=phaseFeedbackFixture(),tasksRoot=join(root,"tasks"),taskRoot=join(tasksRoot,h.owner.run.task_id);
  await mkdir(taskRoot,{recursive:true});const stat=await lstat(taskRoot);
  const owner={...h.owner,workspace_root_digest:compositionDigest({path:await realpath(taskRoot),dev:stat.dev,ino:stat.ino})};
  const run={...owner.run,status};
  vi.spyOn(FilePipelineRunCompositionStore.prototype,"get").mockResolvedValue(owner);
  vi.spyOn(FilePipelineRunCompositionStore.prototype,"getPublication").mockResolvedValue({owner_digest:compositionDigest(owner)} as never);
  const lookup=vi.spyOn(FileCompositionExecutionStore.prototype,"lookup").mockResolvedValue(undefined);
  const admit=vi.spyOn(FilePipelineRunCompositionStore.prototype,"admit").mockRejectedValue(Error("unexpected_effect"));
  const port=new DesktopPipelineRunCompositionPort({root,tasksRoot,tasks:{loadRun:async()=>run},workspaces:{load:async()=>owner.workspace},creationAuthority:{resolveProducerOwner:async()=>({parent:h.parent,run})}} as never);
  await expect(port.readStoryboardPublication(owner.id,new AbortController().signal,recovery?"accepted-recovery":"current")).rejects.toThrow(read?"pipeline_storyboard_binding_mismatch":"pipeline_storyboard_original_not_live");
  expect(lookup).toHaveBeenCalledTimes(read?1:0);expect(admit).not.toHaveBeenCalled();
 }finally{await rm(root,{recursive:true,force:true});}
});
