import {expect,it} from "vitest";
import {CreationSessionService,creationStateSchema,type CreationStateV2,type CreationSessionStore} from "@onepix/application";
import {seriesCreationDocumentSchema,resourceRefSchema,type CreationDocumentV2} from "@onepix/domain";
const task=`task_${"r".repeat(26)}`,session=`task_session_${"r".repeat(26)}`,ref=resourceRefSchema.parse({schema_version:1,task_id:task,id:`res_${"d".repeat(26)}`,digest:"d".repeat(64)});
async function fixture(){let state:CreationStateV2|undefined;const documents=new Map<number,CreationDocumentV2>(),clock={now:()=>new Date("2026-10-22T00:00:00Z")},store:CreationSessionStore={get:async()=>state&&structuredClone(state),getDocument:async(_id,revision)=>documents.get(revision),save:async(next,expected)=>{if((state?.revision??null)!==expected)return false;state=creationStateSchema.parse(next);documents.set(next.document.revision,next.document);return true;}},service=new CreationSessionService({store,clock}),document=seriesCreationDocumentSchema.parse({schema_version:2,work_kind:"series",id:"series_work",revision:0,brief:{title:"约定",objective:"三集",language:"zh"},resource_bindings:[],artifacts:[],series:{}});await service.create({task_session_id:session,scope:"project",project_id:`project_${"p".repeat(26)}`,document,resource_catalog_revision:0,execution_policy:{schema_version:1,mode:"direct",submitted_input_revision:0}});const current=(await store.get(session))!;current.operations.push({id:"series_original",capability:"series-production",provider_id:"desktop_pipeline",provider_receipt:task,status:"succeeded",outcome:{status:"succeeded",provider_receipt:task,artifacts:[],results:[ref]},stage:"brief",document_revision:0,input_revision:0,input_digest:"a".repeat(64),resource_versions:[],estimated_cost:{kind:"unknown"},authorization:{input_revision:0,approved_plan_revision:null,max_calls:40,max_cost_microunits:0},created_at:clock.now().toISOString(),updated_at:clock.now().toISOString(),dispatched_at:clock.now().toISOString()});current.revision++;await store.save(current,0);return{service,store,request:{task_session_id:session,expected_revision:1,operation_id:"adopt_series",pipeline_operation_id:"series_original",document:seriesCreationDocumentSchema.parse({...document,revision:1,series:{delivery:ref}})}};}
it("adopts the authenticated Root JSON delivery without inventing a Root video or mandatory review",async()=>{const f=await fixture();await f.service.adoptCompletedDocument(f.request);await f.service.adoptCompletedDocument(f.request);const state=(await f.service.get(session))!;expect(state.session).toMatchObject({phase:"completed",current_stage:"final",confirmations:[]});expect(state.document.artifacts).toEqual([]);expect(state.receipts).toHaveLength(1);const candidate=seriesCreationDocumentSchema.parse({...state.document,revision:2,series:{delivery:{...ref,id:`res_${"f".repeat(26)}`}}});await expect(f.service.reviseDocument({task_session_id:session,expected_revision:state.revision,operation_id:"fake_selection",document:candidate})).rejects.toThrow();});
it.each(["missing-result","foreign-result","other-pipeline"])("rejects %s Root delivery custody before changing selection",async fault=>{const f=await fixture(),state=(await f.store.get(session))!,operation=state.operations[0]!;if(operation.outcome?.status!=="succeeded")throw Error("fixture");if(fault==="missing-result")delete operation.outcome.results;if(fault==="foreign-result")operation.provider_receipt=`task_${"f".repeat(26)}`;if(fault==="other-pipeline")operation.capability="standard";state.revision++;await f.store.save(state,1);await expect(f.service.adoptCompletedDocument({...f.request,expected_revision:2})).rejects.toThrow();expect((await f.service.get(session))!.document.revision).toBe(0);});

it("selects a newer authenticated terminal delivery and retains the previous work and receipt",async()=>{
 const f=await fixture();
 const previousReceipt=await f.service.adoptCompletedDocument(f.request);
 const previous=(await f.store.get(session))!;
 const latestTask=`task_${"n".repeat(26)}`;
 const latestRef=resourceRefSchema.parse({schema_version:1,task_id:latestTask,id:`res_${"n".repeat(26)}`,digest:"b".repeat(64)});
 const latestOperation={...previous.operations[0]!,id:"series_latest",document_revision:1,input_revision:1,provider_receipt:latestTask,
  outcome:{status:"succeeded" as const,provider_receipt:latestTask,artifacts:[],results:[latestRef]}};
 const current={...previous,revision:previous.revision+1,operations:[...previous.operations,latestOperation]};
 expect(await f.store.save(current,previous.revision)).toBe(true);
 const document=seriesCreationDocumentSchema.parse({...previous.document,revision:2,series:{delivery:latestRef}});
 const command={task_session_id:session,expected_revision:current.revision,operation_id:"adopt_latest",document};
 await expect(f.service.reviseDocument({...command,operation_id:"ordinary_edit"})).rejects.toMatchObject({code:"INVALID_STATE"});
 const foreign=seriesCreationDocumentSchema.parse({...document,series:{delivery:{...latestRef,digest:"c".repeat(64)}}});
 await expect(f.service.adoptCompletedDocument({...command,document:foreign,pipeline_operation_id:latestOperation.id})).rejects.toMatchObject({code:"INVALID_STATE"});
 expect(await f.store.get(session)).toEqual(current);

 await f.service.adoptCompletedDocument({...command,pipeline_operation_id:latestOperation.id});
 expect((await f.store.get(session))?.document).toEqual(document);
 expect(await f.store.getDocument(session,1)).toEqual(previous.document);
 expect((await f.store.get(session))?.receipts[0]).toEqual(previousReceipt);
});
