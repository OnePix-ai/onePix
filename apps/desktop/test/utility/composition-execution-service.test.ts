import { FfmpegMediaExecutor, MediaProcessSupervisor } from "@onepix/media/node";
import { createHash } from "node:crypto";
import { rm, readFile, writeFile, cp, mkdir, readdir, rename, realpath } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { canonicalCreationValue, type ArtifactStore, type CompositionExecutionBinding } from "@onepix/application";
import { FsArtifactStore, FsTaskStore, FsTaskWorkspaceStore, TaskResourceStore, FileCompositionExecutionStore } from "@onepix/persistence";
import { CompositionExecutionService, type AuthorizedCompositionExecution } from "../../src/utility/media/composition-execution-service.js";
import * as publicationPolicy from "../../src/utility/media/composition-execution-service.js";
import { harness,imagePlan,imageBytes,digest,taskId } from "../../../../packages/media/test/composition-fixture.js";
const roots:string[]=[];const signal=()=>new AbortController().signal;
const hash=(v:unknown)=>createHash("sha256").update(canonicalCreationValue(v)).digest("hex");
afterEach(async()=>{vi.restoreAllMocks();for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});
async function setup(){
 const h=await harness();roots.push(h.root);const tasksRoot=join(h.root,"tasks"),clock={now:()=>new Date("2026-09-08T00:00:00Z")};
 const artifacts=new FsArtifactStore(tasksRoot,clock),resources=new TaskResourceStore(tasksRoot),store=new FileCompositionExecutionStore(join(h.root,"owners"));
 await new FsTaskWorkspaceStore(tasksRoot).create({schema_version:1,task_id:taskId,display_title:"Actual preview owner fixture",output_policy:"global",created_at:clock.now().toISOString(),updated_at:clock.now().toISOString()});
 const tasks=new FsTaskStore(tasksRoot);await tasks.saveMetadata(taskId,{task_id:taskId,created_at:clock.now().toISOString(),input:{owner:"fixture"},status:"running"});
 const bytes=imageBytes([220,35,15]),plan=imagePlan([bytes]);const record=await artifacts.put({bytes,kind:"image",task_id:taskId,path:"original/source.png"});
 const work_ref=await resources.putJson(taskId,plan.document),sourceReceipt=await resources.putJson(taskId,{schema_version:1,record,evidence:plan.sources[0]!.evidence});
 let resolutions=0,reads=0,commits=0;
 const auth={owner:{kind:"representative",id:"owner1",digest:hash({owner:"fixture"})},task_id:taskId,scope:{kind:"global"},document:plan.document,document_digest:hash(plan.document),work_ref,variant:{id:"authored",revision:0,purpose:"preview",policy_version:"composition-v1"},sources:plan.sources,source_receipts:[sourceReceipt],scenes:plan.job.scenes,scene_receipts:[],styles:[],output:plan.output,thumbnail:{output:{...plan.output,id:`art_${"t".repeat(26)}`,kind:"image"},frame:15,width:90,height:160,fit:"contain"},budget:{schema_version:1,id:"child1",parent:{id:"original-budget",digest:hash({max_attempts:1})},policy_version:"test-v1",composition:{max_attempts:1,max_input_bytes:256*1024*1024,max_output_bytes:512*1024*1024,max_duration_ms:120000},thumbnail:{max_attempts:1,max_input_bytes:512*1024*1024,max_output_bytes:24*1024*1024,max_duration_ms:30000}},resolveBytes:async(ref,s)=>{s.throwIfAborted();reads++;return ref.digest===digest(bytes)?artifacts.get(taskId,record.path):undefined;}} satisfies AuthorizedCompositionExecution;
 const wrapped:ArtifactStore={get:artifacts.get.bind(artifacts),list:artifacts.list.bind(artifacts),put:async input=>{commits++;return artifacts.put(input);}};
 const options={authority:{resolve:async()=>{resolutions++;return auth;}},store,resources,artifacts:wrapped,runtime:h.runtime,utilityRoot:h.root};
 return{h,tasksRoot,artifacts,resources,store,tasks,auth,options,intent:{execution_id:"execution1",owner:{kind:"representative" as const,admission_id:"owner1"}},counts:()=>({resolutions,reads,commits})};
}
it("publishes real composed video and portrait thumbnail once, and verifies both after restart without a TaskRun",async()=>{
 const f=await setup(),service=new CompositionExecutionService(f.options);
 const calls=vi.spyOn(MediaProcessSupervisor.prototype,"run");
 const originalClaim=f.store.claimDispatch.bind(f.store);
 let waiting=0,release!:()=>void;
 const bothPrepared=new Promise<void>(resolve=>{release=resolve;});
 vi.spyOn(f.store,"claimDispatch").mockImplementation(async(binding,stage,correlation)=>{
  if(stage==="composition"){
   if(++waiting===2)release();
   await bothPrepared;
  }
  return originalClaim(binding,stage,correlation);
 });
 const results=await Promise.all([service.reconcile(f.intent,signal()),new CompositionExecutionService(f.options).reconcile(f.intent,signal())]);
 expect(waiting).toBe(2);
 const ffmpeg=calls.mock.calls.map(([request])=>request).filter(request=>request.executable==="ffmpeg");
 expect(ffmpeg.filter(request=>request.argv.includes("libx264"))).toHaveLength(1);
 expect(ffmpeg.filter(request=>request.argv.includes("png")&&request.argv.includes("-update"))).toHaveLength(1);
 const ready=results.find(v=>v.status==="ready");expect(ready).toBeDefined();if(!ready||ready.status!=="ready")throw Error("ready");
 expect(ready.video.evidence.video.frames).toBe(30);expect(ready.thumbnail.image).toMatchObject({width:90,height:160});expect(f.counts().commits).toBe(2);
 const replay=await new CompositionExecutionService(f.options).verify(f.intent,ready.receipt_ref,signal());expect(replay).toEqual(ready);expect(f.counts().commits).toBe(2);expect(await f.tasks.loadRun(taskId)).toBeUndefined();
 const evidenceDir=process.env.ONEPIX_COMPOSITION_EXECUTION_EVIDENCE_DIR;
 if(evidenceDir){await mkdir(evidenceDir,{recursive:true});await cp(f.tasksRoot,join(evidenceDir,"tasks"),{recursive:true});await cp(join(f.h.root,"owners"),join(evidenceDir,"owners"),{recursive:true});await writeFile(join(evidenceDir,"index.json"),JSON.stringify({kind:"development-owned-fixture",note:"Real file stores and supervised FFmpeg; representative owner authority is a bounded test fixture, not production style readiness",ready},null,2)+"\n");}
 f.auth.owner.digest="b".repeat(64);await expect(service.reconcile(f.intent,signal())).rejects.toThrow(/conflict/);
},30000);
it("publishes and verifies the thumbnail against delivered frame numbers", async () => {
 const f = await setup();
 f.auth.document.delivery_fps = { numerator: 60, denominator: 1 };
 f.auth.document_digest = hash(f.auth.document);
 f.auth.work_ref = await f.resources.putJson(taskId, f.auth.document);
 f.auth.thumbnail.frame = 45;
 const service = new CompositionExecutionService(f.options);
 const ready = await service.reconcile(f.intent, signal());
 if (ready.status !== "ready") throw Error("Expected complete publication");
 expect(ready.video.evidence.video).toMatchObject({ fps: { numerator: 60, denominator: 1 }, frames: 60 });
 expect(ready.thumbnail.image).toMatchObject({ width: 90, height: 160 });
 expect(await new CompositionExecutionService(f.options).verify(f.intent, ready.receipt_ref, signal())).toEqual(ready);
}, 60_000);

