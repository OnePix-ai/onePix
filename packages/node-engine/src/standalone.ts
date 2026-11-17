import {ManagedAssetStorage} from "./internal/shared/managed-asset-storage.js";
import {NativeCreationFileReferences} from "./internal/main/creation-file-references.js";
import {NativeSourceClient} from "./internal/native-fs-guard/source-client.js";
import {initializeNativeGlobalWorkspace} from "@onepix/persistence";
import {randomUUID,createHash} from "node:crypto";
import {dirname,isAbsolute,normalize} from "node:path";
import {z} from "zod";
import {creationCliSchemas,type CreationCliHost,type CreationCliRequest} from "@onepix/agent-execution";
import {creationCliStatus} from "./cli-status.js";
import type {TaskSessionDetailViewV1} from "@onepix/contracts";
import {FileDocumentStore,FilePlanningAttachmentStore,FileTaskSessionStore,FileWorkspaceOperationStore,type DocumentCreationReceipt} from "@onepix/persistence";
import {CreationResourceSourceReader} from "@onepix/library-management";
import {canonicalCreationValue,unwrapResource} from "@onepix/application";
import {createProviderConfigSnapshot} from "@onepix/provider-adapters";
import {createNodeCreationHost} from "./host.js";
import {parse as parseWithoutDuplicateKeys} from "json-dup-key-validator";
export {readCredentialDescriptor} from "./credentials.js";
import {EphemeralCredentials} from "./credentials.js";
import {StandaloneRenderHost} from "./render.js";
import {prepareOnePixUserDataLayout} from "./internal/main/onepix-user-data-bootstrap.js";
import {createAtomicFileAdapter} from "./internal/main/atomic-file-adapter.js";
import {PersistentProviderSettingsService} from "./internal/main/provider-settings-service.js";
import {ProjectFileService,ProjectFileServiceError} from "./internal/main/project-file-service.js";
import {ProjectPreviewProtocol} from "./internal/main/project-preview-protocol.js";
import {ProjectService} from "./internal/main/project-service.js";
import {ingestProjectAgentDocument} from "./internal/main/project-agent-ingestion.js";
import {WorkspaceAuthority} from "./internal/main/workspace-authority.js";
import {WorkspaceHost} from "./internal/main/workspace-host.js";
import {NativeWorkspaceClient} from "./internal/native-fs-guard/workspace-client.js";
import {NativeFsGuardResolver} from "./internal/native-fs-guard/resolver.js";
import {NativeFsGuardClient} from "./internal/native-fs-guard/client.js";
import {nativeFsGuardTarget} from "./internal/native-fs-guard/startup.js";
import {NativeProjectMutationLease} from "./internal/main/project-mutation-lease.js";
import {createRenderContentReader} from "./internal/main/render-content-reader.js";
import {AgentDocumentImportService,AgentDocumentGrantReader} from "./internal/main/agent-document-import-service.js";
import {resolvePlanningWorkspace} from "./internal/main/planning-workspace-resolution.js";
const absolute=z.string().min(1).max(4096).refine(value=>isAbsolute(value)&&normalize(value)===value&&!value.includes("\0"));
export const standaloneInstallationSchema=z.object({schema_version:z.literal(1),onePixRoot:absolute.refine(value=>value.endsWith("/.onepix")||value.endsWith("\\.onepix")),resourcesRoot:absolute,nativeFsGuardResourcesRoot:absolute,repositoryRoot:absolute,documentRuntimeRoot:absolute,executionMode:z.enum(["development","packaged"]),render:z.object({executablePath:absolute,assetsRoot:absolute}).strict().optional()}).strict();
export function parseStandaloneInstallation(text:string){return standaloneInstallationSchema.parse(parseWithoutDuplicateKeys(text,false));}
export type StandaloneInstallation=z.infer<typeof standaloneInstallationSchema>;
const id=(prefix:string)=>`${prefix}_${randomUUID().replaceAll("-","").slice(0,26)}`;
const unavailable=()=>Object.assign(Error("host_unavailable"),{code:"HOST_UNAVAILABLE"});
const refuse=async():Promise<never>=>{throw unavailable();};
/** Supplies platform adapters to the same current Node assembly used by Desktop. */
export async function createStandaloneCreationHost(raw:unknown,options:{credentials?:EphemeralCredentials}={}):Promise<CreationCliHost & {close():Promise<void>}>{
 const installation=standaloneInstallationSchema.parse(raw);
 const layout=await prepareOnePixUserDataLayout(dirname(installation.onePixRoot));
 if(layout.root!==installation.onePixRoot)throw unavailable();
 let renderer:StandaloneRenderHost|undefined,files:ProjectFileService|undefined;
 const credentials=options.credentials;
 const host=await createNodeCreationHost({installation,availableResearch:false,events:{postMessage(){}},async adapters(context){
  const {FsProjectRepository}=await import("@onepix/persistence");
  const projects=new FsProjectRepository(layout.projectsRoot),documents=new FileDocumentStore(layout.agentRoot);
  const resolver=new NativeFsGuardResolver({executionMode:installation.executionMode,platform:process.platform,resourcesRoot:installation.nativeFsGuardResourcesRoot,target:nativeFsGuardTarget(process.platform,process.arch)});
  const nativeSource=new NativeSourceClient(resolver);
  const globalRootIdentity=await initializeNativeGlobalWorkspace(layout.agentRoot,layout.workspaceRoot,expected=>nativeSource.root(layout.workspaceRoot,expected),process.platform==="darwin"?{fingerprint:expected=>nativeSource.rootContinuity(layout.workspaceRoot,expected)}:undefined);
  const preview=new ProjectPreviewProtocol({nativeSource,globalRootIdentity,clock:context.clock,globalWorkspaceRoot:layout.workspaceRoot,nextPreviewId:()=>id("project_preview"),projects});
  files=new ProjectFileService({nativeSource,globalRootIdentity,agentDocuments:{deleteIfOwned:receipt=>documents.deleteIfOwned(receipt as DocumentCreationReceipt),ingest:input=>ingestProjectAgentDocument(documents,input)},globalWorkspaceRoot:layout.workspaceRoot,privateAppRoot:layout.root,previewProtocol:preview,projects,resources:context.taskResourceStore,shell:{openPath:refuse}});
  const projectFiles = files;
  const assetStorage = new ManagedAssetStorage({
   root: layout.agentRoot, tasksRoot: layout.tasksRoot, source: nativeSource, artifacts: context.artifactStore,
   async locateLegacy(publication) {
    try {
     const {canonical,root_identity,revision} = await projectFiles.workspaceRoot(publication.version.scope);
     return {path:canonical,identity:root_identity,revision};
    } catch (error) {
     if (error instanceof ProjectFileServiceError) throw Error("asset_root_unbound", {cause:error});
     throw error;
    }
   },
  });
  await assetStorage.migrateRetained(new AbortController().signal).catch(() => undefined);
  const native=new NativeWorkspaceClient({leaseRoot:layout.projectLeasesRoot,resolver});
  const authority=new WorkspaceAuthority({root:layout.agentRoot,tasksRoot:layout.tasksRoot,files,assetStorage,now:Date.now,observeOriginalMutations:(requests,trash,signal)=>workspace.observeOriginalMutations(requests,trash,signal),observeOriginalTrialSetup:(request,signal)=>workspace.observeOriginalTrialSetup(request,signal),readOriginalTrialSetup:(request,signal)=>workspace.readOriginalTrialSetup(request,signal),lookupOriginalMutation:(request,signal)=>workspace.lookup(request,signal),readOriginalMutationBinding:(request,signal)=>workspace.readOriginalMutationBinding(request,signal)});
  const fileReferences=new NativeCreationFileReferences({root:layout.agentRoot,tasksRoot:layout.tasksRoot,files,authority,resources:context.taskResourceStore,artifacts:context.artifactStore});
  const workspace:WorkspaceHost=new WorkspaceHost({authenticate:(request,phase,signal)=>authority.authenticate(request,phase,signal),evidence:new FileWorkspaceOperationStore(layout.agentRoot),files,native,resources:context.taskResourceStore,now:Date.now});
  if(installation.render)renderer=new StandaloneRenderHost({...installation.render,templateLoader:context.bundleLoader,content:createRenderContentReader({artifacts:context.artifactStore,resources:context.taskResourceStore})});
  return {render:renderer??{render:refuse},credentials:credentials??{resolve:refuse},workspace:{assetAdmission:(request,signal)=>authority.assetAdmission(request,signal),assetDirectoryAdmission:(request,signal)=>authority.assetDirectoryAdmission(request,signal),fileReference:(request,signal)=>fileReferences.materialize(request.session_id,request.reference,signal),describe:session=>authority.describe(session),skillGrant:session=>authority.skillGrant(session),execute:(request,signal)=>workspace.execute(request,signal),lookup:(request,signal)=>workspace.lookup(request,signal),sourceRefresh:(request,signal)=>authority.sourceRefresh(request,signal),sourceAdmission:(request,signal)=>authority.sourceAdmission(request,signal)},browser:{open:refuse,read:refuse,find:refuse,follow:refuse,close:refuse,creator:refuse},search:{search:refuse,searchAdmitted:refuse,available:async()=>[]}};
 }});
 const settings=await PersistentProviderSettingsService.create({createSnapshot:createProviderConfigSnapshot,credentials:credentials??{configured:async()=>false},file:createAtomicFileAdapter(layout.configRoot,"providers.json",{previous:{fileName:"providers.json.previous",root:layout.backupsRoot}}),nextPreparedSettingsId:()=>`prepared_provider_settings_${randomUUID()}`,nextProfileId:()=>id("provider_profile")});
 await host.providerHost.applyStartupSnapshot(settings.current());
 const planningTaskMetadata=new FileTaskSessionStore(layout.agentRoot);
 const importer=new AgentDocumentImportService({documents:new FileDocumentStore(layout.agentRoot),attachments:new FilePlanningAttachmentStore(layout.agentRoot),nextDocumentId:()=>`agent-document-${randomUUID().replaceAll("-","")}`,nextOwner:()=>({owner_id:`planning_${randomUUID().replaceAll("-","")}`,owner_token:`${randomUUID().replaceAll("-","")}${randomUUID().replaceAll("-","")}`}),now:()=>new Date().toISOString(),resolveWorkspace:(request,signal)=>resolvePlanningWorkspace({globalWorkspaceRoot:layout.workspaceRoot,projects:host.projectRepository,tasks:planningTaskMetadata},request,signal),reader:new AgentDocumentGrantReader({dialog:{showOpenDialog:refuse},nextGrantId:()=>`agent_grant_${randomUUID().replaceAll("-","")}`,now:Date.now})});
 await host.runtimeOptions.agentService.initialize();
 await host.taskSessionService.initialize();
 const service=host.taskSessionService;
 const projectService=(path?:string)=>new ProjectService({clock:host.clock,files:files!,projects:host.projectRepository,workspaces:host.taskWorkspaceStore,mutationLease:new NativeProjectMutationLease(new NativeFsGuardClient({executionMode:installation.executionMode,leaseRoot:layout.projectLeasesRoot,resourcesRoot:installation.nativeFsGuardResourcesRoot,target:nativeFsGuardTarget(process.platform,process.arch)})),nextProjectId:()=>id("project"),nextSelectionId:()=>id("project_selection"),picker:{showOpenDialog:async()=>{if(!path)throw unavailable();return{canceled:false,filePaths:[path]};}}});

 return {
  async execute(command:CreationCliRequest,sourceSignal?:AbortSignal){
   sourceSignal?.throwIfAborted();
   // Observation never becomes authority to cancel an accepted command.
   const signal=new AbortController().signal;
   const done=async(value:TaskSessionDetailViewV1)=>{await host.settleOwnedWork();const current=await service.get({schema_version:1,task_session_id:value.task_session_id},signal);const attempt=current.agent_attempt_ids?.at(-1);const planning=attempt?await host.runtimeOptions.agentService.getForTask(attempt):undefined;return{status:creationCliStatus(current,planning),value:current};};
   switch(command.command){
    case "capabilities":{
     const renderAvailable=renderer?await renderer.available():false;
     const items=Object.keys(creationCliSchemas).map(name=>({id:name,version:"1.0.0",availability:"ready"}));
     const ports=[{id:"host.render",version:"1.0.0",availability:renderAvailable?"ready":"unavailable"},{id:"host.credentials",version:"1.0.0",availability:credentials?"ready":"unavailable"},{id:"host.browser-research",version:"1.0.0",availability:"unavailable"},{id:"host.external-search",version:"1.0.0",availability:"unavailable"}];
     const catalog=[...items,...ports],digest=createHash("sha256").update(JSON.stringify(catalog)).digest("hex");
     let offset=0;if(command.input.cursor){const match=new RegExp(`^${digest}:([0-9]+)$`).exec(command.input.cursor);if(!match)throw Object.assign(Error("catalog_changed"),{code:"REVISION_CONFLICT"});offset=Number(match[1]);if(!Number.isSafeInteger(offset)||offset>catalog.length)throw Error("catalog_cursor_invalid");}
     const next=offset+command.input.limit;return {status:"ready",value:{items:catalog.slice(offset,next),catalog_digest:digest,...(next<catalog.length?{next_cursor:`${digest}:${next}`}:{})}};
    }
    case "inspect":return done(await service.get(command.input,signal));
    case "register-root":{
     const project=projectService(absolute.parse(command.input.path));
     const selected=await project.pickFolder();if(!selected)throw unavailable();return{status:"ready",value:await project.create(selected.selection_id,command.input.display_name)};
    }
    case "resources":case "resource-read":case "resource-resolve":{
     const scope=await host.taskResources.dependencies.resolve(command.input.target),sources=await host.creationResourceAccess.sources();
     const context={actor:"user" as const,task_scope:scope,allow_global:true as const,operation_id:`resource_operation_${randomUUID().replaceAll("-","")}`,timestamp:new Date().toISOString()};
     if(command.command==="resources")return{status:"ready",value:unwrapResource(await sources.catalog.list(context,{scope,kinds:[command.input.kind],query:"",lifecycle:"live",defaults_only:false,limit:64,...(command.input.cursor?{cursor:command.input.cursor}:{})}))};
     if(command.command==="resource-read")return{status:"ready",value:unwrapResource(await new CreationResourceSourceReader({toolkit:sources.toolkit,bytesDigest:sources.bytesDigest}).read(context,command.input.page))};
     const {describeSelectedResource}=await import("./internal/utility/resources/task-selection.js");return{status:"ready",value:await describeSelectedResource(sources,context,command.input.ref)};
    }
    case "create":return done(command.input.kind==="agent"?await service.createAgent(command.input.request,signal):await service.createManual(command.input.request,signal));
    case "start":{
     const {task_id,input,workspace,task_session_id}=command.input;
     if(task_session_id){const session=await service.get({schema_version:1,task_session_id},signal);if(session.output_policy!==workspace.output_policy||session.project_id!==workspace.project_id)throw Object.assign(Error("workspace_conflict"),{code:"REVISION_CONFLICT"});}
     await host.creationEntry.start(task_id,input,task_session_id,{signal,prepare:()=>projectService().createTaskWorkspaces([task_id],workspace)});
     const admission=await host.creationEntry.originalAdmission(task_id);if(!admission)throw Error("creation_original_operation_unavailable");
     return done(await service.get({schema_version:1,task_session_id:admission.task_session_id},signal));
    }
    case "generate":{
     const task=await service.get({schema_version:1,task_session_id:command.input.task_session_id},signal);
     const admitted=await importer.admitTaskGenerateRequest({generate:command.input,workspace:{display_title:task.display_title,output_policy:task.output_policy,...(task.project_id?{project_id:task.project_id}:{})}},signal);
     return done(await service.generate({...command.input,host_selection:admitted},signal));
    }
    case "approve":{
     const task=await service.get({schema_version:1,task_session_id:command.input.request.task_session_id},signal);
     if(task.plan?.plan_id!==command.input.expected_plan_id||task.plan?.bundle_digest!==command.input.expected_bundle_digest)throw Object.assign(Error("plan_conflict"),{code:"REVISION_CONFLICT"});
     return done(await service.approve(command.input.request,signal));
    }
    case "feedback":return done(await service.send(command.input,signal));
    case "continue":return done(await service.creationContinue(command.input,signal));
    case "edit":return done(await service.creationEdit(command.input,signal));
    case "undo":return done(await service.creationUndo(command.input,signal));
    case "redo":return done(await service.creationRedo(command.input,signal));
    case "confirm-review":return done(await service.creationConfirmReview(command.input,signal));
    case "select-policy":return done(await service.creationPolicy(command.input,signal));
    case "cancel":return done(await service.cancel(command.input,signal));
    case "export":{
     const state=await host.creationEntry.sessions.get(command.input.task_session_id),ref=command.input.artifact;
     if(!state||state.document.revision!==command.input.document_revision||!state.document.artifacts.some(value=>canonicalCreationValue(value.content)===canonicalCreationValue(ref)))throw Object.assign(Error("artifact_conflict"),{code:"REVISION_CONFLICT"});
     const records=(await host.artifactStore.list(ref.task_id)).filter(value=>value.sha256===ref.digest);if(records.length!==1)throw Error("artifact_unavailable");
     await host.publishOutput(ref.task_id,signal,async()=>{const current=await host.creationEntry.sessions.get(command.input.task_session_id);if(!current||current.document.revision!==command.input.document_revision||!current.document.artifacts.some(value=>canonicalCreationValue(value.content)===canonicalCreationValue(ref)))throw Object.assign(Error("artifact_conflict"),{code:"REVISION_CONFLICT"});});
     const receipt=await host.projectOutputIntentStore.load(ref.task_id);if(receipt?.state!=="committed")throw Error("export_not_committed");
     return{status:"completed",value:{artifact:ref,byte_count:records[0]!.size,sha256:ref.digest,output_path:`onepix-output/${receipt.output_owner_task_id}/media/${ref.task_id}/${records[0]!.path}`}};
    }
   }
  },
  async close(){await host.close();host.taskResources.dispose();await renderer?.close();host.providerHost.dispose();credentials?.dispose();}
 };
}
