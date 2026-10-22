import {createHash} from "node:crypto";
import {mkdtemp,realpath,readdir} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {expect,it} from "vitest";
import {assetWorkspaceCommandSchema,creationJournalEventSchema,type AssetWorkspaceCommandV1} from "@onepix/agent-contracts";
import {FileAssetPublicationStore,FileAssetReferenceStore} from "@onepix/persistence";
import {AssetManagementAdmissions,assetManagementReceipt,assetManagementSourceTarget} from "../../../../packages/node-engine/src/internal/utility/assets/management-admission.js";
const scope={kind:"global" as const},session="task_session_"+"a".repeat(26),version={scope,asset_id:"cup",revision:1,digest:"a".repeat(64)},message="Copy, archive and restore Cup asset in library";
const evidence={task_session_id:session,event_id:"original_user",sequence:0,message,digest:createHash("sha256").update(message).digest("hex"),scope};
const execution=(id:string)=>({task_session_id:session,action:creationJournalEventSchema.parse({schema_version:2,task_session_id:session,event_id:id,sequence:1,timestamp:"2026-10-23T00:00:00Z",document_revision:0,stage:"brief",payload:{type:"action.intent",continuation_id:"run",decision_event_id:"decision",operation_id:`operation_${id}`}})});
const copy=assetWorkspaceCommandSchema.parse({schema_version:1,operation:"copy",version,asset_id:"copy_one"}) as Extract<AssetWorkspaceCommandV1,{operation:"copy"}>;
async function fixture(){const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-human-assets-"))),store=new FileAssetPublicationStore(root);return{root,store,admissions:new AssetManagementAdmissions(store)};}
it("pins exact input and original native action across fresh model actions for one authentic human request",async()=>{
 const t=await fixture(),request={execution:execution("first"),evidence,command:copy,target_scope:scope},first=await t.admissions.admit(request,async()=>undefined),output={schema_version:1,status:"published",exact:"first_result"};
 await t.admissions.complete(first,output,async()=>undefined);
 const replay=await t.admissions.admit({...request,execution:execution("second")},async()=>undefined);
 expect(replay.action.event_id).toBe("first");expect(await t.admissions.result(replay)).toEqual(output);
 await expect(t.admissions.admit({...request,execution:execution("third"),command:{...copy,asset_id:"copy_two"}},async()=>undefined)).rejects.toThrow("asset_management_original_request_conflict");
 await expect(t.admissions.admit({...request,execution:execution("fourth"),command:{...copy,version:{...version,revision:2,digest:"b".repeat(64)}}},async()=>undefined)).rejects.toThrow("asset_management_original_request_conflict");
 expect((await t.admissions.admit({...request,evidence:{...evidence,event_id:"new_human_request"},execution:execution("fifth"),command:{...copy,asset_id:"copy_two"}},async()=>undefined)).action.event_id).toBe("fifth");
});
it("returns the original archive receipt after restore and conflicts on a fresh model-selected lifecycle state",async()=>{
 const t=await fixture(),references=new FileAssetReferenceStore(t.root),archive=assetWorkspaceCommandSchema.parse({schema_version:1,operation:"archive",version,expected_lifecycle_revision:0}) as Extract<AssetWorkspaceCommandV1,{operation:"archive"}>,restore=assetWorkspaceCommandSchema.parse({schema_version:1,operation:"restore",version,expected_lifecycle_revision:1}) as Extract<AssetWorkspaceCommandV1,{operation:"restore"}>;
 const first=await t.admissions.admit({execution:execution("archive"),evidence,command:archive,target_scope:scope},async()=>undefined),archived=await references.transitionLifecycle(version,{operation_id:"first_archive",request_digest:"c".repeat(64),expected_revision:0,archived:true},async()=>undefined);
 await t.admissions.complete(first,{status:"archived",...archived},async()=>undefined);
 const second=await t.admissions.admit({execution:execution("restore"),evidence,command:restore,target_scope:scope},async()=>undefined),restored=await references.transitionLifecycle(version,{operation_id:"first_restore",request_digest:"d".repeat(64),expected_revision:1,archived:false},async()=>undefined);await t.admissions.complete(second,{status:"restored",...restored},async()=>undefined);
 const replay=await t.admissions.read({execution:execution("fresh_archive"),evidence,command:archive,target_scope:scope});expect(await t.admissions.result(replay!)).toEqual({status:"archived",...archived});expect(await references.lifecycle(version)).toMatchObject({revision:2,archived:false});
 await expect(t.admissions.admit({execution:execution("fresh_archive"),evidence,command:{...archive,expected_lifecycle_revision:2},target_scope:scope},async()=>undefined)).rejects.toThrow("asset_management_original_request_conflict");
});
it("lookup never creates admission or repairs a pending different original action",async()=>{
 const t=await fixture(),request={execution:execution("first"),evidence,command:copy,target_scope:scope},before=await readdir(t.root);
 expect(await t.admissions.read(request)).toBeUndefined();expect(await readdir(t.root)).toEqual(before);
 const pinned=await t.admissions.admit(request,async()=>undefined);expect(await t.admissions.result(pinned)).toBeUndefined();
 expect(()=>t.admissions.assertOriginalAction(pinned,execution("fresh"))).toThrow("asset_management_original_operation_pending");
 expect(()=>t.admissions.assertOriginalAction(pinned,execution("first"))).not.toThrow();
});

it("binds byte-identical historical receipts to the first authentic user event and native action",async()=>{
 const t=await fixture(),request={execution:execution("first"),evidence,command:copy,target_scope:scope},admission=await t.admissions.admit(request,async()=>undefined);
 const output=assetManagementReceipt(admission,{schema_version:1,status:"published"});
 expect(output).toEqual({schema_version:1,status:"published",management_receipt:{schema_version:1,original_user_event_id:"original_user",original_action_id:"first",request_digest:admission.request_digest}});
 await t.admissions.complete(admission,output,async()=>undefined);
 expect(await t.admissions.result((await t.admissions.read({...request,execution:execution("fresh")}))!)).toEqual(output);
});

it("admits a name only when it identifies one current unarchived asset across authorized scopes",async()=>{
 const row={version,name:"Cup",selected:true},other={...row,version:{...version,asset_id:"another_cup"}},historical={...row,version:{...version,revision:0},selected:false};
 const query=async(rows:typeof row[],archived=false)=>assetManagementSourceTarget(copy,[scope],undefined,{list:async()=>({entries:rows}),archived:async()=>archived});
 expect(await query([row,historical])).toEqual({name:"Cup"});
 expect(await query([row,other])).toEqual({name:"Cup",name_ambiguous:true});
 expect(await query([row],true)).toEqual({name:"Cup",name_ambiguous:true});
 expect(await query([historical])).toBeUndefined();
});
it("uses immutable original source identity before inspecting names changed by the admitted copy",async()=>{
 const t=await fixture(),request={execution:execution("first"),evidence,command:copy,target_scope:scope,source_target:{name:"Cup"}},first=await t.admissions.admit(request,async()=>undefined);
 const prior=await t.admissions.read({...request,execution:execution("replay")});
 expect(await assetManagementSourceTarget(copy,[scope],prior,{list:async()=>{throw Error("must not consult mutable catalog");},archived:async()=>{throw Error("must not consult mutable lifecycle");}})).toEqual({name:"Cup"});
 expect(first.source_target).toEqual({name:"Cup"});
});

it("restores a unique archived selected name and refuses to guess between live and archived names",async()=>{
 const command=assetWorkspaceCommandSchema.parse({schema_version:1,operation:"restore",version,expected_lifecycle_revision:1}),row={version,name:"Cup",selected:true},live={...row,version:{...version,asset_id:"live_cup"}};
 expect(await assetManagementSourceTarget(command,[scope],undefined,{list:async()=>({entries:[row]}),archived:async()=>true})).toEqual({name:"Cup"});
 expect(await assetManagementSourceTarget(command,[scope],undefined,{list:async()=>({entries:[row,live]}),archived:async value=>value.asset_id!=="live_cup"})).toEqual({name:"Cup",name_ambiguous:true});
});