it("recovers original capture after committed video acknowledgement failure without re-encoding",async()=>{
 const f=await setup();let fail=true,puts=0;const service=new CompositionExecutionService({...f.options,artifacts:{...f.options.artifacts,put:async req=>{puts++;const r=await f.artifacts.put(req);if(fail){fail=false;throw Error("ack lost");}return r;}}});
 await expect(service.reconcile(f.intent,signal())).rejects.toThrow();expect(puts).toBe(1);
 const ready=await service.reconcile(f.intent,signal());expect(ready.status).toBe("ready");expect(puts).toBe(2);
},30000);
it("revalidates every existing exact job without republishing its numeric artifact", async () => {
 const f = await setup();
 const originals: (CompositionExecutionBinding | undefined)[] = [];
 const resolve = async (_intent: typeof f.intent, active: AbortSignal, original?: CompositionExecutionBinding) => {
  active.throwIfAborted(); originals.push(original && structuredClone(original)); return f.auth;
 };
 const put = f.resources.putJson.bind(f.resources); let jobs = 0;
 const publish = vi.spyOn(f.resources, "putJson").mockImplementation(async (...args) => {
  const value = args[1] as {kind?:string;operation?:string};
  if (value.kind === "composition" && value.operation === "compose_exact_timeline" && ++jobs > 1) throw Error("revalidation republished numeric job");
  return put(...args);
 });
 try {
  const ready = await new CompositionExecutionService({ ...f.options, authority: { resolve } }).reconcile(f.intent, signal());
  if (ready.status !== "ready") throw Error("Expected original complete publication");
  expect(jobs).toBe(1); expect(originals[0]).toBeUndefined();
  expect(originals.slice(1).length).toBeGreaterThanOrEqual(4);
  for (const original of originals.slice(1)) expect(original).toEqual(ready.binding);
  expect(f.counts().commits).toBe(2);
  expect(await readonlyService(f).verifyPublished(ready.binding, ready.receipt_ref, signal())).toEqual(ready);
 } finally { publish.mockRestore(); }
}, 30000);
it("refuses a missing original job at capture without rebuilding it or committing the output", async () => {
 const f = await setup(); let calls = 0, path: string | undefined;
 const resolve = async (_intent: typeof f.intent, active: AbortSignal, original?: CompositionExecutionBinding) => {
  active.throwIfAborted();
  if (++calls === 3) {
   if (!original) throw Error("capture did not retain its original job");
   path = join(f.tasksRoot, taskId, "resources", `j${original.job_ref.digest.slice(0,58)}.json`);
   await rename(path, `${path}-preserved`);
  }
  return f.auth;
 };
 try {
  await expect(new CompositionExecutionService({ ...f.options, authority: { resolve } }).reconcile(f.intent, signal())).rejects.toThrow();
  expect(path).toBeDefined();
  if (!path) throw Error("Expected actual original job removal at capture");
  await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
  expect(f.counts().commits).toBe(0);
  const attempt = (await f.store.lookup(f.intent))!.attempts.composition!;
  expect(attempt.dispatch).toBe("dispatched"); expect(attempt.capture_ref).toBeUndefined();
 } finally { if (path) await rename(`${path}-preserved`, path); }
}, 30000);
it("keeps capture without bytes pending, with no second composition attempt",async()=>{
 const f=await setup();let puts=0;const service=new CompositionExecutionService({...f.options,artifacts:{...f.options.artifacts,put:async()=>{puts++;throw Error("publication interrupted");}}});
 await expect(service.reconcile(f.intent,signal())).rejects.toThrow();const pending=await service.reconcile(f.intent,signal());expect(pending).toMatchObject({status:"pending",stage:"composition",reason:"publication"});expect(puts).toBe(1);
},30000);
it("persists unknown attempt on source failure and does not refund it on restart",async()=>{
 const f=await setup();f.auth.resolveBytes=async()=>{throw Error("original source unavailable");};const service=new CompositionExecutionService(f.options);
 await expect(service.reconcile(f.intent,signal())).rejects.toThrow();expect(await new CompositionExecutionService(f.options).reconcile(f.intent,signal())).toMatchObject({status:"pending",stage:"composition",reason:"unknown"});expect(f.counts().commits).toBe(0);
});
it("enforces aggregate input, output and whole-operation elapsed budgets without retries",async()=>{
 for(const mode of ["input","output","elapsed"]){const f=await setup();if(mode==="input")f.auth.budget.composition.max_input_bytes=1;if(mode==="output")f.auth.budget.composition.max_output_bytes=1;
 if(mode==="elapsed"){f.auth.budget.composition.max_duration_ms=20;f.auth.resolveBytes=async(_ref,s)=>{await new Promise<void>((_resolve,reject)=>{s.addEventListener("abort",()=>reject(s.reason),{once:true});if(s.aborted)reject(s.reason);});return undefined;};}
 const service=new CompositionExecutionService(f.options);await expect(service.reconcile(f.intent,signal())).rejects.toThrow();expect(f.counts().commits).toBe(0);
 const attempt=(await f.store.lookup(f.intent))!.attempts.composition!;
 if(attempt.dispatch==="prepared"){
  // Preparation consumed the original deadline before dispatch; it cannot be refunded.
  await expect(service.reconcile(f.intent,signal())).rejects.toThrow(/elapsed budget/);
  expect((await f.store.lookup(f.intent))!.attempts.composition).toEqual(attempt);
 }else expect(await service.reconcile(f.intent,signal())).toMatchObject({status:"pending",stage:"composition",reason:"unknown"});}
},30000);
it("rejects changed original output bytes and forged final receipt on replay",async()=>{
 const f=await setup(),service=new CompositionExecutionService(f.options),ready=await service.reconcile(f.intent,signal());if(ready.status!=="ready")throw Error("ready");
 const forged=await f.resources.putJson(taskId,{schema_version:1,forged:true});await expect(service.verify(f.intent,forged,signal())).rejects.toThrow();
 const path=join(f.tasksRoot,taskId,ready.video.record.path);const bytes=await readFile(path);bytes[bytes.length-10]=bytes[bytes.length-10]!^1;await writeFile(path,bytes);await expect(service.reconcile(f.intent,signal())).rejects.toThrow();
},30000);
it("verification cannot dispatch an unreserved execution and changed numeric work cannot reuse a reservation",async()=>{
 const f=await setup(),service=new CompositionExecutionService(f.options);
 await expect(service.verify(f.intent,f.auth.work_ref,signal())).rejects.toThrow();expect(f.counts().commits).toBe(0);
 f.auth.resolveBytes=async()=>undefined;await expect(service.reconcile(f.intent,signal())).rejects.toThrow();
 f.auth.document.brief.output.width=320;f.auth.document_digest=hash(f.auth.document);f.auth.work_ref=await f.resources.putJson(taskId,f.auth.document);
 await expect(service.reconcile(f.intent,signal())).rejects.toThrow(/conflict/);
});
it("cancels an actual kernel execution under its whole-operation deadline",async()=>{
 const f=await setup();f.auth.budget.composition.max_duration_ms=350;const started=Date.now(),service=new CompositionExecutionService(f.options);
 await expect(service.reconcile(f.intent,signal())).rejects.toThrow();expect(Date.now()-started).toBeLessThan(10000);expect(f.counts().commits).toBe(0);
 expect(await service.reconcile(f.intent,signal())).toMatchObject({status:"pending",stage:"composition",reason:"unknown"});
},15000);
it("preserves completed video when thumbnail publication is interrupted",async()=>{
 const f=await setup();let videos=0,thumbnails=0;
 const service=new CompositionExecutionService({...f.options,artifacts:{...f.options.artifacts,put:async req=>{if(req.kind==="image"){thumbnails++;throw Error("thumbnail publication interrupted");}videos++;return f.artifacts.put(req);}}});
 await expect(service.reconcile(f.intent,signal())).rejects.toThrow();
 expect(await new CompositionExecutionService({...f.options,artifacts:f.artifacts}).reconcile(f.intent,signal())).toMatchObject({status:"pending",stage:"thumbnail",reason:"publication"});
 expect(videos).toBe(1);expect(thumbnails).toBe(1);
},30000);
it.each([false,true])("recovers one expired export thumbnail while preserving the authenticated original video (larger input allowance: %s)",async enlarged=>{
 const f=await setup(),owner={kind:"pipeline-run" as const,id:"original_pipeline",digest:"b".repeat(64)};
 const intent={execution_id:"original_pipeline_execution",owner:{kind:"pipeline-run" as const,admission_id:owner.id,task_id:taskId,run_created_at:"2026-09-08T00:00:00Z",request_digest:"e".repeat(64)}};
 const budget=enlarged?{...f.auth.budget,policy_version:"short-drama-final-v1",
  composition:{...f.auth.budget.composition,max_input_bytes:384*1024*1024}}:f.auth.budget;
 const authorized={...f.auth,owner,budget,variant:{...f.auth.variant,id:enlarged?"final":f.auth.variant.id,purpose:"export" as const}};
 const options={...f.options,authority:{resolve:async()=>authorized}};
 const supervisor=vi.spyOn(MediaProcessSupervisor.prototype,"run");
 const execution=vi.spyOn(FfmpegMediaExecutor.prototype,"execute");
 const claim=f.store.claimDispatch.bind(f.store);
 const interrupt=vi.spyOn(f.store,"claimDispatch").mockImplementation(async(binding,stage,correlation)=>{
  const dispatched=await claim(binding,stage,correlation);
  if(stage==="thumbnail")throw Error("Interrupted after original dispatch");
  return dispatched;
 });
 await expect(new CompositionExecutionService(options).reconcile(intent,signal())).rejects.toThrow("Interrupted after original dispatch");
 interrupt.mockRestore();
 const original=(await f.store.lookup(intent))!;
 expect(original.attempts.composition?.terminal_ref).toBeDefined();
 expect(original.attempts.thumbnail).toMatchObject({dispatch:"dispatched"});
 expect(original.attempts.thumbnail?.capture_ref).toBeUndefined();
 const path=join(f.tasksRoot,taskId,original.binding.output_path),videoBefore=await readFile(path);
 const authority=vi.fn(async(active:AbortSignal)=>active.throwIfAborted());
 const request={original:original.binding,recovery_id:"series-episode-recovery-1",verifyAuthority:authority};
 const denied=async():Promise<never>=>{throw Error("Recovery resolved a producer");};
 const recoveryOptions={...options,authority:{resolve:denied}};
 const service=new CompositionExecutionService(recoveryOptions);
 expect(typeof service.recoverRetainedExport).toBe("function");
 await expect(service.recoverRetainedExport(request,signal())).rejects.toThrow(/expired/);
 const realNow=Date.now;vi.spyOn(Date,"now").mockImplementation(()=>realNow()+31_000);
 await readonlyService(f).preflightRetainedExport(request,signal());
 const attempts=await Promise.all([
  service.recoverRetainedExport(request,signal()),
  new CompositionExecutionService(recoveryOptions).recoverRetainedExport(request,signal()),
 ]);
 const ready=attempts.find(attempt=>attempt.status==="ready");if(!ready||ready.status!=="ready")throw Error("Expected recovered thumbnail");
 expect(ready.video.artifact.digest).toBe(digest(videoBefore));
 expect(ready.video.receipt_ref).toEqual(original.attempts.composition?.terminal_ref);
 expect(ready.video.evidence.video.frames).toBe(30);
 expect(ready.thumbnail.image).toMatchObject({width:90,height:160});
 expect(ready.thumbnail.artifact.id).not.toBe(original.binding.thumbnail.output.id);
 expect(ready.binding.budget.composition.max_input_bytes).toBe(256*1024*1024);
 expect(ready.binding.budget.parent).toEqual({id:budget.id,digest:hash(budget)});
 expect(execution.mock.calls.map(([job,context])=>[job.kind,context.compositionMaxInputBytes])).toEqual([
  ["composition",enlarged?384*1024*1024:undefined],["compositionThumbnail",undefined],
 ]);
 expect(await readFile(path)).toEqual(videoBefore);
 expect(await f.store.lookup(intent)).toEqual(original);
 const recoveredJournal=await f.store.lookup(ready.binding.intent);
 expect(recoveredJournal?.attempts.composition).toBeUndefined();
 expect(recoveredJournal?.attempts.thumbnail?.terminal_ref).toEqual(ready.receipt_ref);
 await expect(f.store.reserve(ready.binding,"composition")).rejects.toThrow(/only reserve a thumbnail/);
 const ffmpeg=supervisor.mock.calls.map(([command])=>command).filter(command=>command.executable==="ffmpeg");
 expect(ffmpeg.filter(command=>command.argv.includes("libx264"))).toHaveLength(1);
 expect(ffmpeg.filter(command=>command.argv.includes("png")&&command.argv.includes("-update"))).toHaveLength(1);
 const restarted=new CompositionExecutionService(recoveryOptions);
 const calls=supervisor.mock.calls.length,before=await persistedBytes(f.h.root);
 expect(await readonlyService(f).verifyRetainedExport({...request,receipt_ref:ready.receipt_ref},signal())).toEqual(ready);
 expect(await restarted.recoverRetainedExport(request,signal())).toEqual(ready);
 expect(await persistedBytes(f.h.root)).toEqual(before);
 expect(supervisor.mock.calls).toHaveLength(calls);
 await expect(restarted.recoverRetainedExport({...request,recovery_id:"other-recovery"},signal())).rejects.toThrow();
 await expect(restarted.verifyRetainedExport({...request,receipt_ref:original.attempts.composition!.terminal_ref!},signal())).rejects.toThrow(/recovery receipt differs/);
 await expect(restarted.verifyRetainedExport({...request,receipt_ref:ready.receipt_ref,verifyAuthority:async()=>{throw Error("authority changed");}},signal())).rejects.toThrow("authority changed");
 await writeFile(path,new Uint8Array(videoBefore.length));
 await expect(restarted.recoverRetainedExport(request,signal())).rejects.toThrow();
 expect(supervisor.mock.calls).toHaveLength(calls);
},30000);
it("caller cancellation consumes only the reserved stage and never dispatches on replay",async()=>{
 const f=await setup(),controller=new AbortController();
 f.auth.resolveBytes=async()=>{controller.abort(Error("original caller cancelled"));return undefined;};
 const service=new CompositionExecutionService(f.options);await expect(service.reconcile(f.intent,controller.signal)).rejects.toThrow();
 expect(await service.reconcile(f.intent,signal())).toMatchObject({status:"pending",stage:"composition",reason:"unknown"});expect(f.counts().commits).toBe(0);
});

