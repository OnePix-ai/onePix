import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { taskSessionSchema, videoCreationDocumentSchema } from "@onepix/domain";
import { FileTaskSessionStore, FsArtifactStore, TaskResourceStore } from "@onepix/persistence";
import { ProjectFileService } from "../src/main/project-file-service.js";
import { ProjectPreviewProtocol } from "../src/main/project-preview-protocol.js";
import { WorkspaceAuthority } from "../src/main/workspace-authority.js";
import { DesktopCreationEntry } from "../src/utility/task-session/creation-entry.js";
import { NativeCreationFileReferences } from "../../../packages/node-engine/src/internal/main/creation-file-references.js";
import { productEntryNativeFixture } from "../../../tests/support/product-entry-native-fixture.js";
import { resolveCreationFileArtifact,resolveCreationPlanningFileContexts } from "../../../packages/node-engine/src/internal/utility/task-session/creation-file-references.js";
import {createCreationFileReadCommand} from "../../../packages/node-engine/src/internal/utility/task-session/creation-file-references.js";
import {createCreationArtifactVerifier} from "../../../packages/node-engine/src/internal/utility/task-session/creation-artifact-verifier.js";
import {DesktopCreationRunnerFactory} from "../../../packages/node-engine/src/internal/utility/task-session/creation-runner-factory.js";
import {DesktopCreationCompositionAuthority} from "../../../packages/node-engine/src/internal/utility/media/creation-composition-authority.js";
import {creationModelFixture} from "./utility/creation-model-fixture.js";
import {loadCurrentScriptToVideoSkill} from "../../../tests/support/current-planning-skill.js";
import {OpenAiAgentsCreationAdapter,createOnePixAgentsModelProvider} from "@onepix/agent-runtime";
import {catalogFixture} from "../../../packages/agent-contracts/test/creation-catalog-fixture.js";
import type {TextGenerationRequest,TextGenerationResult} from "@onepix/model-ports";

const scope = { kind: "global" as const };
const id = `task_session_${"f".repeat(26)}`;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
async function fixture(name = "brief.txt", bytes: Uint8Array = Buffer.from("用户明确要求：使用真正的文件内容。"),existing=false) {
 const temporary = await realpath(await mkdtemp(join(tmpdir(), "onepix-creation-file-")));
 const root = join(temporary,"agent"), tasksRoot = join(temporary,"tasks"), workspace = join(temporary,"workspace");
 await mkdir(workspace,{recursive:true}); await writeFile(join(workspace,name),bytes);
 const native = await productEntryNativeFixture(workspace), clock = {now:()=>new Date("2026-11-02T00:00:00Z")};
 const resources = new TaskResourceStore(tasksRoot), artifacts = new FsArtifactStore(tasksRoot,clock);
 const projects = { get:async()=>undefined,list:async()=>[],create:async()=>{throw Error("unused");},rename:async()=>{throw Error("unused");},relocate:async()=>{throw Error("unused");},remove:async()=>{throw Error("unused");} };
 const files = new ProjectFileService({...native,agentDocuments:{deleteIfOwned:async()=>false,ingest:async()=>{throw Error("legacy ingestion forbidden");}},globalWorkspaceRoot:workspace,projects,resources,shell:{openPath:async()=>""},previewProtocol:new ProjectPreviewProtocol({...native,clock,globalWorkspaceRoot:workspace,projects,nextPreviewId:()=>`project_preview_${"a".repeat(26)}`})});
 const authority = new WorkspaceAuthority({root,tasksRoot,files,now:()=>clock.now().getTime()});
 const service = new NativeCreationFileReferences({root,tasksRoot,files,authority,artifacts,resources});
 const node=(await files.list({scope,parent_node_id:null,cursor:null})).items.find(row=>row.label===name)!;
 let reference=await service.capture({scope,node_id:node.node_id});
 const metadata = new FileTaskSessionStore(root);
 const entry = new DesktopCreationEntry({root,sourceTasksRoot:tasksRoot,clock,metadata,workspaces:{load:async()=>undefined},tasks:{loadRun:async()=>undefined,loadMetadata:async()=>undefined},artifacts,kernel:{cancel:async()=>{},startWithAcceptance(){throw Error("paid calls forbidden");}},snapshots:{retainForTasks:async()=>{throw Error("paid calls forbidden");}}});
 const composition={schema_version:3 as const,source_selections:{knowledge:[],skills:[]},file_references:existing?[]:[reference]};
 const document=videoCreationDocumentSchema.parse({schema_version:2,work_kind:"video",id:"work-files",revision:0,brief:{title:"Film",objective:"Read selected source",language:"zh-CN",output:{schema_version:1,width:64,height:64,fps:{numerator:30,denominator:1},duration_frames:1,duration_tolerance_frames:0}},shots:[],artifacts:[],timeline:{clips:[]},audio_tracks:[],resource_bindings:[]});
 await entry.controller.create({operation_id:"initialize-files",task_session_id:id,kind:"agent",display_title:"Film",output_policy:"global",scope:"global",document,agent_composition:composition,execution_policy:{schema_version:1,mode:"interactive"},resource_catalog_revision:0,resources:[],models:[],budget:{max_calls:4,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}}});
 await metadata.save(taskSessionSchema.parse({schema_version:1,task_session_id:id,kind:"agent",phase:"draft",revision:0,created_at:clock.now().toISOString(),updated_at:clock.now().toISOString(),display_title:"Film",output_policy:"global",agent_composition:composition,agent_session_ids:[],run_task_ids:[]}),null);
 if(existing){reference=await service.capture({scope,node_id:node.node_id,task_session_id:id});const current=(await metadata.get(id))!;await metadata.save(taskSessionSchema.parse({...current,revision:current.revision+1,agent_composition:{...composition,file_references:[reference]}}),current.revision);}
 return {temporary,root,tasksRoot,workspace,files,authority,service,reference,resources,artifacts,entry,metadata,bytes};
}

