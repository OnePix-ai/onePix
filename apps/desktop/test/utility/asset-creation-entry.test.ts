import {expect,it} from "vitest";
import {NativeAssetDeliveryOwner} from "../../../../packages/node-engine/src/internal/utility/assets/delivery-owner.js";
import {assetHostFixture} from "./asset-preparation-host-fixture.js";
import {DesktopCreationEntry} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-entry.js";
import {installCleanupNativeEvidence,runCleanupOwnerOperation} from "../../../../tests/support/configuration-cleanup-native-evidence.js";
import {FsTaskStore,FsTaskWorkspaceStore,FileTaskSessionStore} from "@onepix/persistence";
import {join} from "node:path";
const forbidden=async()=>{throw Error("read-only terminal test");};
it("verifies an asset terminal and exposes its real previews through the original creation entry",async()=>{
 const evidence=await installCleanupNativeEvidence("asset-creation-terminal");await runCleanupOwnerOperation(evidence,async signal=>{
  const f=await assetHostFixture(),host=f.context.services.assets,task=f.f.admission.task_id,sources=await host.normalize(task,f.input,signal),packages=await host.prepare(task,f.input,sources,signal),output=await host.deliver(task,f.input,packages,signal),native=new NativeAssetDeliveryOwner(f.nativeOptions),root=evidence.path,tasksRoot=join(root,"tasks"),tasks=new FsTaskStore(tasksRoot),workspaces=new FsTaskWorkspaceStore(tasksRoot),metadata=new FileTaskSessionStore(root),at="2026-10-21T00:00:00Z";
  const entry=new DesktopCreationEntry({root,clock:{now:()=>new Date(at)},tasks,workspaces,metadata,artifacts:f.nativeOptions.artifacts,events:{read:async()=>[{kind:"pipeline",event:{schema_version:1,type:"pipeline.completed",sequence:1,timestamp:at,output}}] as never},snapshots:{retainForTasks:forbidden},kernel:{cancel:forbidden,startWithAcceptance:()=>{throw Error("no resubmit");}},production:{verifyAsset:(admission,raw,active)=>native.verify(admission,raw,active)}});
  const admission=f.f.admission;await entry.admissions.save(admission);
  await tasks.saveRun({schema_version:1,task_id:task,pipeline_id:"asset-preparation",pipeline_version:"1.0.0",status:"completed",created_at:at,updated_at:at,origin:{kind:"creation",operation_id:admission.operation_id,task_session_id:admission.task_session_id},provider_invocation_scope:"direct"});
  expect((await entry.lookup(admission)).status).toBe("succeeded");expect(await entry.verifyOriginalFinalArtifact(output.previews[0]!)).toBe(true);expect(await entry.verifyOriginalFinalArtifact({...output.previews[0]!,digest:"e".repeat(64)})).toBe(false);
 },{deadline_ms:90000});
},110000);