function readonlyService(f: Awaited<ReturnType<typeof setup>>, artifacts: Partial<ArtifactStore> = {}) {
 const denied = async (): Promise<never> => { throw Error("Read-only verification attempted a mutation or authorization"); };
 return new CompositionExecutionService({ ...f.options,
  authority: { resolve: denied },
  runtime: new Proxy(f.options.runtime, { get() { throw Error("Read-only verification accessed the media runtime"); } }),
  resources: { resolve: f.resources.resolve.bind(f.resources), putJson: denied },
  artifacts: { get: f.artifacts.get.bind(f.artifacts), list: f.artifacts.list.bind(f.artifacts), put: denied, ...artifacts },
  store: { get: f.store.get.bind(f.store), admit: denied, reserve: denied, claimDispatch: denied, capture: denied, complete: denied },
 });
}
it("authenticates committed terminal records and current bytes through the guarded artifact read without discovery or fallback", async () => {
 const f = await setup(), ready = await new CompositionExecutionService(f.options).reconcile(f.intent, signal());
 if (ready.status !== "ready") throw Error("Expected actual common publication");
 const denied = async (): Promise<never> => { throw Error("unexpected separate artifact discovery or read"); };
 const verified = vi.spyOn(f.artifacts, "getVerified");
 const service = readonlyService(f, { get: denied, list: denied, getVerified: record => f.artifacts.getVerified(record) });
 expect(await service.verifyPublished(ready.binding, ready.receipt_ref, signal())).toEqual(ready);
 expect(verified.mock.calls.map(([record]) => record)).toEqual([ready.video.record, ready.thumbnail.record]);
 const manifestPath = join(f.tasksRoot, taskId, "artifacts.json"), manifestBytes = await readFile(manifestPath), manifest = JSON.parse(manifestBytes.toString());
 manifest.artifacts.find((record: {path:string}) => record.path === ready.video.record.path).created_at = "2026-09-08T00:00:01Z";
 await writeFile(manifestPath, JSON.stringify(manifest));
 await expect(service.verifyPublished(ready.binding, ready.receipt_ref, signal())).rejects.toThrow();
 await writeFile(manifestPath, manifestBytes);
 const refusal = Error("original_guarded_artifact_refusal");
 verified.mockRejectedValueOnce(refusal);
 await expect(service.verifyPublished(ready.binding, ready.receipt_ref, signal())).rejects.toBe(refusal);
 const path = join(f.tasksRoot, taskId, ready.video.record.path), bytes = await readFile(path);
 await writeFile(path, new Uint8Array(bytes.length));
 await expect(service.verifyPublished(ready.binding, ready.receipt_ref, signal())).rejects.toThrow();
 await writeFile(path, bytes); await rename(path, `${path}-preserved`);
 await expect(service.verifyPublished(ready.binding, ready.receipt_ref, signal())).rejects.toThrow();
 await rename(`${path}-preserved`, path);
 const controller = new AbortController(), cancelled = Error("original_terminal_read_cancelled"); controller.abort(cancelled);
 await expect(service.verifyPublished(ready.binding, ready.receipt_ref, controller.signal)).rejects.toBe(cancelled);
 expect(await service.verifyPublished(ready.binding, ready.receipt_ref, signal())).toEqual(ready);
}, 30000);
async function persistedBytes(root: string): Promise<Record<string, string>> {
 const result: Record<string, string> = {};
 async function visit(relative: string) {
  for (const item of await readdir(join(root, relative), { withFileTypes: true })) {
   const path = join(relative, item.name);
   if (item.isDirectory()) await visit(path);
   else if (item.isFile()) result[path] = digest(new Uint8Array(await readFile(join(root, path))));
   else throw Error("Unexpected entry in controlled evidence fixture");
  }
 }
 await visit(""); return result;
}
it("reads a completed original publication without any mutation, authorization or media runtime access", async () => {
 const f = await setup(), ready = await new CompositionExecutionService(f.options).reconcile(f.intent, signal());
 if (ready.status !== "ready") throw Error("Expected actual common publication");
 const before = await persistedBytes(f.h.root), counts = f.counts();
 const result = await readonlyService(f).verifyPublished(ready.binding, ready.receipt_ref, signal());
 expect(result).toEqual(ready);
 expect(result.video.evidence.video.frames).toBe(30);
 expect(await persistedBytes(f.h.root)).toEqual(before); expect(f.counts()).toEqual(counts);
}, 30000);
it("binds historical title assessment only to an exact fully verified publication object",async()=>{
 const current=await setup(),fresh=await new CompositionExecutionService(current.options).reconcile(current.intent,signal());if(fresh.status!=="ready")throw Error("current publication");
 expect(publicationPolicy.verifiedCompositionTitlePolicy(fresh)).toBeUndefined();
 expect(publicationPolicy.verifiedCompositionTitlePolicy(await readonlyService(current).verifyPublished(fresh.binding,fresh.receipt_ref,signal()))).toBeUndefined();
 const f=await setup(),document=structuredClone(f.auth.document),owner={kind:"pipeline-run" as const,id:"original_pipeline",digest:"b".repeat(64)},style={id:"original_style",kind:"style" as const,scope:{kind:"global" as const},revision:1,digest:"c".repeat(64)};
 document.resource_bindings=[{ref:style}];const work_ref=await f.resources.putJson(taskId,document),scene=f.auth.scenes[0]!;
 const scene_ref=await f.resources.putJson(taskId,{schema_version:1,budget_id:`pipeline_style_${owner.digest}`,work:{id:document.id,revision:document.revision,digest:hash(document)},style,media_source:f.auth.sources[0]!.artifact,output:{width:document.brief.output.width,height:document.brief.output.height},scene,planes:[]});
 const authorized={...f.auth,owner,document,document_digest:hash(document),work_ref,styles:[style],scene_receipts:[scene_ref],budget:{...f.auth.budget,id:`pipeline_media_${hash(owner.id)}`,parent:{id:owner.id,digest:"d".repeat(64)},policy_version:"pipeline-composition-v1"}};
 const intent={execution_id:"original_pipeline_execution",owner:{kind:"pipeline-run" as const,admission_id:owner.id,task_id:taskId,run_created_at:"2026-09-08T00:00:00Z",request_digest:"e".repeat(64)}};
 const ready=await new CompositionExecutionService({...f.options,authority:{resolve:async()=>authorized}}).reconcile(intent,signal());if(ready.status!=="ready")throw Error("original publication");
 expect(publicationPolicy.verifiedCompositionTitlePolicy(ready)).toBeUndefined();
 const verified=await readonlyService(f).verifyPublished(ready.binding,ready.receipt_ref,signal());
 expect(publicationPolicy.verifiedCompositionTitlePolicy(verified)).toEqual({historicalTitleFallback:true});
 expect(Object.isFrozen(publicationPolicy.verifiedCompositionTitlePolicy(verified))).toBe(true);
 expect(publicationPolicy.verifiedCompositionTitlePolicy(structuredClone(verified))).toBeUndefined();
 const digest=verified.video.artifact.digest;verified.video.artifact.digest="f".repeat(64);
 expect(publicationPolicy.verifiedCompositionTitlePolicy(verified)).toBeUndefined();verified.video.artifact.digest=digest;
 expect(publicationPolicy.verifiedCompositionTitlePolicy(verified)).toEqual({historicalTitleFallback:true});
},30000);

