import { requireVideoCreationDocument } from "@onepix/domain";
import {expect,it} from "vitest";
import {mkdtemp} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash} from "node:crypto";
import * as persistence from "../src/index.js";
import * as app from "@onepix/application";
import {creationQualityReportSchema,type CreationQualityReportV2} from "@onepix/domain";
import {creationFixture} from "../../application/test/creation-fixture.js";

const id=`task_session_${"a".repeat(26)}`;
const hash=(value:unknown)=>createHash("sha256").update(app.canonicalCreationValue(value)).digest("hex");
function report(){const doc=creationFixture();return creationQualityReportSchema.parse({subject:"video",schema_version:2,id:"quality_exact",task_session_id:id,work:{id:doc.id,revision:0,digest:hash(doc),render_input_digest:hash(app.qualityRenderInputs(doc))},stage:"final",policy_version:"quality-v2",created_at:"2026-10-01T00:00:00.000Z",origin:{operation_id:"original",admission_digest:"a".repeat(64),receipt:{schema_version:1,task_id:"task_quality",id:`res_${"b".repeat(26)}`,digest:"b".repeat(64)}},artifacts:[{schema_version:1,task_id:"task_quality",id:`art_${"c".repeat(26)}`,kind:"video",digest:"c".repeat(64)}],findings:[{id:"vision",category:"visual-content",source:"model-judgment",status:"unavailable",targets:[{kind:"work",id:doc.id}],evidence:[],coverage:{kind:"unavailable",reason:"Vision not admitted"},uncertainty:"unknown",explanation:"Manual review available",remedies:[]}]});}
async function setup(){
 const root=await mkdtemp(join(tmpdir(),"onepix-quality-unit-")),sessions=new persistence.FileCreationSessionStore(root);
 await new app.CreationSessionService({store:sessions,clock:{now:()=>new Date("2026-10-01T00:00:00.000Z")}}).create({task_session_id:id,scope:"global",document:creationFixture(),execution_policy:{schema_version:1,mode:"direct",submitted_input_revision:0},resource_catalog_revision:0});
 const Store=(persistence as unknown as {FileCreationQualityStore:new(root:string)=>{get(id:string):Promise<CreationQualityReportV2|undefined>;save(report:CreationQualityReportV2):Promise<CreationQualityReportV2>}}).FileCreationQualityStore;
 expect(Store,"reports require immutable JSON ownership").toBeTypeOf("function");
 return {root,sessions,reports:new Store(root)};
}
it("preserves immutable report bytes across reload and denies changed content under same report ID",async()=>{
 const {reports,root}=await setup(),original=report();await reports.save(original);await reports.save(original);
 const Store=(persistence as any).FileCreationQualityStore;expect(await new Store(root).get(original.id)).toEqual(original);
 const changed=structuredClone(original);changed.findings[0]!.explanation="Forged pass";
 await expect(reports.save(changed)).rejects.toThrow("quality_report_identity_conflict");
 expect(await reports.get(original.id)).toEqual(original);
});
it("publishes report through exact state CAS and marks material work edits stale",async()=>{
 const {sessions,reports}=await setup(),Service=(app as any).CreationQualityService;
 expect(Service,"report selector publication must use state CAS").toBeTypeOf("function");
 const original=report(),service=new Service({sessions,reports,digest:hash,authority:{verify:async()=>({derived_outputs:[],selected_output:original.artifacts[0]})}});
 const request={task_session_id:id,expected_revision:0,report:original};
 const results=await Promise.allSettled([service.publish(request),service.publish({...request,report:{...original,id:"quality_race"}})]);
 expect(results.filter(value=>value.status==="fulfilled")).toHaveLength(1);
 const state=(await sessions.get(id))!;expect(state.revision).toBe(1);
 expect(await service.current(id)).toMatchObject({status:"current"});
 const next=structuredClone(state);next.revision++;next.document.revision++;requireVideoCreationDocument(next.document).shots[0]!.caption="Changed after render";await sessions.save(next,state.revision);
 expect(await service.current(id)).toMatchObject({status:"stale"});
 expect(await reports.get(original.id)).toEqual(original);
 await expect(service.publish({task_session_id:id,expected_revision:2,report:original})).rejects.toThrow("quality_report_stale");
});
it("denies report publication with a forged rendered-work digest or different selected output",async()=>{
 const {sessions,reports}=await setup(),Service=(app as any).CreationQualityService,original=report();
 expect(Service).toBeTypeOf("function");
 const authority={verify:async()=>({derived_outputs:[],selected_output:original.artifacts[0]})};
 const service=new Service({sessions,reports,digest:hash,authority});
 await expect(service.publish({task_session_id:id,expected_revision:0,report:{...original,work:{...original.work,digest:"f".repeat(64)}}})).rejects.toThrow("quality_work_identity_mismatch");
 authority.verify=async()=>({derived_outputs:[],selected_output:{...original.artifacts[0]!,digest:"e".repeat(64)}});
 await expect(service.publish({task_session_id:id,expected_revision:0,report:original})).rejects.toThrow("quality_output_selector_mismatch");
 expect((await sessions.get(id))!.revision).toBe(0);
});