it("captures native text without legacy ingestion and materializes real bounded content once",async()=>{
 const f=await fixture();
 const context=await f.service.materialize(id,f.reference);
 expect(context.text?.content).toBe(Buffer.from(f.bytes).toString("utf8"));
 expect(context.resource.digest).toBe(createHash("sha256").update(f.bytes).digest("hex"));
 expect(Buffer.from((await f.resources.resolve(context.resource)).bytes)).toEqual(Buffer.from(f.bytes));
 await writeFile(join(f.workspace,"brief.txt"),"source edited after immutable import");
 expect(await f.service.materialize(id,f.reference)).toEqual(context);
 await expect(f.service.materialize(id,{...f.reference,digest:"b".repeat(64)})).rejects.toThrow();
 await expect(f.service.materialize(id,{...f.reference,id:`agent_file_${"0".repeat(32)}`})).rejects.toThrow();
 await expect(f.service.materialize(id,{...f.reference,scope:{kind:"project",project_id:`project_${"a".repeat(26)}`}})).rejects.toThrow();
 await expect(f.service.materialize(`task_session_${"e".repeat(26)}`,f.reference)).rejects.toThrow();
 const grant=await f.authority.viewGrant(id);
 await f.authority.updateGrant(id,grant.revision,[],false,true);
 await expect(f.service.materialize(id,f.reference)).rejects.toThrow();
});

it("gives planning complete immutable text and refuses selected text exceeding its bounded coverage",async()=>{
 const f=await fixture("plan.md",Buffer.from(`开头${"x".repeat(40000)}附加约束：恰好七个镜头`));
 f.entry.dependencies.fileReferences={materialize:(session,reference,signal)=>f.service.materialize(session,reference,signal)};
 const context=await resolveCreationPlanningFileContexts(f.entry,id,[f.reference],new AbortController().signal);
 expect(context[0]!.text?.content).toBe(Buffer.from(f.bytes).toString("utf8"));expect(context[0]!.text?.truncated).toBe(false);
 const large=await fixture("plan.md",Buffer.from("x".repeat(128*1024+1)));
 large.entry.dependencies.fileReferences={materialize:(session,reference,signal)=>large.service.materialize(session,reference,signal)};
 await expect(resolveCreationPlanningFileContexts(large.entry,id,[large.reference],new AbortController().signal)).rejects.toMatchObject({code:"invalid_request",diagnostic:{stage:"context_assembly",reason:"prompt_too_large"},retryable:false});
});

it("refuses changed or missing source before import and preserves the user source",async()=>{
 const f=await fixture();
 await writeFile(join(f.workspace,"brief.txt"),"changed before first send");
 await expect(f.service.materialize(id,f.reference)).rejects.toThrow();
 expect(await readFile(join(f.workspace,"brief.txt"),"utf8")).toBe("changed before first send");
 const missing=await fixture();await rename(join(missing.workspace,"brief.txt"),join(missing.workspace,"retained-original.txt"));
 await expect(missing.service.materialize(id,missing.reference)).rejects.toThrow();
 expect(await readFile(join(missing.workspace,"retained-original.txt"))).toEqual(Buffer.from(missing.bytes));
});

