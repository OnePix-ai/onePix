import {expect,it} from "vitest";
import {join,resolve} from "node:path";
import {rm} from "node:fs/promises";
import {publishedAssetFixture} from "../../../../packages/persistence/test/asset-publication-fixture.js";
import {NativeUnpublishedAssetCommand} from "../../../../packages/node-engine/src/internal/utility/assets/unpublished-command.js";
import {NativeFsGuardClient} from "../../../../packages/node-engine/src/internal/native-fs-guard/client.js";
import {nativeFsGuardTarget} from "../../../../packages/node-engine/src/internal/native-fs-guard/startup.js";
import {FsProjectOutputIntentStore} from "@onepix/persistence";
it("seals only an absent output under the original native root mutation lease",async()=>{
 const f=await publishedAssetFixture(),signal=new AbortController().signal;
 try{
  const native=new NativeFsGuardClient({executionMode:"development",leaseRoot:join(f.root,"leases"),resourcesRoot:resolve(".cache/native-fs-guard",nativeFsGuardTarget(process.platform,process.arch)),target:nativeFsGuardTarget(process.platform,process.arch)});
  const root={path:f.scopeRoot,identity:f.native.globalRootIdentity,revision:0},guard=new NativeUnpublishedAssetCommand({native,source:f.native.nativeSource,locate:async()=>root});
  const original=(await f.publications.load(f.publication.operation_id))!.intent;let seals=0;
  expect(await guard.withAbsent(original,async()=>{seals++;return true;},signal)).toBeUndefined();expect(seals).toBe(0);
  const missing={...original,publication_task_id:`task_${"q".repeat(26)}` as typeof original.publication_task_id};
  expect(await guard.withAbsent(missing,async()=>{seals++;return true;},signal)).toBe(true);expect(seals).toBe(1);
  const intents=new FsProjectOutputIntentStore(f.tasksRoot,{now:()=>new Date()}),committed=(await intents.load(original.publication_task_id))!;
  const exactUnknown={...committed,state:"retained" as const};
  expect(await guard.probeUnverified(original,exactUnknown,async()=>{},signal)).toBeUndefined();
  const retained={...exactUnknown,task_id:missing.publication_task_id,output_owner_task_id:missing.publication_task_id};
  const failed=await guard.probeUnverified(missing,retained,async()=>{},signal);
  expect(failed).toMatchObject({code:"original_asset_publication_unverified",original_effect_status:"unknown",retained_native_intent:true,native_probe:{operation:"probe",code:"TARGET_EXISTS"}});expect(failed).not.toHaveProperty("applied");
  expect(await intents.load(original.publication_task_id)).toEqual(committed);
  const held=await native.acquireLease({projectId:`project_${"0".repeat(26)}`});
  try{await expect(guard.withAbsent(missing,async()=>{seals++;return true;},signal)).rejects.toThrow();}finally{await held.release();}
  expect(seals).toBe(1);
  await expect(guard.withAbsent({...missing,root_binding:{...missing.root_binding,revision:1}},async()=>{seals++;return true;},signal)).rejects.toThrow("asset_root_unbound");expect(seals).toBe(1);
 }finally{await f.native.nativeSource.dispose();await rm(f.root,{recursive:true,force:true});}
});
