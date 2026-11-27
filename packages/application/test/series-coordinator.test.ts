import {expect,it} from "vitest";
import {sealSeriesExecutionPlan} from "../src/series/child-admission.js";
import {validateSeriesGraph} from "../src/series/execution-graph.js";
import {seriesCoordinatorFixture} from "./series-coordinator-fixture.js";
const signal=new AbortController().signal;
it("persists_identity_before_dispatch_and_never_resubmits_unknown",async()=>{
 const f=await seriesCoordinatorFixture();f.crash();const first=await f.create().run({id:"run_A",plan:f.reference},signal);expect(first.kind).toBe("pending");expect(f.submissions).toEqual(["shared_assets"]);f.setUnknown(true);await f.create().run({id:"run_A",plan:f.reference},signal);expect(f.submissions).toEqual(["shared_assets"]);f.setUnknown(false);const final=await f.create().run({id:"run_A",plan:f.reference},signal);expect(final.kind).toBe("settled");expect(f.maximum()).toBe(1);expect(f.submissions.filter(id=>id==="shared_assets")).toHaveLength(1);expect(f.read().nodes.every((node:any)=>node.status==="succeeded")).toBe(true);
});
it.each(["succeeded","failed"] as const)("settles a recovered episode as %s with its current disposition",async(status)=>{
 const f=await seriesCoordinatorFixture(),lookup=f.options.execution.lookup;
 let uncertain=true;
 f.options.execution.lookup=async(node,active)=>node.id==="E1"&&uncertain?{status:"unknown",reason:"Original native dispatch outcome is unknown"}:
  node.id==="E1"&&status==="failed"?{status:"failed"}:lookup(node,active);
 const pending=await f.create().run({id:"run_A",plan:f.reference},signal);
 const before=pending.journal.nodes.find(row=>row.id==="E1")!;
 expect(before).toMatchObject({status:"unknown",reason:"Original native dispatch outcome is unknown"});
 uncertain=false;
 const completed=await f.create().run({id:"run_A",plan:f.reference},signal),after=completed.journal.nodes.find(row=>row.id==="E1")!;
 expect(after).toMatchObject({task_id:before.task_id,status});
 expect(after.reason).toBeUndefined();
 expect(f.submissions.filter(id=>id==="E1")).toHaveLength(1);
});
it("blocks only real media dependencies while sealed story-state successors can continue",async()=>{
 const f=await seriesCoordinatorFixture(),{digest:_digest,...base}=f.plan,plan=await sealSeriesExecutionPlan({...base,edges:[{from:"shared_assets",to:"E1",kind:"asset"},{from:"E1",to:"E2",kind:"story"},{from:"E1",to:"E3",kind:"media"}]}),reference=await f.putPlan(plan);f.fail("E1");const outcome=await f.create().run({id:"run_A",plan:reference},signal);expect(outcome.kind).toBe("settled");expect(f.submissions).toContain("E2");expect(f.submissions).not.toContain("E3");expect(f.read().nodes.find((row:any)=>row.id==="E3")!.status).toBe("blocked");
});
it("attaches actual production inputs without redispatching the completed shared preparation",async()=>{
 const f=await seriesCoordinatorFixture(),prep=await f.putPlan(f.f.execution);await f.create().run({id:"run_A",plan:prep},signal);const original=f.read().nodes[0]!.plan;await f.create().run({id:"run_A",plan:f.reference},signal);expect(f.submissions.filter(id=>id==="shared_assets")).toHaveLength(1);expect(f.read().nodes.find((row:any)=>row.id==="shared_assets")!.plan).toEqual(original);expect(f.read().plans).toHaveLength(2);
});
it("persists group cancellation before native effects and never starts another episode",async()=>{
 const f=await seriesCoordinatorFixture();f.setUnknown(true);await f.create().run({id:"run_A",plan:f.reference},signal);await f.create().cancel({id:"run_A"},signal);expect(f.read().cancelled).toBe(true);expect(f.cancelled).toEqual(["shared_assets"]);await f.create().run({id:"run_A",plan:f.reference},signal);expect(f.submissions).toEqual(["shared_assets"]);
});
it("rejects graph cycles before any dispatch",async()=>{
 const f=await seriesCoordinatorFixture(),{digest:_digest,...base}=f.plan,cycle=await sealSeriesExecutionPlan({...base,edges:[{from:"E1",to:"E2",kind:"media"},{from:"E2",to:"E1",kind:"story"}]});expect(()=>validateSeriesGraph(cycle)).toThrow("series_graph_cycle");const reference=await f.putPlan(cycle);await expect(f.create().run({id:"run_A",plan:reference},signal)).rejects.toThrow("series_graph_cycle");expect(f.submissions).toHaveLength(0);
});
it("dispatches only the explicitly selected E2 scope",async()=>{
 const f=await seriesCoordinatorFixture(),{digest:_digest,...base}=f.plan,plan=await sealSeriesExecutionPlan({...base,requested_episode_ids:["E2"],nodes:base.nodes.filter(row=>row.id==="shared_assets"||row.id==="E2"),edges:[{from:"shared_assets",to:"E2",kind:"asset"}]}),reference=await f.putPlan(plan);await f.create().run({id:"run_A",plan:reference},signal);expect(f.submissions).toEqual(["shared_assets","E2"]);
});
it("archives a late cancelled episode result and allows an independent sealed-state successor",async()=>{
 const f=await seriesCoordinatorFixture(),{digest:_digest,...base}=f.plan,plan=await sealSeriesExecutionPlan({...base,edges:[{from:"shared_assets",to:"E1",kind:"asset"},{from:"E1",to:"E2",kind:"story"},{from:"E1",to:"E3",kind:"media"}]}),reference=await f.putPlan(plan),lookup=f.options.execution.lookup;let waiting=true;f.options.execution.lookup=async(node,active)=>node.id==="E1"&&waiting?{status:"unknown"}:lookup(node,active);await f.create().run({id:"run_A",plan:reference},signal);await f.create().cancel({id:"run_A",episode_id:"E1"},signal);waiting=false;await f.create().run({id:"run_A",plan:reference},signal);const e1=f.read().nodes.find(row=>row.id==="E1")!;expect(e1.status).toBe("cancelled");expect(e1.late_result?.task_id).toBe(e1.task_id);expect(f.submissions.filter(id=>id==="E1")).toHaveLength(1);expect(f.submissions).toContain("E2");expect(f.submissions).not.toContain("E3");
});
it("archives a late cancelled result without releasing another episode's reservation",async()=>{
 const f=await seriesCoordinatorFixture(),input={id:"run_A",plan:f.reference},lookup=f.options.execution.lookup;
 let observed!:()=>void;
 const originalLookup=new Promise<void>(resolve=>{observed=resolve;});
 let release!:()=>void;
 const delayed=new Promise<void>(resolve=>{release=resolve;});
 let lookupCount=0;
 f.options.execution.lookup=async(node,active)=>{
  if(node.id==="E2")return{status:"unknown"};
  if(node.id!=="E1")return lookup(node,active);
  if(lookupCount++>0)return{status:"cancelled"};
  observed();await delayed;return lookup(node,active);
 };
 const running=f.create().run(input,signal);
 await originalLookup;
 try{
  await f.create().cancel({id:input.id,episode_id:"E1"},signal);
  await f.create().run(input,signal);
  expect(f.read().active_media_node).toBe("E2");
 }finally{release();}
 await expect(running).resolves.toMatchObject({kind:"pending",journal:{active_media_node:"E2"}});
 const after=f.read(),cancelled=after.nodes.find(row=>row.id==="E1")!;
 expect(cancelled).toMatchObject({status:"cancelled",late_result:{task_id:cancelled.task_id}});
 expect(f.submissions).toEqual(["shared_assets","E1","E2"]);
});
it("recovers the allocated original identity after a crash before native dispatch",async()=>{
 const f=await seriesCoordinatorFixture(),authorize=f.options.authorize;let failOnce=true;f.options.authorize=async(plan,active,purpose)=>{await authorize(plan,active,purpose);if(purpose==="dispatch"&&failOnce){failOnce=false;throw Error("crash before native dispatch");}};await expect(f.create().run({id:"run_A",plan:f.reference},signal)).rejects.toThrow("crash before native dispatch");const identity=f.read().nodes[0]!.task_id;expect(f.submissions).toHaveLength(0);const resumed=await f.create().run({id:"run_A",plan:f.reference},signal);expect(resumed.kind).toBe("settled");expect(f.read().nodes[0]!.task_id).toBe(identity);expect(f.submissions.filter(id=>id==="shared_assets")).toHaveLength(1);expect(f.maximum()).toBe(1);
});
it("queries the original result when a crash interrupts root result persistence",async()=>{
 const f=await seriesCoordinatorFixture(),save=f.store.compareAndSwap;let failOnce=true;f.store.compareAndSwap=async(expected,next)=>{if(failOnce&&next.nodes.some(row=>row.id==="shared_assets"&&row.status==="succeeded")){failOnce=false;throw Error("crash before root result commit");}return save(expected,next);};await expect(f.create().run({id:"run_A",plan:f.reference},signal)).rejects.toThrow("crash before root result commit");await f.create().run({id:"run_A",plan:f.reference},signal);expect(f.submissions.filter(id=>id==="shared_assets")).toHaveLength(1);expect(f.read().nodes.find(row=>row.id==="shared_assets")!.status).toBe("succeeded");
});
