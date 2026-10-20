import {expect,it} from "vitest";
import {CreationSessionService,creationStateSchema,type CreationStateV2,type CreationSessionStore} from "@onepix/application";
import {assetPreparationDocumentSchema,assetPackageSchema,assetDefinitionSchema} from "@onepix/domain";
import {AssetPreparationService} from "../../../../packages/application/src/creation/asset-preparation.js";
import {AssetSelectionOwner} from "../../../../packages/node-engine/src/internal/utility/assets/preparation-owner.js";
import {assetFixture,preparationPorts} from "../../../../packages/application/test/asset-preparation-fixture.js";
const id=`task_session_${"a".repeat(26)}`,signal=new AbortController().signal;
async function fixture(scope:"global"|"project"="global"){
 const f=preparationPorts(),input=assetFixture(),candidate=await new AssetPreparationService(f.ports).prepare(input,signal),ref=await f.ports.putJson(candidate),states=new Map<number,CreationStateV2>();let state:CreationStateV2|undefined;
 const store:CreationSessionStore={get:async()=>state&&creationStateSchema.parse(state),getDocument:async(_id,revision)=>states.get(revision)?.document,save:async(value,expected)=>{if((state?.revision??null)!==expected)return false;state=creationStateSchema.parse(value);states.set(state.document.revision,structuredClone(state));return true;}};
 const sessions=new CreationSessionService({store,clock:{now:()=>new Date("2026-10-21T00:00:00Z")}});
 await sessions.create({task_session_id:id,scope,...(scope==="project"?{project_id:`project_${"a".repeat(26)}`}:{ }),document:assetPreparationDocumentSchema.parse({schema_version:2,work_kind:"asset_preparation",id:"asset_work",revision:0,brief:{title:"Cup",objective:"Prepare three views",language:"en"},artifacts:[],resource_bindings:[],preparation:{schema_version:1,id:"plan",revision:0,assets:[input.asset],publish:false},packages:[]}),execution_policy:{schema_version:1,mode:"direct",submitted_input_revision:0},resource_catalog_revision:0});
 let authorized=true,verified=0;const ports={sessions,authorize:async()=>{if(!authorized)throw Error("asset_selection_owner_denied");},readPackage:async(reference:typeof ref)=>assetPackageSchema.parse(f.json.get(reference.id)),readDefinition:async(reference:typeof ref)=>assetDefinitionSchema.parse(f.json.get(reference.id)),verifyPackage:async()=>{verified++;},putJson:f.ports.putJson};
 return {f,input,candidate,ref,sessions,ports,owner:new AssetSelectionOwner(ports),verified:()=>verified,deny(){authorized=false;},command:{schema_version:1,task_session_id:id,operation_id:"select_asset",expected_revision:0,document_revision:0,asset_id:"cup",expected_view_set_revision:null,package:ref}};
}
it("selects a complete real package through the existing creation CAS and keeps source media",async()=>{
 const f=await fixture(),viewSet=await f.owner.select(f.command,signal),state=(await f.sessions.get(id))!;expect(viewSet.views).toHaveLength(3);expect(state.document.work_kind).toBe("asset_preparation");expect(state.document.artifacts).toHaveLength(3);expect(state.document.revision).toBe(1);expect(f.verified()).toBe(1);
});
it("rejects old work, revoked owner and stale view-set revisions without replacing the current selection",async()=>{
 const f=await fixture();await f.owner.select(f.command,signal);const before=await f.sessions.get(id);await expect(f.owner.select({...f.command,operation_id:"late_select"},signal)).rejects.toThrow();expect(await f.sessions.get(id)).toEqual(before);
 f.deny();await expect(f.owner.select({...f.command,operation_id:"denied",expected_revision:1,document_revision:1,expected_view_set_revision:0},signal)).rejects.toThrow("asset_selection_owner_denied");expect(await f.sessions.get(id)).toEqual(before);
});
it("does not overwrite a user change arriving while candidate evidence is verified",async()=>{
 const f=await fixture();f.ports.verifyPackage=async()=>{const current=(await f.sessions.get(id))!;if(current.document.work_kind!=="asset_preparation")throw Error("fixture work");await f.sessions.reviseDocument({task_session_id:id,operation_id:"new_user_work",expected_revision:current.revision,document:{...current.document,revision:current.document.revision+1,brief:{...current.document.brief,title:"User changed goal"}}});};
 await expect(f.owner.select(f.command,signal)).rejects.toThrow();const current=(await f.sessions.get(id))!;expect(current.document.brief.title).toBe("User changed goal");expect(current.document.work_kind==="asset_preparation"&&current.document.packages).toEqual([]);expect(f.f.nodes.size).toBe(3);
});

it("reuses a global asset in a project task through distinct source and target authorization",async()=>{const f=await fixture("project");const selected=await f.owner.select(f.command,signal);expect(selected.definition.scope).toEqual({kind:"global"});expect((await f.sessions.get(id))?.session.scope).toBe("project");});
it("retains node receipts across actual artifact-store restart and rejects changed original bytes",async()=>{
 const {mkdtemp,realpath,writeFile,rm}=await import("node:fs/promises"),{tmpdir}=await import("node:os"),{join}=await import("node:path"),{FsArtifactStore}=await import("@onepix/persistence"),{NativeAssetViewNodeStore}=await import("../../../../packages/node-engine/src/internal/utility/assets/preparation-owner.js");
 const f=await fixture(),root=await realpath(await mkdtemp(join(tmpdir(),"onepix-asset-nodes-"))),view=[...f.f.nodes.values()][0]!;let admitted=0;const artifacts=new FsArtifactStore(root,{now:()=>new Date("2026-10-21T00:00:00Z")}),options={task_id:f.input.task_id,artifacts,admitRetention:async()=>{admitted++;}};
 try{await new NativeAssetViewNodeStore(options).retainNode(view.id,view);expect(admitted).toBeGreaterThan(0);expect(await new NativeAssetViewNodeStore(options).readNode(view.id,signal)).toEqual(view);await writeFile(join(root,f.input.task_id,"production/asset-views",`${view.id}.json`),"{}");await expect(new NativeAssetViewNodeStore(options).readNode(view.id,signal)).rejects.toThrow();}finally{await rm(root,{recursive:true,force:true});}
});