it("rejects changed protected binding, forged receipts, and changed original output bytes while reading", async () => {
 const f = await setup(), ready = await new CompositionExecutionService(f.options).reconcile(f.intent, signal());
 if (ready.status !== "ready") throw Error("Expected actual common publication");
 const service = readonlyService(f);
 await expect(service.verifyPublished({ ...ready.binding, owner_digest: "f".repeat(64) }, ready.receipt_ref, signal())).rejects.toThrow();
 const forged = await f.resources.putJson(taskId, { schema_version: 1, execution_id: ready.binding.intent.execution_id, binding_digest: hash(ready.binding), video_receipt: ready.video.receipt_ref, thumbnail_receipt: ready.video.receipt_ref });
 await expect(service.verifyPublished(ready.binding, forged, signal())).rejects.toThrow();
 for (const record of [ready.video.record, ready.thumbnail.record]) {
  const path = join(f.tasksRoot, taskId, record.path), original = await readFile(path);
  await writeFile(path, new Uint8Array(original.length));
  await expect(service.verifyPublished(ready.binding, ready.receipt_ref, signal())).rejects.toThrow();
  await writeFile(path, original);
 }
 const controller = new AbortController(); controller.abort(Error("Original caller cancelled"));
 await expect(service.verifyPublished(ready.binding, ready.receipt_ref, controller.signal)).rejects.toThrow("Original caller cancelled");
 expect(await service.verifyPublished(ready.binding, ready.receipt_ref, signal())).toEqual(ready);
}, 30000);

