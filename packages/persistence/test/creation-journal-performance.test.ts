import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { creationJournalEventSchema, reduceCreationJournal, type CreationJournalHeadV2 } from "@onepix/agent-contracts";
import { FileCreationJournalStore } from "../src/creation-journal-store.js";
import * as records from "../src/agent-record-file.js";

const task = `task_session_${"b".repeat(26)}`;
const size = 1024;
function message(sequence: number) {
  return creationJournalEventSchema.parse({
    schema_version: 2, task_session_id: task, event_id: `event:${sequence}`, sequence,
    timestamp: "2026-09-07T00:00:00Z", document_revision: 1, stage: "brief",
    payload: { type: "user.message", text: "本地合成的性能测试数据 ".repeat(48) },
  });
}

// Seed an already-committed journal without measuring fixture construction or
// making the benchmark depend on the speed of a thousand separate commits.
async function seed(root: string, count=size, makeEvent=message) {
  const dir=join(root,"creation-journals-v2");
  await mkdir(dir);
  function save(key:string, record:unknown) {
    const digest=createHash("sha256").update(records.canonicalAgentJson(record)).digest("hex");
    const json=records.canonicalAgentJson({digest,record,schema_version:1});
    return writeFile(join(dir,records.recordFileName(key)),json+"\n",{flag:"wx",mode:0o600});
  }
  let head: CreationJournalHeadV2 | undefined;
  for(let i=0;i<count;i+=16) {
    const writes=[];
    for(let j=i;j<Math.min(count,i+16);j++) {
      const event=makeEvent(j);
      head=reduceCreationJournal(head,event);
      writes.push(save(`${task}:event:${j}`,event));
    }
    await Promise.all(writes);
  }
  await save(`${task}:head`,head);
}

it("[agent-perf] reuses the verified part of a journal larger than the cache budget",async()=>{
  const root=await mkdtemp(join(tmpdir(),"onepix-replay-large-"));
  try {
    const count=92;
    await seed(root,count,sequence=>({...message(sequence),payload:{type:"user.message" as const,text:"界".repeat(65000)}}));
    const store=new FileCreationJournalStore(root);
    expect((await store.readHead(task))?.event_count).toBe(count);
    const read=vi.spyOn(records,"readAgentRecord");
    expect((await store.page(task,{after_sequence:count-2})).items[0]?.sequence).toBe(count-1);
    const suffix=read.mock.calls.filter(([, ,key])=>key.includes(":event:")).length;
    // 92 records of ~195 KB, of which at most 16 MiB can be retained.
    expect(suffix).toBeGreaterThan(0);
    expect(suffix).toBeLessThanOrEqual(9);
  } finally {
    vi.restoreAllMocks();
    await rm(root,{recursive:true,force:true});
  }
},120_000);

it("[agent-perf] bounds replay, polling and incremental append on a 1024-event journal", async () => {
  const root=await mkdtemp(join(tmpdir(),"onepix-replay-"));
  try {
    await seed(root);
    const store=new FileCreationJournalStore(root);
    const read=vi.spyOn(records,"readAgentRecord");
    const lease=vi.spyOn(records,"withAgentRecordLease");
    const eventsRead=()=>read.mock.calls.filter(([, ,key])=>key.includes(":event:")).length;
    const start=performance.now();
    const initial=await store.snapshot(task);
    const cold=performance.now()-start;
    expect(initial.events).toHaveLength(size);
    expect(eventsRead()).toBe(size);
    read.mockClear();
    lease.mockClear();
    const samples=[];
    for(let i=0;i<7;i++) {
      const tick=performance.now();
      const snapshot=await new FileCreationJournalStore(root).snapshot(task);
      samples.push(performance.now()-tick);
      expect(snapshot.events.at(-1)?.sequence).toBe(size-1);
    }
    const median=samples.sort((a,b)=>a-b)[3]!;
    console.info(`[agent-perf] events=${size} cold_ms=${Math.round(cold)} warm_median_ms=${Math.round(median)}`);
    // Absolute slack for noisy machines, relative guard on slower storage.
    expect(median).toBeLessThan(Math.max(250,cold/3));
    expect((await store.page(task,{after_sequence:size-3})).items).toHaveLength(2);
    expect((await store.readHead(task))?.event_count).toBe(size);
    expect(eventsRead()).toBe(0);
    expect(lease).not.toHaveBeenCalled();
    expect(read.mock.calls.length).toBeLessThanOrEqual(18);
    await store.append(message(size),size);
    const updated=await store.snapshot(task);
    expect(updated.head?.event_count).toBe(size+1);
    expect(updated.events.at(-1)?.sequence).toBe(size);
    expect(eventsRead()).toBe(1);
  } finally {
    vi.restoreAllMocks();
    await rm(root,{recursive:true,force:true});
  }
},120_000);
