import { MediaProcessSupervisor } from "@onepix/media/node";
import { createHash } from "node:crypto";
import { rm, readFile, writeFile, cp, mkdir, readdir, rename } from "node:fs/promises";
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