it.each(["unknown", "video", "thumbnail"] as const)("cannot repair or dispatch an original %s pending publication while reading", async mode => {
 const f = await setup();
 if (mode === "unknown") f.auth.resolveBytes = async () => undefined;
 const execution = new CompositionExecutionService({ ...f.options, artifacts: { ...f.options.artifacts, put: async request => {
  if (mode === "video" && request.kind === "video" || mode === "thumbnail" && request.kind === "image") throw Error("Original publication interrupted");
  return f.options.artifacts.put(request);
 } } });
 await expect(execution.reconcile(f.intent, signal())).rejects.toThrow();
 const pending = await execution.reconcile(f.intent, signal());
 if (pending.status !== "pending") throw Error("Expected original unfinished publication");
 const before = await persistedBytes(f.h.root), counts = f.counts();
 await expect(readonlyService(f).verifyPublished(pending.binding, f.auth.work_ref, signal())).rejects.toThrow(/pending/iu);
 expect(await persistedBytes(f.h.root)).toEqual(before); expect(f.counts()).toEqual(counts);
}, 30000);

it("requires every original work, job, source, capture and terminal JSON without recreating missing evidence", async () => {
 const f = await setup(), ready = await new CompositionExecutionService(f.options).reconcile(f.intent, signal());
 if (ready.status !== "ready") throw Error("Expected actual common publication");
 const service = readonlyService(f);
 for (const ref of [ready.binding.work_ref, ready.binding.job_ref, ...ready.binding.source_receipts,
  ready.video.capture_ref, ready.video.receipt_ref, ready.thumbnail.capture_ref, ready.thumbnail.receipt_ref, ready.receipt_ref]) {
  const path = join(f.tasksRoot, taskId, "resources", `j${ref.digest.slice(0, 58)}.json`);
  await rename(path, `${path}.unavailable`);
  try {
   await expect(service.verifyPublished(ready.binding, ready.receipt_ref, signal())).rejects.toThrow();
   await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await rename(`${path}.unavailable`, path); }
 }
 expect(await service.verifyPublished(ready.binding, ready.receipt_ref, signal())).toEqual(ready);
}, 30000);

