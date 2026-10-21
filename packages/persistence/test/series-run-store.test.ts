import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {FileSeriesRunStore} from "../src/series-run-store.js";
import {seriesCoordinatorFixture} from "../../application/test/series-coordinator-fixture.js";
it("retains original node identities and admits one concurrent journal revision after restart",async()=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-series-run-"));try{const f=await seriesCoordinatorFixture();await f.create().run({id:"run_A",plan:f.reference},new AbortController().signal);const original={...f.read(),revision:0},store=()=>new FileSeriesRunStore(root);expect(await store().compareAndSwap(null,original)).toBe(true);expect(await store().load("run_A")).toEqual(original);const outcomes=await Promise.all([store().compareAndSwap(0,{...original,revision:1,cancelled:true}),store().compareAndSwap(0,{...original,revision:1,cancelled_episode_ids:["E2"]})]);expect(outcomes.filter(Boolean)).toHaveLength(1);const current=(await store().load("run_A"))!;expect(current.nodes.map(row=>row.task_id)).toEqual(original.nodes.map((row:any)=>row.task_id));await expect(store().compareAndSwap(1,{...current,revision:2,root:{...current.root,identity_digest:"f".repeat(64)}})).rejects.toThrow("series_run_original_identity");}finally{await rm(root,{recursive:true,force:true});}
});
