import { createCanvas } from "@napi-rs/canvas";
import {z} from "zod";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, truncate, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { assetPreparationDocumentSchema, assetPreparationPlanSchema, DEFAULT_CREATION_ANALYSIS_LIMITS, taskSessionSchema, videoCreationDocumentSchema } from "@onepix/domain";
import { FileTaskSessionStore, FileWorkspaceOwnerStore, FsArtifactStore, TaskResourceStore, type StoredProjectV1 } from "@onepix/persistence";
import { createHostWorkspaceCommandDefinitions } from "@onepix/agent-execution";
import { WorkspaceHost } from "../src/main/workspace-host.js";
import { workspaceOperationEvidenceFixture } from "../../../tests/support/workspace-operation-evidence-fixture.js";
import { ProjectFileService } from "../src/main/project-file-service.js";
import { ProjectPreviewProtocol } from "../src/main/project-preview-protocol.js";
import { WorkspaceAuthority } from "../src/main/workspace-authority.js";
import { DesktopCreationEntry } from "../src/utility/task-session/creation-entry.js";
import { bindHappyWanCreationMedia, verifyCreationMedia } from "../../../packages/node-engine/src/internal/utility/image-to-video/creation-media.js";
import { NativeCreationFileReferences } from "../../../packages/node-engine/src/internal/main/creation-file-references.js";
import { productEntryNativeFixture } from "../../../tests/support/product-entry-native-fixture.js";
import { resolveCreationFileArtifact,resolveCreationPlanningFileContexts } from "../../../packages/node-engine/src/internal/utility/task-session/creation-file-references.js";
import {createCreationFileReadCommand} from "../../../packages/node-engine/src/internal/utility/task-session/creation-file-references.js";
import {createCreationArtifactVerifier} from "../../../packages/node-engine/src/internal/utility/task-session/creation-artifact-verifier.js";
import {DesktopCreationRunnerFactory} from "../../../packages/node-engine/src/internal/utility/task-session/creation-runner-factory.js";
import {DesktopCreationCompositionAuthority} from "../../../packages/node-engine/src/internal/utility/media/creation-composition-authority.js";
import {buildDocumentRuntime} from "../src/build/document-runtime.js";
import {textPdf,docx} from "./utility/document-fixtures.js";
import {creationModelFixture} from "./utility/creation-model-fixture.js";
import {loadCurrentScriptToVideoSkill} from "../../../tests/support/current-planning-skill.js";
import {OpenAiAgentsCreationAdapter,createOnePixAgentsModelProvider} from "@onepix/agent-runtime";
import {catalogFixture} from "../../../packages/agent-contracts/test/creation-catalog-fixture.js";
import type {TextGenerationRequest,TextGenerationResult} from "@onepix/model-ports";

