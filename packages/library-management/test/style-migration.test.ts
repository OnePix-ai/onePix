import {createHash} from "node:crypto";
import {readFile,mkdtemp,rm} from "node:fs/promises";
import {join,resolve} from "node:path";
import {tmpdir} from "node:os";
import {expect,it,vi} from "vitest";
import {styleSourceBodySchema,type StyleSourceBody} from "@onepix/domain";
import {unwrapResource,canonicalCreationValue} from "@onepix/application";
import {FileResourceOwnerRepository,FileResourceIntentAdmissionStore,FileResourceAttachmentStore} from "@onepix/persistence";
import {StyleFontLoader,StyleSourceValidator} from "@onepix/resources/node";
import {StyleResourceOwner} from "../src/style-owner.js";
import {upgradeStyleSource} from "../src/style-profile-migration.js";
import {source} from "../../resources/test/style-profile-fixture.js";
const digest=async(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
async function fixture(){
 const root=await mkdtemp(join(tmpdir(),"onepix-style-upgrade-")),context={actor:"user" as const,task_scope:{kind:"global" as const},allow_global:true,operation_id:"resource_operation_upgrade_original",timestamp:"2026-10-16T00:00:00Z"};
 const repository=new FileResourceOwnerRepository({root,kind:"style",body:styleSourceBodySchema,isSystemId:()=>false}),files=new FileResourceAttachmentStore({root,isSystemId:()=>false});
 const dependencies={repository,admissions:new FileResourceIntentAdmissionStore({root,kind:"style",body:styleSourceBodySchema,isSystemId:()=>false}),files,isSystemId:()=>false,digests:{digest},bytesDigest:{digest:async(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex")},validation:new StyleSourceValidator({files,fonts:new StyleFontLoader({packagedRoot:resolve("resources"),files}),styles:repository})};
 const owner=new StyleResourceOwner(dependencies),identity={kind:"style" as const,id:"custom.old",scope:context.task_scope};
 const font=unwrapResource(await files.put(context,identity,{media_type:"font/woff2",bytes:new Uint8Array(await readFile(resolve("resources/fonts/noto-sans-variable.woff2")))}));
 const body=structuredClone(source().body);body.locked_rules.push("typography");body.rules.fonts=[{kind:"attachment",family:"Owned Family",file:font},body.rules.fonts[0]!];body.rules.caption.text_color="#AB1212";
 const saved=unwrapResource(await owner.mutate({...context,operation_id:"resource_operation_upgrade_seed"},{schema_version:1,action:"create",identity,fields:{name:"Original",summary:"Keep source and files",applicability:{stages:[],tags:[],languages:[],condition:""}},body,reason:"Save original"}));
 const ref=saved.receipt.resource_ref!;
 return {root,context,owner,identity,ref,body,font,upgrade:()=>upgradeStyleSource({owner,context,ref,digests:{digest},isSystemId:()=>false,check:async()=>{}})};
}
it("upgrades a preserved custom source to exact components while retaining font bytes, literal colors and historical revisions",async()=>{
 const f=await fixture();try{
  const first=await f.upgrade(),current=unwrapResource(await f.owner.get(f.context,f.identity))!;
  expect(current.content.body).toMatchObject({schema_version:2,style_type:"preset",spec:{art:null,camera:null}});
  if(current.content.body.schema_version!==2||current.content.body.style_type!=="preset")throw Error("preset");
  const brand=unwrapResource(await f.owner.readRevision(f.context,current.content.body.spec.brand!))!;
  const layout=unwrapResource(await f.owner.readRevision(f.context,current.content.body.spec.layout))!;expect(layout.body).toMatchObject({style_type:"layout",spec:{locked:["typography"]}});
  expect(brand.body).toMatchObject({style_type:"brand",spec:{palette:expect.arrayContaining(["#AB1212"]),fonts:[{kind:"attachment",file:{digest:f.font.digest,owner:{id:brand.metadata.ref.id}}},{kind:"packaged"}]}});
  expect(unwrapResource(await f.owner.readRevision(f.context,f.ref))?.body).toEqual(f.body);
  expect(await f.upgrade()).toEqual(first);expect(unwrapResource(await f.owner.get(f.context,f.identity))?.content.metadata.ref.revision).toBe(1);
 }finally{await rm(f.root,{recursive:true,force:true});}
});
it("keeps the original head after a partial upgrade and replays exact child receipts rather than newer component heads",async()=>{
 const f=await fixture();try{
  const mutate=f.owner.mutate.bind(f.owner);let interrupted=false;
  const spy=vi.spyOn(f.owner,"mutate").mockImplementation(async(context,raw)=>{const action=raw as {action:string;identity?:{id:string}};if(!interrupted&&action.action==="update"&&action.identity?.id===f.identity.id){interrupted=true;throw Error("migration_root_commit_interrupted");}return mutate(context,raw);});
  await expect(f.upgrade()).rejects.toThrow("migration_root_commit_interrupted");
  expect(unwrapResource(await f.owner.get(f.context,f.identity))?.content.metadata.ref).toEqual(f.ref);
  const childAction=spy.mock.calls.map(call=>call[1] as {action:string;identity?:{id:string;kind:"style";scope:typeof f.context.task_scope}}).find(action=>action.action==="clone")!;
  spy.mockRestore();const child=unwrapResource(await f.owner.get(f.context,childAction.identity!))!;
  await mutate({...f.context,operation_id:"resource_operation_later_brand_edit"},{schema_version:1,action:"update",identity:childAction.identity!,expected_revision:child.content.metadata.ref.revision,fields:{name:child.content.metadata.name,summary:child.content.metadata.summary,applicability:child.content.metadata.applicability},body:{...child.content.body,description:"Newer candidate"} as StyleSourceBody,reason:"Separate edit after interruption"});
  await f.upgrade();const current=unwrapResource(await f.owner.get(f.context,f.identity))!;
  expect(current.content.body).toMatchObject({style_type:"preset",spec:{brand:{revision:1}}});
  expect(unwrapResource(await f.owner.readRevision(f.context,f.ref))?.body).toEqual(f.body);
 }finally{await rm(f.root,{recursive:true,force:true});}
});