it("resumes a prepared reservation after owner revalidation is interrupted before dispatch", async () => {
 const f = await setup();
 let calls = 0;
 const service = new CompositionExecutionService({
  ...f.options,
  authority: { resolve: async () => {
   if (++calls === 2) throw Error("interrupted before dispatch");
   return f.auth;
  } },
 });
 await expect(service.reconcile(f.intent, signal())).rejects.toThrow("interrupted before dispatch");
 const before = await f.store.lookup(f.intent);
 expect(before?.attempts.composition?.dispatch).toBe("prepared");
 expect(f.counts().commits).toBe(0);
 const recovered = await new CompositionExecutionService(f.options).reconcile(f.intent, signal());
 expect(recovered.status).toBe("ready");
 expect((await f.store.lookup(f.intent))?.attempts.composition?.correlation_id).toBe(before?.attempts.composition?.correlation_id);
 expect(f.counts().commits).toBe(2);
}, 30000);

it("validates a thumbnail from its committed video without replanning original scenes", async () => {
 const f = await setup();
 let videoCommitted = false, checks = 0;
 const service = new CompositionExecutionService({
  ...f.options,
  authority: {
   resolve: async () => {
    if (videoCommitted) throw Error("unexpected full source replan");
    return f.auth;
   },
   verifyDerivative: async (binding, active) => {
    active.throwIfAborted();
    expect(binding.owner_digest).toBe(f.auth.owner.digest);
    expect(binding.task_id).toBe(f.auth.task_id);
    checks++;
   },
  },
  artifacts: {
   ...f.options.artifacts,
   put: async request => {
    const record = await f.options.artifacts.put(request);
    if (request.kind === "video") videoCommitted = true;
    return record;
   },
  },
 });
 const result = await service.reconcile(f.intent, signal());
 expect(result.status).toBe("ready");
 expect(checks).toBe(3);
 expect(f.counts().commits).toBe(2);
}, 30000);

it("keeps thumbnail authorization checks inside the original deadline without refunding preparation", async () => {
 const f = await setup();
 f.auth.budget.thumbnail.max_duration_ms = 20;
 const service = new CompositionExecutionService({
  ...f.options,
  authority: {
   ...f.options.authority,
   verifyDerivative: async (_binding, active) => {
    active.throwIfAborted();
    await new Promise<void>((_resolve, reject) => active.addEventListener("abort", () => reject(active.reason), { once: true }));
   },
  },
 });
 await expect(service.reconcile(f.intent, signal())).rejects.toThrow(/elapsed budget/);
 const before = await f.store.lookup(f.intent);
 expect(before?.attempts.composition?.terminal_ref).toBeDefined();
 expect(before?.attempts.thumbnail?.dispatch).toBe("prepared");
 expect(f.counts().commits).toBe(1);
 await expect(service.reconcile(f.intent, signal())).rejects.toThrow(/elapsed budget/);
 expect((await f.store.lookup(f.intent))?.attempts.thumbnail).toEqual(before?.attempts.thumbnail);
 expect(f.counts().commits).toBe(1);
}, 30000);


