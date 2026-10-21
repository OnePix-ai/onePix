import {randomUUID} from "node:crypto";
import { cp, mkdir, realpath, readFile, readdir, rename, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { expect, it, vi } from "vitest";
import { createStandardInput } from "@onepix/application";
import { templateBundleRefSchema, pipelineCheckpointSchema, resourceDefaultBindingSchema } from "@onepix/domain";
import { FsTaskStore, FsTaskWorkspaceStore, FsCheckpointStore, FsArtifactStore, TaskResourceStore, FileSystemStylePreparationStore } from "@onepix/persistence";
import { harness, taskId } from "../../../../packages/media/test/composition-fixture.js";
import { createDesktopCreationResourceSources } from "../../src/utility/resources/sources.js";
import { compositionDigest } from "../../src/utility/media/creation-composition-authority.js";
import * as preparation from "../../src/utility/resources/system-style-preparation.js";
import { nativeStyleRenderBridge } from "./native-style-render-bridge.js";
it("prepares the visible default through the actual system style owner and retains its first operation", async () => {
 const h = await harness();
 let host: preparation.DesktopSystemStylePreparation | undefined, native: Awaited<ReturnType<typeof nativeStyleRenderBridge>> | undefined, release: (() => void) | undefined, passed = false;
 const pending: Promise<unknown>[] = [];
 const consumer = new AbortController();
 const deadline = setTimeout(() => { consumer.abort(Error("test_original_deadline")); release?.(); }, 120000);
 const timingStarted = performance.now(), timings: { phase: string; elapsed_ms: number; outcome?: string }[] = [];
 const mark = (phase: string, outcome?: string) => timings.push({ phase, elapsed_ms: Math.round(performance.now() - timingStarted), ...(outcome ? { outcome } : {}) });
 const track = <T>(work: Promise<T>, phase = "tracked") => {
  pending.push(work); mark(`${phase}:begin`);
  void work.then(() => mark(`${phase}:end`), error => mark(`${phase}:error`, error instanceof Error ? error.message : String(error)));
  return work;
 };
 try {
  const root = join(h.root, "owners"), tasksRoot = join(h.root, "tasks"), clock = { now: () => new Date("2026-09-12T00:00:00Z") };
  const tasks = new FsTaskStore(tasksRoot), workspaces = new FsTaskWorkspaceStore(tasksRoot), checkpoints = new FsCheckpointStore(tasksRoot), artifacts = new FsArtifactStore(tasksRoot, clock), resources = new TaskResourceStore(tasksRoot);
  const sources = await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal, root, resourcesRoot: resolve("resources"), policyKeys: { knowledge: "a".repeat(64), style: "b".repeat(64), skill: "c".repeat(64) } });
  const run = { schema_version: 1 as const, task_id: taskId, pipeline_id: "standard", pipeline_version: "1.0.0", origin: { kind: "standalone" as const }, provider_invocation_scope: "direct" as const, status: "running" as const, created_at: clock.now().toISOString(), updated_at: clock.now().toISOString() };
  await tasks.saveRun(run); await tasks.saveMetadata(taskId, { task_id: taskId, status: "running", created_at: run.created_at, input: { text: "original" } });
  await workspaces.create({ schema_version: 1, task_id: taskId, display_title: "默认样式", output_policy: "global", created_at: run.created_at, updated_at: run.created_at });
  const input = createStandardInput({ schema_version: 2, mode: "fixed", text: "独立创作", visual: { mode: "none" }, text_selection: { model_id: "fixture", profile_id: "provider_profile_01j00000000000000000000000", provider_id: "fixture" }, authoring: { schema_version: 1, narration: false, visual_kind: "image" } }, { defaultTemplate: templateBundleRefSchema.parse({ id: "onepix.1080x1920.fixture", version: "1.0.0", digest: "a".repeat(64) }) });
  const request = { schema_version: 1, pipeline_id: run.pipeline_id, pipeline_version: run.pipeline_version, input };
  await checkpoints.save(pipelineCheckpointSchema.parse({ schema_version: 1, task_id: taskId, pipeline_id: run.pipeline_id, pipeline_version: run.pipeline_version, original_request: request, request_sha256: compositionDigest(request), completed_stage: null, next_stage: "setup_environment", context: { input }, external_task_refs: {}, updated_at: run.created_at }));
  await mkdir(join(h.root, "planes")); const managedPlaneRoot = await realpath(join(h.root, "planes"));
  native = await nativeStyleRenderBridge({ managedPlaneRoot, artifacts, resources });
  let renders = 0, previewTasks = 0;
  let started!: () => void;
  const rendered = new Promise<void>(resolve => { started = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
  host = new preparation.DesktopSystemStylePreparation({ root, tasksRoot, sources, tasks, workspaces, checkpoints, resourcesRoot: resolve("resources"), managedPlaneRoot, artifacts, resources, projects: { get: async () => undefined }, runtime: h.runtime, utilityRoot: h.root, clock,
    ids: { nextTaskId: () => `task_${String(++previewTasks).padStart(26, "p")}`, nextRenderRequestId: () => `render_${String(++renders).padStart(26, "0")}`, nextCorrelationId: () => `correlation_${String(renders).padStart(26, "0")}` }, bridge: { render: async (payload, signal) => {
      mark(`render:${payload.request.measure_text?.[0] ?? "unknown"}`); started(); await gate;
      return native!.bridge.render(payload, signal);
    } } });
  const waitingTask = `task_${"w".repeat(26)}`;
  await tasks.saveRun({ ...run, task_id: waitingTask });
  await workspaces.create({ schema_version: 1, task_id: waitingTask, display_title: "共享准备", output_policy: "global", created_at: run.created_at, updated_at: run.created_at });
  await checkpoints.save(pipelineCheckpointSchema.parse({ ...(await checkpoints.load(taskId)), task_id: waitingTask }));
  const cancelled = new AbortController();
  const first = track(host.prepare(taskId, cancelled.signal), "first.prepare");
  const cancelledResult = track(expect(first).rejects.toThrow("consumer_cancelled"));
  await Promise.race([rendered,first.then(()=>{throw Error("original_prepare_finished_before_render");}),new Promise<never>((_resolve,reject)=>consumer.signal.addEventListener("abort",()=>reject(consumer.signal.reason),{once:true}))]);
  const second = track(host.prepare(waitingTask, consumer.signal), "shared.prepare");
  cancelled.abort(Error("consumer_cancelled")); release!();
  await cancelledResult;
  const choice = await second;
  expect(choice.style.id).toBe("onepix-neutral");
  expect((await sources.inventory.read(choice.style))?.state.status.projection.state).toBe("ready");
  const count = renders; expect(count).toBeGreaterThan(0);
  expect((await track(host.prepare(taskId, consumer.signal), "ready.prepare")).style).toEqual(choice.style); expect(renders).toBe(count);
  const control = await new FileSystemStylePreparationStore(root).get(choice.operation_id!); expect(control && "run" in control.first_trigger ? control.first_trigger.run.task_id : undefined).toBe(taskId);
  const other = (await sources.inventory.headers()).find(item => item.metadata.ref.kind === "style" && item.metadata.ref.id !== "onepix-neutral")!.metadata.ref;
  const defaultRead = vi.spyOn(sources.catalog, "getDefault").mockResolvedValue({ status: "ok", value: resourceDefaultBindingSchema.parse({ schema_version: 1, scope: { kind: "global" }, kind: "style", purpose: "creation", revision: 0, target: other, updated_at: run.created_at }) });
  const secondTask = `task_${"e".repeat(26)}`;
  await tasks.saveRun({ ...run, task_id: secondTask });
  await workspaces.create({ schema_version: 1, task_id: secondTask, display_title: "用户默认", output_policy: "global", created_at: run.created_at, updated_at: run.created_at });
  await checkpoints.save(pipelineCheckpointSchema.parse({ ...(await checkpoints.load(taskId)), task_id: secondTask }));
  const originalDefault=resourceDefaultBindingSchema.parse({schema_version:1,scope:{kind:"global"},kind:"style",purpose:"creation",revision:0,target:other,updated_at:run.created_at});
  let defaultReads=0;defaultRead.mockImplementation(async()=>({status:"ok",value:{...originalDefault,revision:++defaultReads===1?0:1}}));
  await expect(track(host.prepare(secondTask,consumer.signal), "changed-default.prepare")).rejects.toThrow("default changed");
  expect(renders).toBeGreaterThan(count);
  defaultRead.mockResolvedValue({status:"ok",value:originalDefault});
  const otherChoice = await track(host.prepare(secondTask, consumer.signal), "restored-default.prepare");
  expect(otherChoice.style).toEqual(other);
  expect(native.captures()).toBe(4);
  expect((await sources.inventory.read(other))?.state.status.projection.state).toBe("ready");
  expect(defaultRead).toHaveBeenCalled(); expect(renders).toBeGreaterThan(count); defaultRead.mockRestore();
  const preparedCount = renders;
  const readRun=tasks.loadRun.bind(tasks);let ownerReads=0;
  const ownerRead=vi.spyOn(tasks,"loadRun").mockImplementation(async id=>{const value=await readRun(id);return ++ownerReads>1&&value?{...value,created_at:"2026-09-12T00:00:01Z"}:value;});
  await expect(track(host.prepare(taskId,consumer.signal), "changed-owner.prepare")).rejects.toThrow("original_owner_changed");ownerRead.mockRestore();
  expect(renders).toBe(preparedCount);
  const status = (await sources.inventory.read(choice.style))!.state.status;
  const manifestRef = status.projection.manifest_ref!;
  const manifestPath = join(tasksRoot, manifestRef.task_id, "resources", `j${manifestRef.digest.slice(0,58)}.json`);
  await rename(manifestPath, `${manifestPath}-preserved`);
  await expect(track(host.prepare(taskId, consumer.signal), "missing-manifest.prepare")).rejects.toThrow();
  expect(renders).toBe(preparedCount);
  await expect(readFile(manifestPath)).rejects.toThrow();
  await rename(`${manifestPath}-preserved`, manifestPath);
  const pin = await new FileSystemStylePreparationStore(root).getTask(choice.operation_id!);
  expect(pin).toBeDefined();
  const originalDirectory = join(tasksRoot, pin!.task_id);
  await rename(originalDirectory, `${originalDirectory}-preserved`);
  await mkdir(originalDirectory);
  await expect(track(host.prepare(taskId, consumer.signal), "replaced-directory.prepare")).rejects.toThrow();
  expect(await readdir(originalDirectory)).toEqual([]); expect(renders).toBe(preparedCount);
  await host.close(); passed = true;
 } finally {
  clearTimeout(deadline); consumer.abort(Error("test_owner_drain")); release?.();
  try { await host?.close(); await Promise.allSettled(pending); } finally { await native?.close(); }
  console.info("system-style-original-timings", JSON.stringify({ passed, timings }));
  if (!passed) { const retained = resolve("test-results/native-evidence", `system-style-failed-${Date.now()}-${randomUUID()}`); await mkdir(resolve(retained, ".."), {recursive:true}); await cp(h.root, retained, {recursive:true}); }
  await rm(h.root, { recursive: true, force: true });
 }
}, 150000);

it("settles authentic terminal Style failure through Utility and Main without replacing original evidence",async()=>{
 const h=await harness();let owner:preparation.DesktopSystemStylePreparation|undefined,service:import("../../src/utility/resources/task-selection-service.js").DesktopTaskResourceService|undefined,client:import("../../src/main/task-resource-utility-client.js").TaskResourceUtilityClient|undefined,passed=false;const pending:Promise<unknown>[]=[],consumer=new AbortController(),deadline=setTimeout(()=>consumer.abort(Error("style_terminal_test_deadline")),55000);let renders=0,now=Date.parse("2026-09-30T00:00:00Z");
 try{
  const {DesktopTaskResourceService}=await import("../../src/utility/resources/task-selection-service.js"),{TaskResourceUtilityClient}=await import("../../src/main/task-resource-utility-client.js"),{FileSystemResourceAvailabilityStore}=await import("@onepix/persistence"),{unwrapResource}=await import("@onepix/application");
  const root=join(h.root,"owners"),tasksRoot=join(h.root,"tasks"),clock={now:()=>new Date(now)},sources=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,root,resourcesRoot:resolve("resources"),policyKeys:{style:"b".repeat(64),knowledge:"a".repeat(64),skill:"c".repeat(64)}});
  await mkdir(join(h.root,"planes"));const ref=(await sources.inventory.headers()).find(item=>item.metadata.ref.id==="onepix-neutral")!.metadata.ref;
  const missingFonts=join(h.root,"owned-missing-packaged-fonts");await mkdir(missingFonts);
  owner=new preparation.DesktopSystemStylePreparation({root,tasksRoot,sources,resourcesRoot:await realpath(missingFonts),managedPlaneRoot:await realpath(join(h.root,"planes")),tasks:new FsTaskStore(tasksRoot),workspaces:new FsTaskWorkspaceStore(tasksRoot),checkpoints:new FsCheckpointStore(tasksRoot),artifacts:new FsArtifactStore(tasksRoot,clock),resources:new TaskResourceStore(tasksRoot),projects:{get:async()=>undefined},runtime:h.runtime,utilityRoot:h.root,clock,ids:{nextTaskId:()=>`task_${"f".repeat(26)}`,nextRenderRequestId:()=>`render_${"f".repeat(26)}`,nextCorrelationId:()=>`correlation_${"f".repeat(26)}`},bridge:{render:async()=>{renders++;throw Error("authentic_original_capture_failed");}}});
  let event=(_value:import("@onepix/contracts").UtilityEvent)=>{},ready=()=>{},sequence=0;const commands:import("@onepix/contracts").UtilityCommand[]=[];
  service=new DesktopTaskResourceService({sources:async()=>sources,resolve:async()=>({kind:"global"}),emit:value=>event(value),settingsEvidence:{resolve:async()=>undefined},prepareSystem:(trigger,signal,check)=>owner!.prepareSettings(trigger,signal,check)});
  client=new TaskResourceUtilityClient({reader:{select:async()=>{throw Error("no_source_picker");},read:async()=>{throw Error("no_source_read");},revoke:async()=>{}},resolve:async()=>({kind:"global"}),nextId:()=>String(++sequence).padStart(26,"s"),now:()=>clock.now().toISOString(),supervisor:{request:command=>{commands.push(command);const work=service!.handle(command);pending.push(work);void work.catch(()=>undefined);},subscribe:listener=>{event=listener;return()=>{};},onGenerationReady:listener=>{ready=listener;return()=>{};},onGenerationDisposed:()=>()=>{}}});ready();
  const input={kind:"settings" as const,target:{kind:"workspace" as const},action:{kind:"prepare_system" as const,ref:{...ref,kind:"style" as const}}};
  const first=await client.invoke(input,consumer.signal);
  const binding={ref,policy_key:sources.policies.style},availability=new FileSystemResourceAvailabilityStore(root),receipt=unwrapResource(await availability.get(binding));
  expect(receipt?.validation?.validation.state).toBe("failed");expect(receipt?.validation?.validation.issues.length).toBeGreaterThan(0);
  expect(first).toEqual({kind:"settings",value:{kind:"system_preparation",ref,state:"failed",issues:[...receipt!.validation!.validation.issues,...(receipt!.projection?.issues??[])]}});
  expect(await client.invoke({...input,action:{kind:"pending"}},consumer.signal)).toMatchObject({value:{action:null,running:false}});
  const controls=new FileSystemStylePreparationStore(root),original=await controls.get(receipt!.context.operation_id);now+=240001;
  expect(await client.invoke(input,consumer.signal)).toEqual(first);expect(renders).toBe(0);
  expect((commands[1] as any).operation_id).not.toBe((commands[0] as any).operation_id);
  expect(unwrapResource(await availability.get(binding))).toEqual(receipt);expect(await controls.get(receipt!.context.operation_id)).toEqual(original);passed=true;
 }finally{clearTimeout(deadline);consumer.abort(Error("style_terminal_test_drain"));client?.dispose();service?.dispose();await owner?.close();await Promise.allSettled(pending);if(!passed){await mkdir(resolve('test-results/native-evidence'),{recursive:true});await cp(h.root,resolve('test-results/native-evidence',`system-style-terminal-failed-${Date.now()}-${randomUUID()}`),{recursive:true});}await rm(h.root,{recursive:true,force:true});}
},60000);