const scope = { kind: "global" as const };
const id = `task_session_${"f".repeat(26)}`;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
async function fixture(name = "brief.txt", bytes: Uint8Array = Buffer.from("用户明确要求：使用真正的文件内容。"),existing=false,directory=false,asset=false, visionByteLimit?: number, documentRuntimeRoot?: string) {
 const temporary = await realpath(await mkdtemp(join(tmpdir(), "onepix-creation-file-")));
 const root = join(temporary,"agent"), tasksRoot = join(temporary,"tasks"), workspace = join(temporary,"workspace");
 await mkdir(workspace,{recursive:true});
 if(directory){await mkdir(join(workspace,name));await writeFile(join(workspace,name,"brief.txt"),bytes);await writeFile(join(workspace,name,"private.txt"),"private source must remain unreadable");await symlink(join(temporary,"outside"),join(workspace,name,"escape"));}
 else await writeFile(join(workspace,name),bytes);
 const native = await productEntryNativeFixture(workspace), clock = {now:()=>new Date("2026-11-02T00:00:00Z")};
 const resources = new TaskResourceStore(tasksRoot), artifacts = new FsArtifactStore(tasksRoot,clock);
 const registered: StoredProjectV1[] = [];
 const projects = { get:async(projectId: string)=>registered.find(p=>p.project_id===projectId),list:async()=>registered,create:async()=>{throw Error("unused");},rename:async()=>{throw Error("unused");},relocate:async()=>{throw Error("unused");},remove:async()=>{throw Error("unused");} };
 const files = new ProjectFileService({...native,privateAppRoot:root,...(documentRuntimeRoot ? {documentRuntimeRoot} : {}),agentDocuments:{deleteIfOwned:async()=>false,ingest:async()=>{throw Error("legacy ingestion forbidden");}},globalWorkspaceRoot:workspace,projects,resources,shell:{openPath:async()=>""},previewProtocol:new ProjectPreviewProtocol({...native,clock,globalWorkspaceRoot:workspace,projects,nextPreviewId:()=>`project_preview_${"a".repeat(26)}`})});
 const authority = new WorkspaceAuthority({root,tasksRoot,files,now:()=>clock.now().getTime()});
 const service = new NativeCreationFileReferences({root,tasksRoot,files,authority,artifacts,resources});
 const node=(await files.list({scope,parent_node_id:null,cursor:null})).items.find(row=>row.label===name)!;
 let reference=await service.capture({scope,node_id:node.node_id});
 const metadata = new FileTaskSessionStore(root);
 const entry = new DesktopCreationEntry({root,sourceTasksRoot:tasksRoot,clock,metadata,workspaces:{load:async()=>undefined},tasks:{loadRun:async()=>undefined,loadMetadata:async()=>undefined},artifacts,kernel:{cancel:async()=>{},startWithAcceptance(){throw Error("paid calls forbidden");}},snapshots:{retainForTasks:async()=>{throw Error("paid calls forbidden");}}});
 const composition={schema_version:3 as const,source_selections:{knowledge:[],skills:[]},file_references:existing?[]:[reference]};
 const document=asset?assetPreparationDocumentSchema.parse({schema_version:2,work_kind:"asset_preparation",id:"work-files",revision:0,brief:{title:"Views",objective:"Prepare referenced views",language:"en"},artifacts:[],packages:[],resource_bindings:[]}):videoCreationDocumentSchema.parse({schema_version:2,work_kind:"video",id:"work-files",revision:0,brief:{title:"Film",objective:"Read selected source",language:"zh-CN",output:{schema_version:1,width:64,height:64,fps:{numerator:30,denominator:1},duration_frames:1,duration_tolerance_frames:0}},shots:[],artifacts:[],timeline:{clips:[]},audio_tracks:[],resource_bindings:[]});
 await entry.controller.create({operation_id:"initialize-files",task_session_id:id,kind:"agent",display_title:"Film",output_policy:"global",scope:"global",document,agent_composition:composition,execution_policy:{schema_version:1,mode:"interactive"},resource_catalog_revision:0,resources:[],models:[],budget:{max_calls:4,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}},...(visionByteLimit===undefined?{}:{analysis_scope:{schema_version:1,task_session_id:id,work_id:document.id,scope,source_policy:"current-work-committed-snapshots",modes:["vision"],selections:{},limits:{...DEFAULT_CREATION_ANALYSIS_LIMITS,max_source_bytes:visionByteLimit}}})});
 await metadata.save(taskSessionSchema.parse({schema_version:1,task_session_id:id,kind:"agent",phase:"draft",revision:0,created_at:clock.now().toISOString(),updated_at:clock.now().toISOString(),display_title:"Film",output_policy:"global",agent_composition:composition,agent_session_ids:[],run_task_ids:[]}),null);
 if(existing){reference=await service.capture({scope,node_id:node.node_id,task_session_id:id});const current=(await metadata.get(id))!;await metadata.save(taskSessionSchema.parse({...current,revision:current.revision+1,agent_composition:{...composition,file_references:[reference]}}),current.revision);}
 return {temporary,root,tasksRoot,workspace,files,authority,service,reference,resources,artifacts,entry,metadata,bytes,registered};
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