it("retains real media as an authenticated artifact available to analysis and generation",async()=>{
 const f=await fixture("reference.png",PNG);
 const context=await f.service.materialize(id,f.reference);
 expect(context.media?.assessment).toBe("unassessed");
 expect(context.media?.artifact.digest).toBe(f.reference.digest);
 const receipt=await resolveCreationFileArtifact({root:f.root,tasksRoot:f.tasksRoot,sessions:f.entry.sessions.store,artifacts:f.artifacts},id,context.media!.artifact);
 expect(receipt?.resource).toEqual(context.resource);
 expect(Buffer.from((await f.artifacts.get(context.media!.record.task_id,context.media!.record.path))!)).toEqual(PNG);
 expect(await f.service.materialize(id,f.reference)).toEqual(context);
 const verifier=createCreationArtifactVerifier({entry:f.entry,workspaces:{load:async()=>({schema_version:1,task_id:context.resource.task_id,created_at:"2026-11-02T00:00:00Z",updated_at:"2026-11-02T00:00:00Z",output_policy:"global",display_title:"Film"})},artifacts:f.artifacts,manifest:{resolve:()=>undefined},workspace:async()=>undefined,research:async()=>undefined});
 await expect(verifier(id,context.media!.artifact)).resolves.toEqual(context.media!.artifact);
 const original=(await f.entry.sessions.get(id))!,document={...original.document,revision:1,artifacts:[{id:"selected-file",revision:1,kind:"image" as const,digest:context.resource.digest,dependencies:[],content:context.media!.artifact}]};
 const composition=new DesktopCreationCompositionAuthority({artifacts:f.artifacts,fileSource:(session:string,artifact:import("@onepix/domain").ArtifactRef,signal:AbortSignal)=>resolveCreationFileArtifact({root:f.root,tasksRoot:f.tasksRoot,sessions:f.entry.sessions.store,artifacts:f.artifacts},session,artifact,signal)} as never);
 // Substitute only the already-authorized producer fixture; retained source custody/bytes are real.
 composition.resolveProducerOwner=async()=>({parent:{operation_id:"source-consumer",task_id:context.resource.task_id,task_session_id:id,scope:"global",document},run:{}} as unknown as Awaited<ReturnType<typeof composition.resolveProducerOwner>>);
 const selection=await composition.originalSourceSelection("source-consumer",{id:"selected-file",revision:1},{role:"visual",shot_id:"shot"},new AbortController().signal);
 expect(selection.origin).toHaveProperty("file_reference",{id:f.reference.id,receipt_digest:context.materialization_digest});
 const consumed=await composition.readOriginalSource(selection,new AbortController().signal);
 expect(Buffer.from(consumed.bytes)).toEqual(PNG);expect(consumed.record).toEqual(context.media!.record);
 expect((await f.artifacts.list(context.media!.record.task_id))).toHaveLength(1);
 const cancelled=new AbortController();cancelled.abort(Error("cancel"));
 await expect(f.service.materialize(id,f.reference,cancelled.signal)).rejects.toThrow("cancel");
 expect(await f.service.materialize(id,f.reference)).toEqual(context);
 const source=join(f.tasksRoot,context.resource.task_id,"resources",`${context.resource.digest}.bin`);
 await rename(source,`${source}.original`);await writeFile(source,"tampered snapshot");
 await expect(f.service.materialize(id,f.reference)).rejects.toThrow();
 expect(await readFile(join(f.workspace,"reference.png"))).toEqual(PNG);
});

it.each([false,true])("puts actual selected file bytes into durable model requests and reads the immutable remainder (existing=%s)",async existing=>{
 const bytes=Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),Buffer.from(`真实开头${"x".repeat(32768)}真实结尾`)]),f=await fixture("long.md",bytes,existing),requests:TextGenerationRequest[]=[];
 f.entry.dependencies.fileReferences={materialize:(session,reference,signal)=>f.service.materialize(session,reference,signal)};
 const decision=new OpenAiAgentsCreationAdapter({model_id:"model-b",model_provider:createOnePixAgentsModelProvider({max_output_tokens:2048,model_id:"model-b",profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"openai-compatible",text_generation:{async generate(request){requests.push(request);const context=await f.service.materialize(id,f.reference);return {adapter:{id:"fixture",version:"1.0.0"},diagnostics:[],response_format:"json",response:requests.length===1?{schema_version:2,type:"command",assistant_message:"Read the retained remainder",tool:{id:"creation.files.read",version:"1.0.0"},input:{schema_version:1,reference_id:f.reference.id,offset:context.text!.content_bytes,limit:32768}}:{schema_version:2,type:"reply",assistant_message:"Read the complete file",rolling_summary:"Complete source read"}} as TextGenerationResult;}}})});
 const skill=await loadCurrentScriptToVideoSkill();
 f.entry.controller.dependencies.runners=new DesktopCreationRunnerFactory({entry:f.entry,runtime:creationModelFixture(decision).runtime,catalogChanges:async()=>catalogFixture(0),commands:async(_state,binding)=>[createCreationFileReadCommand({entry:f.entry,binding})],skills:{resolve:()=>skill},verifyArtifact:async()=>{throw Error("no media");}});
 await f.entry.controller.send({task_session_id:id,event_id:"read-selected-file",text:"Use the selected source"});
 const result=await f.entry.controller.continue({task_session_id:id,continuation_id:"read-selected-file",model_call_limit:3,tool_call_limit:2,signal:new AbortController().signal});
 expect(result.status).toBe("yielded");expect(requests).toHaveLength(2);
 expect(requests[0]!.prompt).toContain("真实开头");expect(requests[0]!.prompt).toContain('"truncated":true');
 const second=JSON.parse(requests[1]!.prompt.split("[USER]\n")[1]!.split("\n\n[OUTPUT_JSON_SCHEMA]")[0]!);
 expect(second.evidence.observations).toEqual(expect.arrayContaining([expect.objectContaining({tool:{id:"creation.files.read",version:"1.0.0"},status:"succeeded",output:expect.objectContaining({content:expect.stringContaining("真实结尾")})})]));
 const context=await f.service.materialize(id,f.reference);expect(context.text?.truncated).toBe(true);expect(context.text?.total_bytes).toBe(bytes.length);
});
