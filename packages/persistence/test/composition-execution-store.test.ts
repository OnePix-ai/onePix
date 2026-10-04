import { agentRecordNamespaceReference, recordFileName, writeAgentRecord } from "../src/agent-record-file.js";
import { resourceRefSchema } from "@onepix/domain";
import { mkdtemp, rm, writeFile, readFile, rename, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect,it,vi } from "vitest";
import { FileCompositionExecutionStore } from "../src/composition-execution-store.js";
import { compositionExecutionBindingSchema } from "@onepix/application";
import { imagePlan,imageBytes,taskId } from "../../media/test/composition-fixture.js";
it("reserves each stage once across instances and preserves original captures across restart",async()=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-execution-journal-"));
 try{
 const {ref,binding}=fixture();
 const store=new FileCompositionExecutionStore(root);await store.admit(binding);
 const reserved=await Promise.all([store.reserve(binding,"composition"),new FileCompositionExecutionStore(root).reserve(binding,"composition")]);
 expect(reserved.map(r=>r.status).sort()).toEqual(["existing","reserved"]);
 expect(reserved[0].attempt).toEqual(reserved[1].attempt);
 await store.claimDispatch(binding,"composition",(await store.get(binding)).attempts.composition!.correlation_id);
 await store.capture(binding,"composition",ref);
 expect((await new FileCompositionExecutionStore(root).get(binding)).attempts.composition?.capture_ref).toEqual(ref);
 await expect(store.admit({...binding,intent:{...binding.intent,execution_id:"execution2"}})).rejects.toThrow(/budget/);
 await expect(store.admit({...binding,owner_digest:"b".repeat(64)})).rejects.toThrow(/conflict/);
 await expect(store.capture(binding,"thumbnail",ref)).rejects.toThrow();
 const directory=await agentRecordNamespaceReference(root,"composition-executions-v1");
 await writeFile(join(directory.path,recordFileName("execution:execution1")),"{");
 await expect(store.get(binding)).rejects.toThrow();
 await expect(new FileCompositionExecutionStore(root).admit(binding)).rejects.toThrow(/quarantined/);
 }finally{await rm(root,{recursive:true,force:true});}
});

function fixture(){
 const ref=resourceRefSchema.parse({schema_version:1,id:`res_${"r".repeat(26)}`,task_id:taskId,digest:"a".repeat(64)});
 const plan=imagePlan([imageBytes([10,20,30])]);
 const binding=compositionExecutionBindingSchema.parse({schema_version:1,intent:{execution_id:"execution1",owner:{kind:"representative",admission_id:"owner1"}},owner_digest:"a".repeat(64),task_id:taskId,scope:{kind:"global"},document:plan.document,document_digest:"a".repeat(64),work_ref:ref,variant:{id:"authored",revision:0,purpose:"preview",policy_version:"composition-v1"},sources:plan.sources,source_receipts:[ref],scenes:[],scene_receipts:[],styles:[],inputs:plan.sources.map(s=>s.artifact),output_path:`media/${plan.output.id}.mp4`,thumbnail_path:`media/art_${"t".repeat(26)}.png`,output:plan.output,thumbnail:{output:{...plan.output,id:`art_${"t".repeat(26)}`,kind:"image"},frame:0,width:90,height:160,fit:"contain"},job_ref:ref,job_digest:"a".repeat(64),budget:{schema_version:1,id:"budget1",parent:{id:"parent1",digest:"a".repeat(64)},policy_version:"v1",composition:{max_attempts:1,max_input_bytes:1024,max_output_bytes:1024,max_duration_ms:1000},thumbnail:{max_attempts:1,max_input_bytes:1024,max_output_bytes:1024,max_duration_ms:1000}}});
 return {ref,binding};
}

it("looks up only an existing exact original intent after reconstruction without changing its attempts", async () => {
 const root=await mkdtemp(join(tmpdir(),"onepix-execution-lookup-"));
 try {
  const {binding,ref}=fixture(),store=new FileCompositionExecutionStore(root);
  expect(await store.lookup(binding.intent)).toBeUndefined();
  const directory=await agentRecordNamespaceReference(root,"composition-executions-v1");
  expect((await readdir(directory.path)).filter(name=>name.endsWith(".json"))).toEqual([]);
  await store.admit(binding);const original=await store.reserve(binding,"composition");
  await store.claimDispatch(binding,"composition",(await store.get(binding)).attempts.composition!.correlation_id);
 await store.capture(binding,"composition",ref);
  const path=join(directory.path,recordFileName("execution:execution1")),before=await readFile(path);
  const found=await new FileCompositionExecutionStore(root).lookup(binding.intent);
  expect(found).toEqual(await store.get(binding));
  expect(found?.attempts.composition).toEqual({...original.attempt,dispatch:"dispatched",capture_ref:ref});
  expect(found?.attempts.thumbnail).toBeUndefined();
  expect(await readFile(path)).toEqual(before);
  found!.binding.owner_digest="f".repeat(64);
  expect((await store.lookup(binding.intent))?.binding.owner_digest).toBe(binding.owner_digest);
  await expect(store.lookup({...binding.intent,owner:{...binding.intent.owner,admission_id:"foreign_owner"}})).rejects.toThrow(/intent|identity/iu);
  await expect(store.lookup({...binding.intent,owner:{kind:"creation",admission_id:binding.intent.owner.admission_id}})).rejects.toThrow(/intent|identity/iu);
  expect(await readFile(path)).toEqual(before);
 } finally {await rm(root,{recursive:true,force:true});}
});