it("authenticates captured portrait conditioning for standalone preparation without workspace adoption or view claims",async()=>{
 const {NativeAdoptedAssetSources}=await import("../../../packages/node-engine/src/internal/utility/assets/adopted-sources.js"),{assetFixture}=await import("../../../packages/application/test/asset-preparation-fixture.js"),{creationAdmissionSchema}=await import("@onepix/agent-contracts"),{canonicalCreationValue}=await import("@onepix/application"),f=await fixture("portrait.png",PNG,false,false,true),context=await f.service.materialize(id,f.reference),reference=context.media!.artifact,signal=new AbortController().signal,sourceOwner=(await new FileWorkspaceOwnerStore(f.root).get(id))!;
 const asset=assetPreparationPlanSchema.shape.assets.element.parse(assetFixture("human",["front","left","back"],[]).asset);asset.definition.source_binding_ids=[];asset.nodes[0]!.reference_artifact=reference;
 const document=assetPreparationDocumentSchema.parse({...((await f.entry.sessions.get(id))!.document),revision:1,preparation:{schema_version:1,id:"portrait_views",revision:0,assets:[asset],publish:true}});
 await f.entry.sessions.reviseDocument({task_session_id:id,expected_revision:0,operation_id:"prepare_views",document});
 const request={schema_version:1,pipeline_id:"asset-preparation",pipeline_version:"1.0.0",input:{schema_version:1,work:{id:document.id,revision:document.revision,digest:createHash("sha256").update(canonicalCreationValue(document)).digest("hex")},plan:document.preparation,width:32,height:32,projection:"orthographic",framing:"full-subject"}},admission=creationAdmissionSchema.parse({schema_version:2,operation_id:"generate_views",task_id:`task_${"a".repeat(26)}`,task_session_id:id,scope:"global",input_revision:0,document,resource_catalog_revision:0,request,resources:[],models:[],budget:{max_calls:3,max_cost_microunits:0},estimated_cost:{kind:"known",microunits:0},source:{kind:"direct"},identity_digest:"a".repeat(64),input_digest:"b".repeat(64),intent_journal_revision:null,admitted_at:"2026-11-02T00:00:00Z",workspace_output_owner:{schema_version:1,task_session_id:id,task_id:sourceOwner.task_id,original_sha256:sourceOwner.original_sha256}});
 let cancelled=false;const entry=()=>({dependencies:f.entry.dependencies,originalAdmission:async()=>admission,sessions:{get:async()=>({...await f.entry.sessions.get(id),operations:[{id:admission.operation_id,status:"running",...(cancelled?{cancel_requested_at:"2026-11-02T00:00:00Z"}:{})}]}),store:f.entry.sessions.store},journal:f.entry.journal}) as never;
 const owner=new NativeAdoptedAssetSources({root:f.root,resources:f.resources,artifacts:f.artifacts,entry,manifest:async()=>{throw Error("No subject version needed");}});
 expect(await owner.conditioningReference(admission,reference,signal)).toMatchObject({artifact:reference,record:context.media!.record,media_type:"image/png"});
 expect(asset.sources).toEqual([]);expect(asset.definition.source_binding_ids).toEqual([]);
 await writeFile(join(f.workspace,"portrait.png"),"external original changed after capture");
 await expect(owner.conditioningReference(admission,reference,signal)).resolves.toMatchObject({artifact:reference});
 for(const ref of [{...reference,digest:"e".repeat(64)},{...reference,task_id:`task_${"e".repeat(26)}`},{...reference,id:`art_${"e".repeat(26)}`}])await expect(owner.conditioningReference(admission,ref,signal)).rejects.toThrow();
 const abort=new AbortController();abort.abort(Error("cancelled"));await expect(owner.conditioningReference(admission,reference,abort.signal)).rejects.toThrow("cancelled");
 cancelled=true;await expect(owner.conditioningReference(admission,reference,signal)).rejects.toThrow("asset_source_current_owner");cancelled=false;
 const {assetHostFixture}=await import("./utility/asset-preparation-host-fixture.js"),{NativeAssetPreparationHost}=await import("../../../packages/node-engine/src/internal/utility/assets/preparation-services.js"),{productionDigest}=await import("../../../packages/node-engine/src/internal/utility/short-drama/files.js"),{creationAdmissionIdentity}=await import("@onepix/agent-contracts"),g=await assetHostFixture(),active=g.f.admission;
 const activeDocument=assetPreparationDocumentSchema.parse({...document,preparation:{...document.preparation!,publish:false}});active.document=activeDocument;g.f.state.document=activeDocument;active.task_session_id=id;active.workspace_output_owner=admission.workspace_output_owner;
 g.input.plan=activeDocument.preparation!;g.input.work={id:activeDocument.id,revision:activeDocument.revision,digest:productionDigest(activeDocument)};if("kind"in active.request)throw Error("native");active.request.input=z.record(z.string(),z.json()).parse(g.input);active.input_digest=productionDigest(active.request);active.identity_digest=productionDigest(creationAdmissionIdentity(active));
 const nativeSources=new NativeAdoptedAssetSources({root:f.root,resources:f.resources,artifacts:f.artifacts,manifest:async()=>{throw Error("No source view proof");},entry:()=>({dependencies:f.entry.dependencies,originalAdmission:async()=>active,sessions:{get:async()=>g.f.state,store:f.entry.sessions.store},journal:f.entry.journal}) as never});
 const store=g.hostOptions.artifacts,combined={list:(task:string)=>task===reference.task_id?f.artifacts.list(task):store.list(task),get:(task:string,path:string)=>task===reference.task_id?f.artifacts.get(task,path):store.get(task,path),put:store.put.bind(store)},retain=g.hostOptions.requests.retain.bind(g.hostOptions.requests);
 const retained=vi.spyOn(g.hostOptions.requests,"retain").mockImplementation(async(...args)=>{await retain(...args);const grant=await f.authority.viewGrant(id);await f.authority.updateGrant(id,grant.revision,grant.writable_prefixes,false,false,[{schema_version:1,path:"portrait.png",read:false}]);});
 try{const host=new NativeAssetPreparationHost({...g.hostOptions,artifacts:combined,sources:nativeSources},g.lease as never);await expect(host.prepare(active.task_id,g.input,[],signal)).rejects.toThrow("file_reference_access_denied");expect(retained).toHaveBeenCalledOnce();expect(g.submits()).toBe(0);}finally{retained.mockRestore();const grant=await f.authority.viewGrant(id);await f.authority.updateGrant(id,grant.revision,grant.writable_prefixes,false,false,[]);}
 const snapshot=join(f.tasksRoot,context.media!.record.task_id,context.media!.record.path);await writeFile(snapshot,"tampered snapshot");await expect(owner.conditioningReference(admission,reference,signal)).rejects.toThrow();await writeFile(snapshot,PNG);
 const grant=await f.authority.viewGrant(id);await f.authority.updateGrant(id,grant.revision,[],false,true);await expect(owner.conditioningReference(admission,reference,signal)).rejects.toThrow(/scope_denied|access_denied/);
});