it("renders one explicit local case through native Chromium, reads its cache after restart and leaves resource availability unchanged",async()=>{
 const h=await harness();let native:Awaited<ReturnType<typeof nativeStyleRenderBridge>>|undefined,host:preparation.DesktopSystemStylePreparation|undefined,passed=false;
 const controller=new AbortController(),deadline=setTimeout(()=>controller.abort(Error("case_preview_deadline")),120000);
 try{
  const root=join(h.root,"owners"),tasksRoot=join(h.root,"tasks"),clock={now:()=>new Date("2026-10-16T00:00:00Z")},resources=new TaskResourceStore(tasksRoot),artifacts=new FsArtifactStore(tasksRoot,clock);
  const sources=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,root,resourcesRoot:resolve("resources"),policyKeys:{knowledge:"a".repeat(64),style:"b".repeat(64),skill:"c".repeat(64)}});
  await mkdir(join(h.root,"case-planes"));const managedPlaneRoot=await realpath(join(h.root,"case-planes"));native=await nativeStyleRenderBridge({managedPlaneRoot,artifacts,resources});
  let taskIds=0,renders=0;
  const options={root,tasksRoot,sources,tasks:new FsTaskStore(tasksRoot),workspaces:new FsTaskWorkspaceStore(tasksRoot),checkpoints:new FsCheckpointStore(tasksRoot),resourcesRoot:resolve("resources"),managedPlaneRoot,resources,artifacts,projects:{get:async()=>undefined},runtime:h.runtime,utilityRoot:h.root,clock,ids:{nextTaskId:()=>`task_${String(++taskIds).padStart(26,"c")}`,nextRenderRequestId:()=>`render_${String(++renders).padStart(26,"0")}`,nextCorrelationId:()=>`correlation_${String(renders).padStart(26,"0")}`},bridge:native.bridge};
  host=new preparation.DesktopSystemStylePreparation(options);
  const ref=(await sources.inventory.headers()).find(value=>value.metadata.ref.id==="onepix-neutral")!.metadata.ref;
  const context={actor:"user" as const,task_scope:{kind:"global" as const},allow_global:true,operation_id:"resource_operation_case_native",timestamp:clock.now().toISOString()},sample={schema_version:1 as const,id:"human-short" as const,aspect:"9:16" as const};
  const before=await sources.inventory.read(ref),check=async()=>controller.signal.throwIfAborted();
  expect(await host.previewCases.read(context,ref,sample,controller.signal,check)).toBeUndefined();expect(renders).toBe(0);expect(taskIds).toBe(0);
  expect(await host.previewCases.prepare(context,ref,sample,controller.signal,check)).toEqual({state:"ready",issues:[]});const count=renders;expect(count).toBeGreaterThan(0);
  const media=await host.previewCases.read(context,ref,sample,controller.signal,check);expect(media?.admission.request.sample).toEqual(sample);
  await host.close();host=new preparation.DesktopSystemStylePreparation({...options,ids:{...options.ids,nextTaskId:()=>{throw Error("Cached browsing cannot create another task");}}});
  expect(await host.previewCases.prepare({...context,operation_id:"resource_operation_case_native_reopen"},ref,sample,controller.signal,check)).toEqual({state:"ready",issues:[]});expect(renders).toBe(count);expect(taskIds).toBe(1);expect(await sources.inventory.read(ref)).toEqual(before);passed=true;
 }finally{
  clearTimeout(deadline);controller.abort();await host?.close();await native?.close();
  if(!passed){const destination=resolve("test-results/native-evidence",`style-case-failed-${randomUUID()}`);await mkdir(destination,{recursive:true});await cp(h.root,destination,{recursive:true});console.log(`Preserved local style case evidence: ${destination}`);}
  await rm(h.root,{recursive:true,force:true});
 }
},150000);