it("rejects missing original budget claims and quarantined execution records without recreating them", async () => {
 const root=await mkdtemp(join(tmpdir(),"onepix-execution-lookup-integrity-"));
 try {
  const {binding}=fixture(),store=new FileCompositionExecutionStore(root);await store.admit(binding);
  const directory=await agentRecordNamespaceReference(root,"composition-executions-v1");
  const budget=join(directory.path,recordFileName(`budget:${binding.budget.id}`));
  await rename(budget,`${budget}.unavailable`);
  await expect(store.lookup(binding.intent)).rejects.toThrow(/budget/iu);
  await expect(readFile(budget)).rejects.toMatchObject({code:"ENOENT"});
  await rename(`${budget}.unavailable`,budget);
  expect((await store.lookup(binding.intent))?.binding).toEqual(binding);
  const execution=join(directory.path,recordFileName(`execution:${binding.intent.execution_id}`));
  await writeFile(execution,"{");
  await expect(store.lookup(binding.intent)).rejects.toThrow();
  await expect(new FileCompositionExecutionStore(root).lookup(binding.intent)).rejects.toThrow(/quarantined/iu);
 } finally {await rm(root,{recursive:true,force:true});}
});

it("retains a prepared attempt across restart and atomically claims dispatch once", async () => {
 const root = await mkdtemp(join(tmpdir(), "onepix-execution-dispatch-"));
 try {
  const { binding } = fixture();
  const store = new FileCompositionExecutionStore(root);
  await store.admit(binding);
  const reserved = await store.reserve(binding, "composition");
  expect(reserved.attempt).toMatchObject({ dispatch: "prepared" });
  const restarted = new FileCompositionExecutionStore(root);
  expect((await restarted.reserve(binding, "composition")).attempt).toEqual(reserved.attempt);
  const claims = await Promise.all([
   store.claimDispatch(binding, "composition", reserved.attempt.correlation_id),
   restarted.claimDispatch(binding, "composition", reserved.attempt.correlation_id),
  ]);
  expect(claims.sort()).toEqual([false, true]);
  expect((await restarted.get(binding)).attempts.composition).toEqual({ ...reserved.attempt, dispatch: "dispatched" });
  await expect(store.claimDispatch(binding, "composition", "correlation_wrong")).rejects.toThrow();
 } finally {
  await rm(root, { recursive: true, force: true });
 }
});


it("does not infer dispatch permission from historical unknown evidence or refund an expired preparation", async () => {
 const root = await mkdtemp(join(tmpdir(), "onepix-execution-unknown-"));
 try {
  const { binding } = fixture();
  const store = new FileCompositionExecutionStore(root);
  await store.admit(binding);
  const { attempt } = await store.reserve(binding, "composition");
  const clock = vi.spyOn(Date, "now").mockReturnValue(attempt.deadline_at);
  await expect(store.claimDispatch(binding, "composition", attempt.correlation_id)).rejects.toThrow(/elapsed budget/);
  clock.mockRestore();
  const { dispatch: _dispatch, ...unknown } = attempt;
  const journal = await store.get(binding);
  await writeAgentRecord(root, "composition-executions-v1", `execution:${binding.intent.execution_id}`, {
   ...journal, attempts: { composition: unknown },
  });
  expect(await store.claimDispatch(binding, "composition", attempt.correlation_id)).toBe(false);
  expect((await store.get(binding)).attempts.composition).toEqual(unknown);
 } finally {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
 }
});

it.each(["prepared", "dispatched"] as const)("preserves the %s dispatch boundary when its actual writer process dies", async phase => {
 const { fork } = await import("node:child_process");
 const root = await mkdtemp(join(tmpdir(), "onepix-execution-process-"));
 const { binding } = fixture();
 binding.budget.composition.max_duration_ms = 10000;
 const input = join(root, "binding.json");
 await writeFile(input, JSON.stringify(binding));
 const worker = fork(new URL("./fixtures/composition-dispatch-writer.mts", import.meta.url), [root, input, phase], {
  execArgv: ["--import", join(process.cwd(), "scripts/register-typescript-relative-loader.mjs")],
  stdio: ["ignore", "ignore", "pipe", "ipc"],
 });
 let stderr = "";
 worker.stderr?.on("data", chunk => { stderr += String(chunk); });
 try {
  await new Promise<void>((resolve, reject) => {
   worker.once("message", () => resolve());
   worker.once("error", reject);
   worker.once("exit", code => reject(Error(`Writer exited ${code}: ${stderr}`)));
  });
  const exited = new Promise<void>(resolve => worker.once("exit", () => resolve()));
  worker.kill("SIGKILL");
  await exited;
  const restarted = new FileCompositionExecutionStore(root);
  const before = await restarted.get(binding);
  const attempt = before.attempts.composition!;
  expect(attempt.dispatch).toBe(phase);
  expect(await restarted.claimDispatch(binding, "composition", attempt.correlation_id)).toBe(phase === "prepared");
  const after = (await restarted.get(binding)).attempts.composition!;
  expect(after.correlation_id).toBe(attempt.correlation_id);
  expect(after.started_at).toBe(attempt.started_at);
  expect(after.deadline_at).toBe(attempt.deadline_at);
 } finally {
  if (worker.exitCode === null && worker.signalCode === null) worker.kill("SIGKILL");
  await rm(root, { recursive: true, force: true });
 }
}, 15000);
