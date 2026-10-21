import {mkdtemp,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {expect,it} from "vitest";
import {FileCreationJournalStore} from "@onepix/persistence";
import {seriesAssessmentSchema} from "@onepix/application";
import {productionDigest} from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
it("records genuine group verdicts on exact selected episodes and stales only changed selections",async()=>{
 const {NativeSeriesAssessments}=await import("../../../../packages/node-engine/src/internal/utility/series/assessments.js"),root=await mkdtemp(join(tmpdir(),"onepix-series-human-")),id=`task_session_${"a".repeat(26)}`,journal=new FileCreationJournalStore(root);
 let target="a".repeat(64),revision=1,reads=0,current=true;
 const report=()=>{const body={schema_version:1,series_id:"series_pilot",target_digest:target,media:"complete",story:"intent-only",deterministic:"pass",perceptual:"not-assessed",human:{status:"not-assessed"},episodes:[{episode_id:"E1",selection_digest:target,current:true,deterministic:"pass",perceptual:"not-assessed"}]};return seriesAssessmentSchema.parse({...body,digest:productionDigest(body)});};
 const entry={journal,sessions:{get:async()=>({revision,document:{revision:1,work_kind:"series"},session:{phase:"completed",current_stage:"final"}})},dependencies:{clock:{now:()=>new Date("2026-10-21T00:00:00Z")}}};
 try{const owner=new NativeSeriesAssessments({entry:()=>entry as never,current:async()=>{reads++;return{current,assessment:report()};}}),signal=new AbortController().signal;expect((await owner.current(id,signal))?.assessment.human.status).toBe("not-assessed");expect(await journal.readHead(id)).toBeUndefined();const request={task_session_id:id,operation_id:"group_click",expected_revision:1,document_revision:1,report_id:report().digest,subject_digest:target,verdict:"pass" as const};await owner.record(request,signal);expect((await owner.current(id,signal))?.assessment.human.status).toBe("pass");await owner.record(request,signal);expect((await journal.readHead(id))?.event_count).toBe(1);current=false;expect((await owner.current(id,signal))?.assessment.human.status).toBe("stale");current=true;target="b".repeat(64);expect((await owner.current(id,signal))?.assessment.human.status).toBe("stale");revision=2;await expect(owner.record({...request,operation_id:"stale"},signal)).rejects.toThrow("series_human_current_output_required");expect((await journal.readHead(id))?.event_count).toBe(1);expect(reads).toBeGreaterThan(1);}finally{await rm(root,{recursive:true,force:true});}
});