it.each(["file picker", "message attachment"] as const)("shares a locked %s portrait between short-drama planning and execution", async (origin) => {
 const { NativeAdoptedAssetSources, resolveCreationConditioningImage } = await import("../../../packages/node-engine/src/internal/utility/assets/adopted-sources.js");
 const { productionAuthoringFixture } = await import("../../../packages/application/test/production-authoring-fixture.js");
 const { productionFixture, digest } = await import("../../../packages/application/test/production-snapshot-fixture.js");
 const { shortDramaPipelineInputSchema } = await import("@onepix/application");
 const { creationAdmissionSchema, defaultCreationLocalToolPolicy } = await import("@onepix/agent-contracts");
 const f = await fixture("portrait.png", PNG);
 const source = origin === "file picker" ? f.reference : await f.service.importImage({
  task_session_id: id, media_type: "image/png", display_name: "portrait.png", base64: PNG.toString("base64"),
 });
 const { media } = await f.service.materialize(id, source);
 const reference = media!.artifact;
 const original = { id: "captured_portrait", revision: 0 };
 const document = productionFixture().document;
 document.id = (await f.entry.sessions.get(id))!.document.id;
 document.revision = 1;
 document.artifacts.push({ ...original, kind: "image", digest: reference.digest, dependencies: [], content: reference });
 const drama = shortDramaPipelineInputSchema.parse(productionAuthoringFixture());
 const pin = drama.characters[0]!.role_id;
 document.continuity = { schema_version: 1, visual_pins: [{ id: pin, kind: "character", artifact: original, locked: true }], voice_pins: [] };
 document.shots[0]!.continuity = { visuals: [{ pin_id: pin, role: "reference_image" }] };
 await f.entry.sessions.reviseDocument({ task_session_id: id, expected_revision: 0, operation_id: "lock_portrait", document });
 drama.work = { id: document.id, revision: document.revision, digest: digest(document) };
 drama.asset_preparation.plan.assets[0]!.nodes[0]!.reference_artifact = reference;
 const sourceOwner = (await new FileWorkspaceOwnerStore(f.root).get(id))!;
 const admission = creationAdmissionSchema.parse({
  schema_version: 2, operation_id: "generate_drama", task_id: `task_${"a".repeat(26)}`, task_session_id: id, scope: "global",
  input_revision: 0, document, resource_catalog_revision: 0,
  request: { schema_version: 1, pipeline_id: "short-drama", pipeline_version: "1.0.0", input: drama },
  resources: [], models: [], budget: { max_calls: 3, max_cost_microunits: 0 },
  estimated_cost: { kind: "known", microunits: 0 }, source: { kind: "direct" }, identity_digest: "a".repeat(64), input_digest: "b".repeat(64),
  intent_journal_revision: null, admitted_at: "2026-11-02T00:00:00Z",
  local_tool_policy: { ...defaultCreationLocalToolPolicy, asset_access: { read_global: false, write_global: false } },
  workspace_output_owner: { schema_version: 1, task_session_id: id, task_id: sourceOwner.task_id, original_sha256: sourceOwner.original_sha256 },
 });
 const artifactOptions = { root: f.root, tasksRoot: f.tasksRoot, resources: f.resources, artifacts: f.artifacts, sessions: f.entry.sessions.store };
 const signal = new AbortController().signal;
 const resolvePlanningImage = () => resolveCreationConditioningImage(artifactOptions, {
  task_session_id: id, artifact: reference, document_revision: document.revision, scope, read_global_asset: false,
 }, signal);
 const owner = new NativeAdoptedAssetSources({ ...artifactOptions, manifest: async () => { throw Error("Unexpected subject lookup"); },
  entry: () => ({ dependencies: f.entry.dependencies, originalAdmission: async () => admission, journal: f.entry.journal,
   sessions: { get: async () => ({ ...await f.entry.sessions.get(id), operations: [{ id: admission.operation_id, status: "running" }] }), store: f.entry.sessions.store },
  }) as never,
 });
 const expected = { record: media!.record, media_type: "image/png" };
 await expect(resolvePlanningImage()).resolves.toMatchObject(expected);
 await expect(owner.conditioningReference(admission, reference, signal)).resolves.toMatchObject(expected);
 if (origin === "file picker") {
  const grant = await f.authority.viewGrant(id);
  await f.authority.updateGrant(id, grant.revision, grant.writable_prefixes, false, false, [{ schema_version: 1, path: "portrait.png", read: false }]);
  await expect(resolvePlanningImage()).rejects.toThrow("file_reference_access_denied");
  await expect(owner.assertConditioningOwner(admission, reference, signal)).rejects.toThrow("file_reference_access_denied");
 }
});

