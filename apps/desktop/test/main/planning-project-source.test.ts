import { productEntryNativeFixture } from "../../../../tests/support/product-entry-native-fixture.js";
import {expect,test} from "vitest";
import {join} from "node:path";
import {mkdir,readFile,writeFile,rename} from "node:fs/promises";
import {FileDocumentStore,FilePlanningAttachmentStore,type ProjectRepository} from "@onepix/persistence";
import {AgentDocumentGrantReader,AgentDocumentImportService} from "../../src/main/agent-document-import-service.js";
import {ProjectFileService} from "../../src/main/project-file-service.js";
import {ProjectPreviewProtocol} from "../../src/main/project-preview-protocol.js";
import {installCleanupNativeEvidence} from "../../../../tests/support/configuration-cleanup-native-evidence.js";

test("existing selected project node produces one durable exact receipt without a picker and cannot rebind its original operation",async()=>{
 const h=await installCleanupNativeEvidence("planning-project-source");
 try{
  const projectId=`project_${"a".repeat(26)}`,projectRoot=join(h.path,"project"),globalRoot=join(h.path,"global"),root=join(h.path,"store");
  await mkdir(projectRoot);await mkdir(globalRoot);
  const source=join(projectRoot,"original.md"),bytes=Buffer.from("Original project fact.\n\nSecond project fact.");await writeFile(source,bytes);await writeFile(join(projectRoot,"other.md"),"Foreign request target.");
  const project={schema_version:1 as const,project_id:projectId,root_path:projectRoot,root_identity:await (await productEntryNativeFixture(globalRoot)).nativeSource.root(projectRoot),revision:0,display_name:"Project",created_at:"2026-09-30T00:00:00Z",updated_at:"2026-09-30T00:00:00Z"};
  const unavailable=async()=>{throw Error("Unexpected project mutation");};
  const projects:ProjectRepository={get:async id=>id===projectId?project:undefined,list:async()=>[project],create:unavailable,relocate:unavailable,remove:unavailable,rename:unavailable};
  const files=new ProjectFileService({ ...await productEntryNativeFixture(globalRoot),projects,globalWorkspaceRoot:globalRoot,agentDocuments:{ingest:async()=>{throw Error("Unbound writer forbidden");},deleteIfOwned:async()=>{throw Error("Deleting source chunks forbidden");}},resources:{import:async()=>{throw Error("Unexpected resource import");}},shell:{openPath:async()=>{throw Error("Unexpected shell effect");}},previewProtocol:new ProjectPreviewProtocol({ ...await productEntryNativeFixture(globalRoot),projects,globalWorkspaceRoot:globalRoot,clock:{now:()=>new Date()},nextPreviewId:()=>`project_preview_${"a".repeat(26)}`})});
  const scope={kind:"project" as const,project_id:projectId},page=await files.list({scope,cursor:null,parent_node_id:null});
  const node=page.items.find(node=>node.label==="original.md")!,other=page.items.find(node=>node.label==="other.md")!;
  const attachments=new FilePlanningAttachmentStore(root),documents=new FileDocumentStore(root);
  const dependencies={attachments,documents,nextOwner:()=>({owner_id:"original_host_generated",owner_token:"a".repeat(64)}),nextDocumentId:()=>"project-original",now:()=>"2026-09-30T00:00:00Z",resolveWorkspace:async()=>({scope,workspace_digest:"b".repeat(64)}),reader:new AgentDocumentGrantReader({nextGrantId:()=>`agent_grant_${"a".repeat(32)}`,now:()=>Date.now(),dialog:{showOpenDialog:async()=>{throw Error("Project reference must never open picker");}}})};
  const service=new AgentDocumentImportService(dependencies),owner=await service.beginDraft({workspace:{project_id:projectId,display_title:"Plan",output_policy:"project"}});
  const hostFiles=files as typeof files & {planningFileSource:(request:unknown)=>Promise<{proof:string;node_id:string;scope:{kind:"project";project_id:string};read:()=>Promise<{bytes:Uint8Array;display_name:string;scope:string}>}>};
  const selected=await hostFiles.planningFileSource({scope,node_id:node.node_id});
  let reads=0;const original={...selected,read:async()=>{reads++;return selected.read();}};
  const importer=service as typeof service & {importProjectDocument:(request:unknown,source:typeof original)=>Promise<any>};
  const request={owner,operation_id:"project_original"},first=await importer.importProjectDocument(request,original);
  expect(first.chunks).toHaveLength(2);expect(first.receipt.import_input.kind).toBe("project_file");expect(reads).toBe(1);
  await rename(source,`${source}.retained`);await writeFile(source,"Changed project node bytes.");
  const restarted=new AgentDocumentImportService({...dependencies,attachments:new FilePlanningAttachmentStore(root)}) as typeof importer;
  expect(await restarted.importProjectDocument(request,original)).toEqual(first);expect(reads).toBe(1);
  const changed=await hostFiles.planningFileSource({scope,node_id:other.node_id});
  await expect(restarted.importProjectDocument(request,changed)).rejects.toThrow("planning_attachment_import_conflict");
  await expect(restarted.importSelectedDocument(request)).rejects.toThrow("planning_attachment_import_conflict");
  expect(await readFile(`${source}.retained`)).toEqual(bytes);
 }finally{await h.drain();}
});