/** Original development host pixels/DOM plus real protected stores and local FFmpeg, frozen before cold reads. */
async function styledOriginalPipeline(policy:"v1"|"v3"){
 const f=await setup(),domain=await import("@onepix/domain"),media=await import("@onepix/media"),application=await import("@onepix/application"),persistence=await import("@onepix/persistence"),resources=await import("@onepix/resources/node"),{TemplateRenderService}=await import("../../src/utility/media/template-render-service.js"),{StyleSceneRenderService}=await import("../../src/utility/media/style-scene-render-service.js"),{pipelineRunCompositionFixture}=await import("../../../../packages/application/test/pipeline-run-composition-fixture.js");
 const fixtureRoot=new URL("../../../../packages/media/test/fixtures/composition-style/",import.meta.url),fixture=JSON.parse(await readFile(new URL("fixture.json",fixtureRoot),"utf8")),capture=fixture.renders.find((value:{file:string})=>value.file==="title-640x360.png"),png=new Uint8Array(await readFile(new URL(capture.file,fixtureRoot))),observed=media.renderTextMeasurementSchema.parse(JSON.parse(capture.observed_measurement_bytes));
 const document=structuredClone(f.auth.document),shot=document.shots[0]!,clip=document.timeline.clips[0]!;
 document.brief.title="Original metadata title";document.brief.output={...document.brief.output,width:640,height:360};
 const recipe=domain.creationShotRecipeSchema.parse({schema_version:1,policy:"caption-recipe-v1",bundle:{id:"onepix.1080x1920.fixture",version:"1.0.0",digest:"a".repeat(64)},parameters:{title:observed.content},title:observed.content,layout:{id:"fixture",description:"Original explicit title",layers:["media","title"],regions:{media:{x:0,y:0,width:1,height:1},title:{x:0.1,y:0.1,width:0.8,height:0.2}}},overrides:{}});
 document.shots=[{...shot,id:"first",duration_frames:15,recipe},{...structuredClone(shot),id:"later",duration_frames:15,recipe}];document.timeline.clips=[{...clip,shot_id:"first",duration_frames:15},{...structuredClone(clip),id:"later_clip",shot_id:"later",start_frame:15,duration_frames:15}];document.resource_bindings=[{ref:capture.style}];
 const base=pipelineRunCompositionFixture(),id="original_styled_pipeline",request=base.request,budget={...f.auth.budget,id:`pipeline_media_${hash(id)}`,parent:{id,digest:"d".repeat(64)},policy_version:"pipeline-composition-v1"};
 const owner=application.pipelineRunCompositionRecordSchema.parse({...base,id,execution_id:"original_styled_execution",run:{...base.run,origin:{kind:"creation",operation_id:"original",task_session_id:`task_session_${"o".repeat(26)}`}},request,request_digest:hash(request),checkpoint:{...base.checkpoint,request_sha256:hash(request)},document,document_digest:hash(document),styles:[capture.style],budget,snapshots:{...base.snapshots,creation:{operation_id:"original",task_session_id:`task_session_${"o".repeat(26)}`,admission_digest:"a".repeat(64),identity_digest:"b".repeat(64),input_digest:hash(request),source_kind:"direct"}}});
 const intent={execution_id:owner.execution_id,owner:{kind:"pipeline-run" as const,admission_id:id,task_id:taskId,run_created_at:owner.run.created_at,request_digest:owner.request_digest}},styleBudget={schema_version:1 as const,id:`pipeline_style_${policy==="v3"?"v3_":""}${hash(owner)}`,task_id:taskId,scope:owner.scope,parent:{kind:"pipeline-run" as const,id,digest:hash(owner)},policy_version:1 as const,created_at:owner.run.created_at,max_attempts:2,max_bytes:2*media.mediaLimits.maxPngBytes,max_duration_ms:2*media.mediaLimits.renderTimeoutMs};
 const managedPath=join(f.h.root,"managed");await mkdir(managedPath);const managed=await realpath(managedPath),attempts=new persistence.FileStyleRenderAttemptStore(join(f.h.root,"owners"));let serial=0;
 const sceneService=new StyleSceneRenderService({authority:{resolve:async value=>({budget:styleBudget,context:{actor:"system",task_scope:owner.scope,allow_global:true},profile:fixture.source_profile,scene:{schema_version:1,task_id:taskId,shot_id:value.shot_id,output:{width:640,height:360},media:f.auth.sources[0]!.artifact,title:observed.content,caption:null,layout:{kind:"automatic"}},work:{id:document.id,revision:document.revision,digest:hash(document)},text:[{role:"title",content:observed.content,start_frame:0,duration_frames:15}]})},artifacts:f.artifacts,resources:f.resources,attempts,fonts:new resources.StyleFontLoader({packagedRoot:new URL("../../../../resources",import.meta.url).pathname,files:new persistence.FileResourceAttachmentStore({root:f.h.root,isSystemId:()=>false})}),publisher:new resources.StylePlanePublisher(managed),render:new TemplateRenderService({bundleLoader:new resources.ImmutableTemplateBundleLoader(managed),ids:{nextRenderRequestId:()=>`render_${String(++serial).padStart(26,"0")}`,nextCorrelationId:()=>`correlation_${String(serial).padStart(26,"0")}`},bridge:{render:async payload=>({schema_version:1,task_id:payload.request.task_id,correlation_id:payload.request.correlation_id,width:640,height:360,has_alpha:true,png:png.slice().buffer,png_sha256:digest(png),diagnostics:[],text_measurements:[observed],render_duration_ms:30})}})});
 const scenes:import("@onepix/media").CompositionScene[]=[],receipts:import("@onepix/domain").ResourceRef[]=[];
 for(const shot of document.shots){const ready=await sceneService.reconcile({budget_id:styleBudget.id,shot_id:shot.id},signal());if(ready.status!=="ready")throw Error("Original style fixture pending");
  if(policy==="v1"){
   // Freeze a V1 archive fixture from the original observed host resources; no archived bytes are changed by a reader.
   const manifest=JSON.parse(new TextDecoder().decode((await f.resources.resolve(ready.manifest_ref)).bytes));manifest.schema_version=1;
   for(const plane of manifest.scene.layers){if(plane.kind!=="raster"||!plane.text)continue;const {schema_version:_version,...fields}=plane.text.measurement,m=media.historicalCompositionTextMeasurementV1Schema.parse({schema_version:1,...fields});plane.text={measurement:m,measurement_ref:await f.resources.putJson(taskId,m)};}
   scenes.push(media.compositionSceneSchema.parse(manifest.scene));receipts.push(await f.resources.putJson(taskId,manifest));
  }else{scenes.push(ready.scene);receipts.push(ready.manifest_ref);}
 }
 const work_ref=await f.resources.putJson(taskId,document),authorized:AuthorizedCompositionExecution={...f.auth,owner:{kind:"pipeline-run",id,digest:hash(owner)},document,document_digest:hash(document),work_ref,scenes,scene_receipts:receipts,styles:[capture.style],budget,resolveBytes:async(ref,active)=>{if(ref.digest===digest(png))return png;const original=await f.auth.resolveBytes(ref,active);if(original)return original;return (await f.resources.resolve(ref as import("@onepix/domain").ResourceRef,active)).bytes;}};
 const options={...f.options,styleRenderAttempts:attempts,authority:{resolve:async()=>authorized}},cold=()=>new CompositionExecutionService({...options,resources:{resolve:f.resources.resolve.bind(f.resources),putJson:async()=>{throw Error("Cold read must not publish");}},artifacts:{get:f.artifacts.get.bind(f.artifacts),list:f.artifacts.list.bind(f.artifacts),put:async()=>{throw Error("Cold read must not write");}},authority:{resolve:async()=>{throw Error("Cold read must not resolve execution");}}});
 return {...f,owner,intent,authorized,options,cold,attempts};
}
it("reopens a real styled repair publication using the protected parent style allowance and requires its original capture",async()=>{
 const f=await styledOriginalPipeline("v3"),{FfmpegMediaExecutor}=await import("@onepix/media/node"),originalExecute=FfmpegMediaExecutor.prototype.execute;
 const fail=vi.spyOn(FfmpegMediaExecutor.prototype,"execute").mockImplementation(async function(this:InstanceType<typeof FfmpegMediaExecutor>,...args){if(args[0].kind==="composition")throw Error("Original composition outcome unknown");return originalExecute.apply(this,args);});
 try{await expect(new CompositionExecutionService(f.options).reconcile(f.intent,signal())).rejects.toThrow("outcome unknown");}finally{fail.mockRestore();}
 const parent=(await f.store.lookup(f.intent))!,application=await import("@onepix/application"),{localRepairAuthorized}=await import("../../../../packages/node-engine/src/internal/utility/composition/local-composition-repair.js"),record=application.deriveLocalCompositionRepair({owner:f.owner,binding:parent.binding,attempt:parent.attempts.composition!},hash),childAuth=localRepairAuthorized(record,f.authorized),child=await new CompositionExecutionService({...f.options,authority:{resolve:async()=>childAuth}}).reconcile(record.child_intent,signal());if(child.status!=="ready")throw Error("Expected real repaired media");
 expect(child.binding.budget.composition).toEqual(parent.binding.budget.composition);expect(child.binding.budget.thumbnail).toEqual(parent.binding.budget.thumbnail);
 const before=await persistedBytes(f.h.root),policy={record,binding:parent.binding};expect(await f.cold().verifyPublished(child.binding,child.receipt_ref,signal(),policy)).toEqual(child);await expect(f.cold().verifyPublished(child.binding,child.receipt_ref,signal(),{record,binding:{...parent.binding,owner_digest:"f".repeat(64)}})).rejects.toThrow();
 const manifest=JSON.parse(new TextDecoder().decode((await f.resources.resolve(parent.binding.scene_receipts[1]!)).bytes)),capture=manifest.planes[0].host_receipt_ref,path=join(f.tasksRoot,taskId,"resources",`j${capture.digest.slice(0,58)}.json`),bytes=await readFile(path);await rm(path);
 await expect(f.cold().verifyPublished(child.binding,child.receipt_ref,signal(),policy)).rejects.toThrow();await writeFile(path,bytes);
 expect(await persistedBytes(f.h.root)).toEqual(before);expect(await f.store.get(parent.binding)).toEqual(parent);
 for(const ref of parent.binding.scene_receipts){const original=JSON.parse(new TextDecoder().decode((await f.resources.resolve(ref)).bytes));for(const proof of original.planes)await rm(join(f.tasksRoot,taskId,proof.record.path));}await rm(join(f.tasksRoot,taskId,"original/source.png"));
 const withoutPNGs=await persistedBytes(f.h.root);expect(await f.cold().verifyPublished(child.binding,child.receipt_ref,signal(),policy)).toEqual(child);expect(await persistedBytes(f.h.root)).toEqual(withoutPNGs);expect(await f.store.get(parent.binding)).toEqual(parent);
},30000);
it("cold reads a persisted V1 pipeline publication with a later explicit recipe title and its exact original allowance",async()=>{
 const f=await styledOriginalPipeline("v1"),ready=await new CompositionExecutionService(f.options).reconcile(f.intent,signal());if(ready.status!=="ready")throw Error("Expected original V1 styled output");
 expect(await f.cold().verifyPublished(ready.binding,ready.receipt_ref,signal())).toEqual(ready);
 const {originalPipelineStyleBudget}=await import("../../src/utility/composition/historical-scene-policy.js"),first=f.authorized.scenes[0]!,manifest=JSON.parse(new TextDecoder().decode((await f.resources.resolve(f.authorized.scene_receipts[0]!)).bytes));
 const laterManifest=JSON.parse(new TextDecoder().decode((await f.resources.resolve(f.authorized.scene_receipts[1]!)).bytes)),laterCapture=laterManifest.planes[0].host_receipt_ref,path=join(f.tasksRoot,taskId,"resources",`j${laterCapture.digest.slice(0,58)}.json`),bytes=await readFile(path);await rm(path);await expect(f.cold().verifyPublished(ready.binding,ready.receipt_ref,signal())).rejects.toThrow();await writeFile(path,bytes);
 expect(originalPipelineStyleBudget(ready.binding,manifest.budget_id).max_attempts).toBe(2);expect(first.layers.some(layer=>layer.kind==="raster"&&layer.text?.measurement.schema_version===1)).toBe(true);
 const ordered=structuredClone(ready.binding),document=structuredClone(f.authorized.document);document.shots.reverse();delete document.shots[1]!.recipe;document.timeline.clips.reverse();ordered.document=document;
 expect(originalPipelineStyleBudget(ordered,manifest.budget_id).max_attempts).toBe(2);document.shots[1]!.recipe={...f.authorized.document.shots[0]!.recipe!,title:""};expect(originalPipelineStyleBudget(ordered,manifest.budget_id).max_attempts).toBe(1);
 for(const ref of ready.binding.scene_receipts){const original=JSON.parse(new TextDecoder().decode((await f.resources.resolve(ref)).bytes));for(const proof of original.planes)await rm(join(f.tasksRoot,taskId,proof.record.path));}await rm(join(f.tasksRoot,taskId,"original/source.png"));const withoutPNGs=await persistedBytes(f.h.root);expect(await f.cold().verifyPublished(ready.binding,ready.receipt_ref,signal())).toEqual(ready);expect(await persistedBytes(f.h.root)).toEqual(withoutPNGs);
},30000);