it.each(["inline", "partial-budget", "text-only", "no-vision-grant", "unavailable"] as const)("routes only authorized current message screenshots to the Creator decision (%s)", async mode => {
 const otherImage = mode === "partial-budget" ? createCanvas(2, 1).toBuffer("image/png") : undefined;
 const visionByteLimit = mode === "no-vision-grant" ? undefined : otherImage ? Math.max(PNG.length, otherImage.length) : DEFAULT_CREATION_ANALYSIS_LIMITS.max_source_bytes;
 const f = await fixture(undefined, undefined, false, false, false, visionByteLimit);
 const signal = new AbortController().signal;
 f.entry.dependencies.fileReferences = { materialize: (session, reference, active) => f.service.materialize(session, reference, active) };
 const reference = await f.service.importImage({task_session_id:id,media_type:"image/png",base64:PNG.toString("base64")}, signal);
 const {resource} = await f.service.materialize(id, reference, signal);
 const images = [{reference,media_type:"image/png" as const}];
 if (otherImage) images.push({reference:await f.service.importImage({task_session_id:id,media_type:"image/png",base64:otherImage.toString("base64")}, signal),media_type:"image/png"});
 const calls: { options: import("@onepix/agent-contracts").CreationDecisionOptions; turn: import("@onepix/agent-contracts").CreationTurnV2 }[] = [];
 const runtime = creationModelFixture({
  capabilities:{structured_json:true,native_tool_calls:false,vision:mode!=="text-only"},
  fitsContext:()=>true,
  async decide(turn, options) {
   calls.push({turn,options});
   return {schema_version:2,type:"reply",assistant_message:"Reviewed request",rolling_summary:"Reviewed request"};
  },
 }).runtime;
 const skill = await loadCurrentScriptToVideoSkill();
 f.entry.controller.dependencies.runners = new DesktopCreationRunnerFactory({entry:f.entry,runtime,catalogChanges:async()=>catalogFixture(0),commands:async()=>[],skills:{resolve:()=>skill},verifyArtifact:async()=>undefined});
 await f.entry.controller.send({task_session_id:id,event_id:"look-at-screenshot",text:"Read this screenshot",images});
 if (mode === "unavailable") await rename(join(f.tasksRoot, resource.task_id, "resources", `${resource.digest}.bin`), join(f.temporary, "retained-screenshot.png"));
 const result = await f.entry.controller.continue({task_session_id:id,continuation_id:"look-at-screenshot",model_call_limit:2,tool_call_limit:0,signal});
 if ("cause" in result && result.cause) throw result.cause;
 expect(result).toMatchObject({status:"yielded",reason:"reply"});
 expect(calls).toHaveLength(1);
 if (mode === "inline" || mode === "partial-budget") expect(calls[0]!.options.message_images).toEqual([{reference_id:reference.id,resource}]);
 else expect(calls[0]!.options).not.toHaveProperty("message_images");
 if (mode !== "unavailable") expect(calls[0]!.turn.file_references).toEqual(expect.arrayContaining(images.map(image => expect.objectContaining({reference:image.reference}))));
 if (mode === "inline") {
  await f.entry.controller.send({task_session_id:id,event_id:"plain-follow-up",text:"Continue with a plain message"});
  await f.entry.controller.continue({task_session_id:id,continuation_id:"plain-follow-up",model_call_limit:2,tool_call_limit:0,signal});
  expect(calls).toHaveLength(2);
  expect(calls[1]!.options).not.toHaveProperty("message_images");
 }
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

// The native workspace checks and journal writes take longer than the unit default.
it.each([false,true])("exposes a selected directory to the model and reads permitted files on demand (existing=%s)",async existing=>{
 const f=await fixture("Sources",Buffer.from("actual lazy directory source"),existing,true),requests:TextGenerationRequest[]=[];
 const grant=await f.authority.viewGrant(id);
 await f.authority.updateGrant(id,grant.revision,[],false,false,[{schema_version:1,path:"Sources/private.txt",read:false}]);
 f.entry.dependencies.fileReferences={materialize:(session,reference,signal)=>f.service.materialize(session,reference,signal)};
 const info=await f.authority.describe(id);
 const host=new WorkspaceHost({files:f.files,evidence:workspaceOperationEvidenceFixture(),authenticate:(request,phase,signal)=>f.authority.authenticate(request,phase,signal),native:{mutate:async()=>{throw Error("writes forbidden");},lookup:async()=>{throw Error("writes forbidden");},reconcile:async()=>{throw Error("writes forbidden");},digest:async()=>{throw Error("recursive digest forbidden");}},now:()=>new Date("2026-11-02T00:00:00Z").getTime()});
 const decision=new OpenAiAgentsCreationAdapter({model_id:"model-b",model_provider:createOnePixAgentsModelProvider({max_output_tokens:2048,model_id:"model-b",profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"openai-compatible",text_generation:{async generate(request){
  requests.push(request);const base={schema_version:1,root_id:info.root_id};
  const next=requests.length===1?{tool:"workspace.list",input:{...base,operation:"list",path:"Sources",cursor:null}}:requests.length===2?{tool:"workspace.read",input:{...base,operation:"read",path:"Sources/brief.txt",offset:0,length:32768}}:requests.length===3?{tool:"workspace.read",input:{...base,operation:"read",path:"Sources/private.txt",offset:0,length:32768}}:undefined;
  return {adapter:{id:"fixture",version:"1.0.0"},diagnostics:[],response_format:"json",response:next?{schema_version:2,type:"command",assistant_message:"Read selected directory",tool:{id:next.tool,version:"1.0.0"},input:next.input}:{schema_version:2,type:"reply",assistant_message:"Read allowed source",rolling_summary:"Allowed directory source read"}} as TextGenerationResult;
 }}})});
 const skill=await loadCurrentScriptToVideoSkill();
 f.entry.controller.dependencies.runners=new DesktopCreationRunnerFactory({entry:f.entry,runtime:creationModelFixture(decision).runtime,catalogChanges:async()=>catalogFixture(0),commands:async(_state,binding)=>createHostWorkspaceCommandDefinitions({async execute(input,context){const owned=await binding.resolve(context,"execute");await owned.revalidate();return host.execute({session_id:owned.task_session_id,action_id:owned.action.event_id,command:input},context.signal);},async lookup(){throw Error("writes forbidden");}}),skills:{resolve:()=>skill},verifyArtifact:async()=>{throw Error("no media");}});
 await f.entry.controller.send({task_session_id:id,event_id:"read-selected-directory",text:"Read the selected directory"});
 await f.entry.controller.continue({task_session_id:id,continuation_id:"read-selected-directory",model_call_limit:4,tool_call_limit:3,signal:new AbortController().signal});
 expect(requests).toHaveLength(3);
 expect(requests[0]!.prompt).toContain('"directory":{"relative_path":"Sources"}');
 expect(requests[0]!.prompt).not.toContain("actual lazy directory source");
 const evidence=(index:number)=>JSON.parse(requests[index]!.prompt.split("[USER]\n")[1]!.split("\n\n[OUTPUT_JSON_SCHEMA]")[0]!).evidence.observations;
 expect(evidence(1)).toEqual(expect.arrayContaining([expect.objectContaining({tool:{id:"workspace.list",version:"1.0.0"},status:"succeeded",output:expect.objectContaining({items:[expect.objectContaining({label:"brief.txt"})]})})]));
 expect(evidence(2)).toEqual(expect.arrayContaining([expect.objectContaining({tool:{id:"workspace.read",version:"1.0.0"},status:"succeeded",output:expect.objectContaining({text:"actual lazy directory source"})})]));
 const events:import("@onepix/agent-contracts").CreationJournalEventV2[]=[];await f.entry.journal.visit(id,event=>{events.push(event);});
 expect(events).toEqual(expect.arrayContaining([expect.objectContaining({payload:expect.objectContaining({type:"action.observation",status:"failed"})})]));
 expect(requests.every(request=>!request.prompt.includes("private source must remain unreadable"))).toBe(true);
 const current=await f.authority.viewGrant(id);await f.authority.updateGrant(id,current.revision,[],false,true);
 await expect(f.service.materialize(id,f.reference)).rejects.toThrow();
},60_000);

it("distinguishes replacement directory selections while accepting new files in the same selected directory",async()=>{
 const f=await fixture("Sources",Buffer.from("original"),false,true);
 const original=await f.service.materialize(id,f.reference);
 await writeFile(join(f.workspace,"Sources","new.txt"),"new live source");
 expect((await f.service.materialize(id,f.reference)).directory).toEqual({relative_path:"Sources"});
 await rename(join(f.workspace,"Sources"),join(f.workspace,"Sources-retained"));await mkdir(join(f.workspace,"Sources"));await writeFile(join(f.workspace,"Sources","brief.txt"),"replacement");
 await expect(f.service.materialize(id,f.reference)).rejects.toThrow();
 const replacement=(await f.files.list({scope,parent_node_id:null,cursor:null})).items.find(node=>node.label==="Sources")!;
 const fresh=await f.service.capture({scope,node_id:replacement.node_id});
 expect(fresh.digest).not.toBe(f.reference.digest);
 expect((await f.service.materialize(id,fresh)).resource.digest).not.toBe(original.resource.digest);
 expect(await readFile(join(f.workspace,"Sources-retained","brief.txt"),"utf8")).toBe("original");
});

it("captures the current workspace root as a lazy directory without recursively reading its files",async()=>{
 const f=await fixture();
 const reference=await f.service.capture({scope,node_id:null});
 const context=await f.service.materialize(id,reference);
 expect(reference.kind).toBe("directory");expect(context.directory).toEqual({relative_path:""});expect(context.text).toBeUndefined();expect(context.media).toBeUndefined();
 expect(Buffer.from((await f.resources.resolve(context.resource)).bytes).toString("utf8")).not.toContain("用户明确要求");
});

it("imports pasted image bytes into the owning task and reopens only an exact image receipt", async () => {
 const {service}=await fixture();
 const png=createCanvas(2,2).toBuffer("image/png");
 const request={task_session_id:id,media_type:"image/png" as const,base64:png.toString("base64")};
 const image=await service.importImage(request);
 expect(image.kind).toBe("image");
 expect((await service.materialize(id,image)).media?.artifact.digest).toBe(image.digest);
 expect(await service.previewImage({task_session_id:id,reference:image})).toEqual({media_type:"image/png",base64:request.base64});
 await expect(service.previewImage({task_session_id:`task_session_${"e".repeat(26)}`,reference:image})).rejects.toThrow();
 await expect(service.importImage({...request,media_type:"image/jpeg"})).rejects.toThrow();
 await expect(service.importImage({...request,base64:PNG.subarray(0,16).toString("base64")})).rejects.toThrow();
});

it("streams a selected HappyWan video beyond 16 MiB into a verified interactive Agent file reference", async () => {
 const video = Buffer.alloc(16 * 1024 * 1024 + 1);
 video.write("ftypisom", 4, "ascii");
 const f = await fixture("input.mp4", video);
 const context = await f.service.materialize(id, f.reference);
 expect(context).toMatchObject({ byte_count:video.length, media_type:"video/mp4", resource:{ digest:createHash("sha256").update(video).digest("hex") },
   media:{ assessment:"unassessed", record:{size:video.length,kind:"video"} } });
 const targetId = `task_${"g".repeat(26)}`;
 const owners = new FileWorkspaceOwnerStore(f.root);
 const owner = (await owners.get(id))!;
 const input = {schema_version:2 as const, images:[], media:[{kind:"reference_video" as const, resource:context.resource}], parameters:{reference_task_type:"extend"}, prompt:"",
   width:1280 as const,height:720 as const,selection:{provider_id:"dashscope",model_id:"happywan",profile_id:`provider_profile_${"1".repeat(26)}`}};
 const admission = ({
   task_id:targetId,task_session_id:id,scope:"global",workspace_output_owner:{task_id:owner.task_id,task_session_id:id,original_sha256:owner.original_sha256},
   request:{pipeline_id:"image-to-video",pipeline_version:"1.0.0",input},
 } as never);
 const bind = bindHappyWanCreationMedia({owners,resources:f.resources,admission:async () => admission});
 await expect(bind({...input,prompt:"different approval"},targetId)).rejects.toThrow("motion_source_admission_mismatch");
 const bound = await bind(input,targetId);
 expect(bound.media).toMatchObject([{kind:"reference_video",resource:{task_id:targetId,digest:f.reference.digest}}]);
 await expect(bind(input,targetId)).resolves.toEqual(bound);
 const verify = (proposed:typeof bound) => verifyCreationMedia(admission,proposed,{owners,resources:f.resources},new AbortController().signal);
 await expect(verify(bound)).resolves.toBeUndefined();
 await expect(verify({...bound,prompt:"changed"})).rejects.toThrow();
 await expect(verify(input)).rejects.toThrow();
 await expect(verify({...bound,media:[{kind:"reference_video",resource:{...context.resource,task_id:targetId}}]})).rejects.toThrow();
 await expect(verify({...bound,media:[{kind:"reference_video",resource:{...context.resource,digest:"b".repeat(64),task_id:targetId}}]})).rejects.toThrow();
 await expect(f.service.materialize(id, f.reference)).resolves.toEqual(context);
}, 60_000);

it("local intake references workspace files and folders, and never retries failed workspace reads as external files", async () => {
  const f = await fixture();
  const local = (name: string) => f.service.captureLocal({scope, absolute_path: join(f.workspace,name), task_session_id: id});
  const ref = await local("brief.txt");
  expect(ref).toMatchObject({digest:f.reference.digest, kind:"text", display_name:"brief.txt"});
  expect((await f.service.store.get(ref.id))?.relative_path).toBe("brief.txt");
  await mkdir(join(f.workspace, "scenes"));
  expect((await local("scenes")).kind).toBe("directory");
  expect((await local("")).kind).toBe("directory");
  await writeFile(join(f.workspace,"brief.txt"),"different");
  await expect(f.service.materialize(id,ref)).rejects.toThrow();
  const grant=await f.authority.viewGrant(id);
  await f.authority.updateGrant(id,grant.revision,[],false,true);
  await expect(local("brief.txt")).rejects.toThrow("attachment_unreadable");
});

it("local intake snapshots an external file privately and binds its immutable text to a single session", async () => {
  const f = await fixture();
  const path = join(f.temporary,"剧本.md");
  await writeFile(path,"一份剧本");
  const ref = await f.service.captureLocal({scope,absolute_path:path});
  expect(ref).toMatchObject({kind:"text",display_name:"剧本.md"});
  expect(JSON.stringify(await f.service.store.get(ref.id))).not.toContain(f.temporary);
  expect(await readdir(f.workspace)).toEqual(["brief.txt"]);
  expect(await readFile(path,"utf8")).toBe("一份剧本");
  await rename(path,path+".bak");
  const restarted = new NativeCreationFileReferences(f.service.options);
  const result=await restarted.materialize(id,ref);
  expect(result.text?.content).toBe("一份剧本");
  expect(await f.service.materialize(id,ref)).toEqual(result);
  await expect(restarted.materialize(`task_session_${"b".repeat(26)}`,ref)).rejects.toThrow();
  expect((await readdir(join(f.root,"creation-file-captures-v1"))).filter(n=>n.endsWith(".attachment"))).toHaveLength(0);
});

it("local intake authenticates media snapshots and rejects stale, forged or revoked selections", async () => {
  const f = await fixture();
  const path = join(f.temporary,"visual.png");
  await writeFile(path,PNG);
  const capture=()=>f.service.captureLocal({scope,absolute_path:path,task_session_id:id});
  const first=await capture();
  expect((await f.service.materialize(id,first)).media?.artifact.digest).toBe(first.digest);
  const second=await capture();
  const snapshot=join(f.root,"creation-file-captures-v1",second.id+".attachment");
  await writeFile(snapshot,Buffer.from(PNG).fill(0,43,47));
  await expect(f.service.materialize(id,second)).rejects.toThrow();
  const third=await capture();
  const grant=await f.authority.viewGrant(id);
  await f.authority.updateGrant(id,grant.revision,[],false,true);
  await expect(f.service.materialize(id,third)).rejects.toThrow();
});

it("local intake streams an external MP4 larger than the inline resource limit after its source moves", async () => {
  const f=await fixture();
  const video=Buffer.alloc(16*1024*1024+1);
  video.write("ftypisom",4,"ascii");
  const path=join(f.temporary,"shot.mp4");
  await writeFile(path,video);
  const ref=await f.service.captureLocal({scope,absolute_path:path,task_session_id:id});
  await rename(path,path+".moved");
  const materialized=await f.service.materialize(id,ref);
  expect(materialized).toMatchObject({
    byte_count:video.length,media_type:"video/mp4",
    resource:{digest:createHash("sha256").update(video).digest("hex")},
    media:{record:{kind:"video",size:video.length}},
  });
  await expect(f.service.materialize(id,ref)).resolves.toEqual(materialized);
},60_000);

it("local intake rejects external directories, symlinks and invalid content without exposing native paths", async () => {
  const f = await fixture();
  const local=(absolute_path:string)=>f.service.captureLocal({scope,absolute_path});
  await expect(local("relative.md")).rejects.toThrow("attachment_unreadable");
  await expect(local(f.temporary)).rejects.toThrow("attachment_external_directory");
  const path = join(f.temporary,"other.txt");
  await symlink(join(f.workspace,"brief.txt"),path);
  await expect(local(path)).rejects.toThrow("attachment_unreadable");
  for(const file of [join(f.root,"private.txt"),join(f.temporary,".secret.txt")]){
    await writeFile(file,"private");
    await expect(local(file)).rejects.toThrow("attachment_unreadable");
  }
  for(const [name,mb] of [["a.wav",16],["b.mp4",200],["c.png",30],["d.pdf",20]] as const){
    const file=join(f.temporary,name);
    await writeFile(file,"");
    await truncate(file,mb*1024*1024+1);
    await expect(local(file)).rejects.toThrow("attachment_too_large");
  }
  for(const [name,bytes,reason] of [
    ["payload.exe",Buffer.from("hello"),"attachment_unsupported"],
    ["bad.png",Buffer.from("wrong signature"),"attachment_unreadable"],
    ["binary.txt",Buffer.from([0,1,2]),"attachment_unreadable"],
    ["large.md",Buffer.alloc(262145,65),"attachment_too_large"],
  ] as const){
    const file=join(f.temporary,name);
    await writeFile(file,bytes);
    await expect(local(file)).rejects.toThrow(reason);
  }
});

it("local intake does not reclassify another registered project's files as external",async()=>{
  const f=await fixture();
  const folder=join(f.temporary,"another-project"),project_id=`project_${"b".repeat(26)}`;
  await mkdir(folder);
  const file=join(folder,"brief.md");
  await writeFile(file,"private");
  const now = new Date().toISOString();
  f.registered.push({schema_version:1,project_id,root_path:folder,root_identity:await f.files.registerRoot(folder),
    display_name:"Another project",revision:1,created_at:now,updated_at:now});
  await expect(f.service.captureLocal({scope,absolute_path:file})).rejects.toThrow("attachment_unreadable");
  const project = {kind:"project" as const,project_id};
  await expect(f.service.captureLocal({scope:project,absolute_path:join(f.workspace,"brief.txt")})).rejects.toThrow("attachment_unreadable");
  await expect(f.service.captureLocal({scope:project,absolute_path:file,task_session_id:id})).rejects.toThrow("attachment_unreadable");
  const ref=await f.service.captureLocal({scope:project,absolute_path:file});
  expect(ref.scope).toEqual(project);
  await expect(f.service.materialize(id,ref)).rejects.toThrow("file_reference_access_denied");
});

it("local intake expires abandoned drafts but keeps referenced snapshots until first materialization",async()=>{
  const f=await fixture();
  const path=join(f.temporary,"draft.md");
  await writeFile(path,"音效备注");
  const capture=()=>f.service.captureLocal({scope,absolute_path:path,task_session_id:id});
  const orphan=await capture(), saved=await capture();
  const current=(await f.metadata.get(id))!;
  await f.metadata.save(taskSessionSchema.parse({...current,revision:current.revision+1,agent_composition:{...current.agent_composition,file_references:[saved]}}),current.revision);
  const folder=join(f.root,"creation-file-captures-v1");
  for(const ref of [orphan,saved])await utimes(join(folder,ref.id+".attachment"),1,1);
  await new NativeCreationFileReferences(f.service.options).captureLocal({scope,absolute_path:path});
  expect(await readdir(folder)).not.toContain(orphan.id+".attachment");
  expect((await f.service.materialize(id,saved)).text?.content).toBe("音效备注");
});

it("local intake reuses bounded document extraction for workspace PDF and external DOCX",async({onTestFinished})=>{
  const runtime=await realpath(await mkdtemp(join(tmpdir(),"onepix-local-doc-runtime-")));
  onTestFinished(()=>rm(runtime,{recursive:true,force:true}));
  await buildDocumentRuntime(runtime);
  const f=await fixture(undefined,undefined,false,false,false,undefined,runtime);
  const path=join(f.workspace,"story.pdf"), word=join(f.temporary,"notes.docx");
  await writeFile(path,textPdf());
  await writeFile(word,await docx());
  const local=(absolute_path:string)=>f.service.captureLocal({scope,absolute_path});
  const pdf=await local(path), doc=await local(word);
  expect((await f.service.materialize(id,pdf)).text?.content).toContain("onePix local document");
  expect((await f.service.materialize(id,doc)).text?.content).toContain("onePix document source");
  await writeFile(path,textPdf(true));
  await expect(local(path)).rejects.toThrow("attachment_document_failed");
},120_000);
