import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {SeriesCoordinator} from "@onepix/application";
import {FileSeriesRunStore} from "../src/series-run-store.js";
import {seriesCoordinatorFixture} from "../../application/test/series-coordinator-fixture.js";
it("retains original node identities and admits one concurrent journal revision after restart",async()=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-series-run-"));try{const f=await seriesCoordinatorFixture();await f.create().run({id:"run_A",plan:f.reference},new AbortController().signal);const original={...f.read(),revision:0},store=()=>new FileSeriesRunStore(root);expect(await store().compareAndSwap(null,original)).toBe(true);expect(await store().load("run_A")).toEqual(original);const outcomes=await Promise.all([store().compareAndSwap(0,{...original,revision:1,cancelled:true}),store().compareAndSwap(0,{...original,revision:1,cancelled_episode_ids:["E2"]})]);expect(outcomes.filter(Boolean)).toHaveLength(1);const current=(await store().load("run_A"))!;expect(current.nodes.map(row=>row.task_id)).toEqual(original.nodes.map((row:any)=>row.task_id));await expect(store().compareAndSwap(1,{...current,revision:2,root:{...current.root,identity_digest:"f".repeat(64)}})).rejects.toThrow("series_run_original_identity");}finally{await rm(root,{recursive:true,force:true});}
});

it("reserves one verified failed episode and resumes its exact identity after restart", async () => {
 const root = await mkdtemp(join(tmpdir(), "onepix-series-run-"));
 try {
  const fixture = await seriesCoordinatorFixture(), signal = new AbortController().signal;
  const input = { id: "run_A", plan: fixture.reference };
  fixture.fail("E1");
  await fixture.create().run(input, signal);
  const original = { ...fixture.read(), revision: 0 };
  const failed = original.nodes.find(node => node.id === "E1")!;
  const claim = { checkpoint_digest: "a".repeat(64), failure_digest: "b".repeat(64) };
  const store = new FileSeriesRunStore(root);
  expect(await store.compareAndSwap(null, original)).toBe(true);

  let decisions = 0, recoveries = 0, originalPresent = true;
  const coordinator = () => new SeriesCoordinator({
   ...fixture.options,
   store: new FileSeriesRunStore(root),
   authorizeCheckpointRecovery: async (plan, journal, node) => {
    expect(plan).toEqual(fixture.plan);
    expect(journal).toEqual(original);
    expect(node).toEqual(failed);
    decisions++;
    return claim;
   },
   execution: {
    ...fixture.options.execution,
    dispatch: async () => { throw Error("existing episode was dispatched"); },
    lookup: async node => {
     expect(node.task_id).toBe(failed.task_id);
     expect(node.operation_id).toBe(failed.operation_id);
     expect(node.checkpoint_recovery).toEqual(claim);
     return { status: originalPresent ? "resumable" : "not-submitted" };
    },
    recover: async node => {
     expect((await store.load(input.id))?.active_media_node).toBe("E1");
     expect(node.checkpoint_recovery).toEqual(claim);
     recoveries++;
     if (recoveries === 1) throw Error("interrupted before checkpoint recovery");
     return { status: "failed", reason: "later recovery failed" };
    },
   },
  });

  await expect(coordinator().run(input, signal)).rejects.toThrow("interrupted before checkpoint recovery");
  const reserved = (await store.load(input.id))!;
  expect(reserved).toEqual({
   ...original, revision: 1, active_media_node: "E1",
   nodes: original.nodes.map(node => node.id === "E1" ? { ...node, status: "unknown", checkpoint_recovery: claim } : node),
  });
  originalPresent = false;
  await expect(coordinator().run(input, signal)).resolves.toMatchObject({ kind: "pending" });
  expect(recoveries).toBe(1);
  originalPresent = true;
  await expect(coordinator().run(input, signal)).resolves.toMatchObject({ kind: "settled" });
  const settled = (await store.load(input.id))!;
  expect(settled.nodes.find(node => node.id === "E1")).toEqual({
   ...failed, checkpoint_recovery: claim, reason: "later recovery failed",
  });
  await expect(coordinator().run(input, signal)).resolves.toEqual({ kind: "settled", journal: settled });
  expect(decisions).toBe(1);
  expect(recoveries).toBe(2);
 } finally {
  await rm(root, { recursive: true, force: true });
 }
});

it("keeps checkpoint claims immutable and reserves the idle media slot only once", async () => {
 const root = await mkdtemp(join(tmpdir(), "onepix-series-run-"));
 try {
  const fixture = await seriesCoordinatorFixture(), signal = new AbortController().signal;
  const input = { id: "run_A", plan: fixture.reference };
  fixture.fail("E1");
  await fixture.create().run(input, signal);
  const original = { ...fixture.read(), revision: 0 };
  const store = new FileSeriesRunStore(root);
  const claim = { checkpoint_digest: "a".repeat(64), failure_digest: "b".repeat(64) };
  const other = { ...claim, failure_digest: "c".repeat(64) };
  expect(await store.compareAndSwap(null, original)).toBe(true);
  const ordinaryReopen = {
   ...original, revision: 1, active_media_node: "E1",
   nodes: original.nodes.map(node => node.id === "E1" ? { ...node, status: "unknown" as const } : node),
  };
  await expect(store.compareAndSwap(0, ordinaryReopen)).rejects.toThrow("series_run_terminal_changed");
  await expect(store.compareAndSwap(0, {
   ...ordinaryReopen,
   nodes: ordinaryReopen.nodes.map(node => node.id === "E1" ? { ...node, checkpoint_recovery: claim } : node),
  })).rejects.toThrow("series_run_checkpoint_recovery_changed");
  expect(await store.claimCheckpointRecovery(1, input.id, "E1", claim)).toBe(false);
  expect(await store.claimCheckpointRecovery(0, input.id, "E2", claim)).toBe(false);

  const busy = {
   ...original, id: "busy", active_media_node: "E2",
   nodes: original.nodes.map(node => {
    if (node.id !== "E2") return node;
    const { result: _result, ...pending } = node;
    return { ...pending, status: "running" as const };
   }),
  };
  expect(await store.compareAndSwap(null, busy)).toBe(true);
  expect(await store.claimCheckpointRecovery(0, busy.id, "E1", claim)).toBe(false);
  const cancelled = { ...original, id: "cancelled", cancelled_episode_ids: ["E1"] };
  expect(await store.compareAndSwap(null, cancelled)).toBe(true);
  expect(await store.claimCheckpointRecovery(0, cancelled.id, "E1", claim)).toBe(false);

  const claims = await Promise.all([claim, other].map(candidate =>
   new FileSeriesRunStore(root).claimCheckpointRecovery(0, input.id, "E1", candidate)));
  expect(claims.filter(Boolean)).toHaveLength(1);
  const reserved = (await store.load(input.id))!;
  expect(reserved.revision).toBe(1);
  expect(reserved.active_media_node).toBe("E1");
  const winner = claims[0] ? claim : other;
  expect(reserved.nodes.find(node => node.id === "E1")?.checkpoint_recovery).toEqual(winner);
  await expect(store.compareAndSwap(1, {
   ...reserved, revision: 2,
   nodes: reserved.nodes.map(node => node.id === "E1" ? { ...node, checkpoint_recovery: claims[0] ? other : claim } : node),
  })).rejects.toThrow("series_run_checkpoint_recovery_changed");
 } finally {
  await rm(root, { recursive: true, force: true });
 }
});
