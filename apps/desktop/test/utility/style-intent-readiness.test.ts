import {mkdir,realpath,rm} from "node:fs/promises";
import {join,resolve} from "node:path";
import {expect,it} from "vitest";
import {unwrapResource} from "@onepix/application";
import {FsTaskStore,FsTaskWorkspaceStore,FsCheckpointStore,FsArtifactStore,TaskResourceStore,FileSystemStylePreparationStore} from "@onepix/persistence";
import {harness} from "../../../../packages/media/test/composition-fixture.js";
import {createDesktopCreationResourceSources} from "../../src/utility/resources/sources.js";
import {DesktopSystemStylePreparation} from "../../src/utility/resources/system-style-preparation.js";
import {compositionDigest} from "../../src/utility/media/creation-composition-authority.js";

it.each(["art","camera"] as const)("uses a startup-validated packaged %s intent without inventing a local preview task or control",async type=>{
 const h=await harness(),clock={now:()=>new Date("2026-10-16T00:00:00Z")};let host:DesktopSystemStylePreparation|undefined;
 const signal=AbortSignal.timeout(110_000);
 try{
  const root=join(h.root,"owners"),tasksRoot=join(h.root,"tasks"),resources=new TaskResourceStore(tasksRoot),artifacts=new FsArtifactStore(tasksRoot,clock),sources=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal,deferredKnowledgeSignal:signal,root,resourcesRoot:resolve("resources"),policyKeys:{knowledge:"a".repeat(64),style:"b".repeat(64),skill:"c".repeat(64)}});
  await mkdir(join(h.root,"planes"));let renders=0;
  host=new DesktopSystemStylePreparation({root,tasksRoot,sources,resourcesRoot:resolve("resources"),managedPlaneRoot:await realpath(join(h.root,"planes")),resources,artifacts,tasks:new FsTaskStore(tasksRoot),workspaces:new FsTaskWorkspaceStore(tasksRoot),checkpoints:new FsCheckpointStore(tasksRoot),runtime:h.runtime,utilityRoot:h.root,clock,projects:{get:async()=>undefined},ids:{nextTaskId:()=>{throw Error("No local preview task is authorized for source readiness");},nextRenderRequestId:()=>{throw Error("No render is authorized");},nextCorrelationId:()=>{throw Error("No render is authorized");}},bridge:{render:async()=>{renders++;throw Error("A generation intent has no required local-render effect");}}});
  const ref=(await sources.inventory.headers()).find(item=>item.metadata.style_type===type)!.metadata.ref,context={actor:"user" as const,task_scope:{kind:"global" as const},allow_global:true as const,operation_id:`resource_operation_${type}_intent`,timestamp:clock.now().toISOString()},check=async()=>signal.throwIfAborted();
  const before=await sources.inventory.read(ref);expect(before?.state.status).toMatchObject({effective_ref:ref,validation:{state:"passed"},projection:{state:"not_required"}});
  await host.prepareSettings({kind:"settings",request_id:`settings_${type}`,context,action:{kind:"prepare_system",ref}},signal,check);
  const ready=unwrapResource(await sources.repositories.style.get(context,{kind:ref.kind,id:ref.id,scope:ref.scope}))!;
  expect(ready.state.status).toMatchObject({effective_ref:ref,validation:{state:"passed"},projection:{state:"not_required"}});
  const trigger={kind:"creator" as const,task_session_id:`task_session_${"r".repeat(26)}`,owner:{kind:"initialization" as const,operation_id:"creator-intent",identity_digest:"a".repeat(64)},metadata_digest:"b".repeat(64),ref};
  await host.prepareCreator(trigger,context,signal,check);await host.verifyCreator(trigger,context,signal,check);
  const controls=new FileSystemStylePreparationStore(root),operation=`resource_operation_${compositionDigest({ref,policy_key:sources.policies.style})}`;
  expect(await controls.get(operation)).toBeUndefined();expect(await controls.getTask(operation)).toBeUndefined();expect(renders).toBe(0);expect(await sources.inventory.read(ref)).toEqual(before);
 }finally{await host?.close();await rm(h.root,{recursive:true,force:true});}
},120_000);
