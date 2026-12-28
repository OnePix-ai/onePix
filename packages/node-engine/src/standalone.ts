import { desktopSearchBridge, type DesktopSearchPort } from "./desktop-search.js";
export type { DesktopSearchPort } from "./desktop-search.js";
import { readTemporaryVideoHostingEnabled } from "./internal/main/temporary-media-hosting.js";
import {ManagedAssetStorage} from "./internal/shared/managed-asset-storage.js";
import {NativeCreationFileReferences} from "./internal/main/creation-file-references.js";
import {frameCutInputSchema} from "@onepix/application";
import {NativeSourceClient} from "./internal/native-fs-guard/source-client.js";
import {FsAgentBatchAdmissionStore, FsTaskResourceUsageStore, initializeNativeGlobalWorkspace} from "@onepix/persistence";
import {conversationTrace} from "@onepix/domain";
import {randomUUID} from "node:crypto";
import {dirname} from "node:path";
import { isCliLibraryRequest, type CreationCliHost, type CreationCliRequest } from "@onepix/agent-execution";
import { executeCliLibrary, libraryTarget } from "./cli-library.js";
import { createCliMaterialFiles } from "./cli-library-files.js";
import { localRunObservation, agentReceipt, journalProgress, checkDirectReplay, directVideoObservation, readCliCloudTasks } from "./cli-recovery.js";
import { measureCliVideo } from "./cli-media.js";
import { cliCapabilities, describeCliHost } from "./cli-capabilities.js";
import {cloudFollowUp,creationCliProgress,creationCliStatus} from "./cli-status.js";
import {canonicalCliStartRequest,createCliProductionPorts} from "./cli-production.js";
import {isEpisodeRequest} from "./cli-episodes.js";
import {createEpisodeHost} from "./cli-episodes-host.js";
import {createCliWorkspace, type CliWorkspaceDependencies} from "./cli-workspace.js";
import {cloudDownloadResultSchema, projectTaskWorkStatus, type TaskSessionDetailViewV1, type TaskSessionGenerateRequestV1} from "@onepix/contracts";
import {FileDocumentStore,FilePlanningAttachmentStore,FileTaskSessionStore,FileWorkspaceOperationStore,type DocumentCreationReceipt} from "@onepix/persistence";
import {CreationResourceSourceReader} from "@onepix/library-management";
import {unwrapResource} from "@onepix/application";
import {createProviderConfigSnapshot} from "@onepix/provider-adapters";
import {createNodeCreationHost} from "./host.js";
import {absolute,standaloneInstallationSchema} from "./standalone-installation.js";
export {standaloneInstallationSchema,parseStandaloneInstallation,type StandaloneInstallation} from "./standalone-installation.js";
export {readCredentialDescriptor} from "./credentials.js";
import {createStoredProviderCredentials,type EphemeralCredentials} from "./credentials.js";
import {StandaloneRenderHost} from "./render.js";
export {StandaloneRenderHost} from "./render.js";
import {prepareOnePixUserDataLayout} from "./internal/main/onepix-user-data-bootstrap.js";
import {createAtomicFileAdapter} from "./internal/main/atomic-file-adapter.js";
import type {SafeStorageAdapter} from "./internal/main/credential-service.js";
import {PersistentProviderSettingsService} from "./internal/main/provider-settings-service.js";
import {ProjectFileService} from "./internal/main/project-file-service.js";
import {ProjectPreviewProtocol} from "./internal/main/project-preview-protocol.js";
import {ProjectService} from "./internal/main/project-service.js";
import {ingestProjectAgentDocument} from "./internal/main/project-agent-ingestion.js";
import {WorkspaceAuthority} from "./internal/main/workspace-authority.js";
import {WorkspaceHost} from "./internal/main/workspace-host.js";
import { executeWorkspaceCommand } from "./internal/shared/workspace-bridge.js";
import {NativeWorkspaceClient} from "./internal/native-fs-guard/workspace-client.js";
import {NativeFsGuardResolver} from "./internal/native-fs-guard/resolver.js";
import {NativeFsGuardClient} from "./internal/native-fs-guard/client.js";
import {nativeFsGuardTarget} from "./internal/native-fs-guard/startup.js";
import {NativeProjectMutationLease} from "./internal/main/project-mutation-lease.js";
import {createRenderContentReader} from "./internal/main/render-content-reader.js";
import {AgentDocumentImportService,AgentDocumentGrantReader} from "./internal/main/agent-document-import-service.js";
import {resolvePlanningWorkspace} from "./internal/main/planning-workspace-resolution.js";
import type {VerifiedContentPort,VerifiedTemplateBundleLoader} from "./internal/main/protocols/index.js";

export async function completeStandaloneCreationAction(
  readSettled: () => Promise<TaskSessionDetailViewV1>,
  startPlan: (request: TaskSessionGenerateRequestV1, detail: TaskSessionDetailViewV1) => Promise<unknown>,
  userEventId: string,
): Promise<TaskSessionDetailViewV1> {
  const detail = await readSettled();
  const ready = detail.creation_planning_ready;
  if (ready?.user_event_id !== userEventId) return detail;
  await startPlan(ready.request, detail);
  return readSettled();
}
const id=(prefix:string)=>`${prefix}_${randomUUID().replaceAll("-","").slice(0,26)}`;
const unavailable=()=>Object.assign(Error("host_unavailable"),{code:"HOST_UNAVAILABLE"});
const refuse=async():Promise<never>=>{throw unavailable();};
export interface StandaloneRenderDependencies {
  readonly documentRuntimeRoot: string;
  readonly templateLoader: VerifiedTemplateBundleLoader;
  readonly content: VerifiedContentPort;
}

export type StandaloneRenderPort = Pick<StandaloneRenderHost, "available" | "render" | "close">;

export interface StandaloneCreationHostOptions {
  readonly startupSignal?: AbortSignal;
  readonly credentials?: EphemeralCredentials;
  readonly desktopBrowser?: NonNullable<CliWorkspaceDependencies["desktopBrowser"]>;
  readonly desktopCredentialStorage?: (onePixRoot: string, configRoot: string) => Promise<SafeStorageAdapter | undefined>;
  readonly desktopSearch?: (onePixRoot:string, configRoot:string, agentRoot:string, backupsRoot:string) => Promise<DesktopSearchPort | undefined>;
  readonly createRenderHost?: (dependencies: StandaloneRenderDependencies) => Promise<StandaloneRenderPort>;
}

/** Supplies platform adapters to the same current Node assembly used by Desktop. */
export async function createStandaloneCreationHost(raw:unknown,options:StandaloneCreationHostOptions={}):Promise<CreationCliHost & {close():Promise<void>; readAgentReceipt?:(session:string,operation?:string)=>ReturnType<typeof agentReceipt>}>{
 const { startupSignal } = options;
 startupSignal?.throwIfAborted();
 const installation=standaloneInstallationSchema.parse(raw);
 const layout=await prepareOnePixUserDataLayout(dirname(installation.onePixRoot));
 startupSignal?.throwIfAborted();
 if(layout.root!==installation.onePixRoot)throw unavailable();
 let renderer:StandaloneRenderPort|undefined,files:ProjectFileService|undefined;
 let fileReferences:NativeCreationFileReferences|undefined;
 let materialFiles:ReturnType<typeof createCliMaterialFiles>|undefined;
 const desktopStorage = options.credentials === undefined
  ? await options.desktopCredentialStorage?.(layout.root, layout.configRoot)
  : undefined;
 startupSignal?.throwIfAborted();
 const credentials = options.credentials ?? (
  desktopStorage === undefined ? undefined : createStoredProviderCredentials(layout.configRoot, desktopStorage)
 );
 const diagnostics=describeCliHost(installation.executionMode, !!options.desktopCredentialStorage,
   options.credentials ? "descriptor" : desktopStorage ? "desktop" : "unavailable");
 const searchPort = desktopStorage && !options.credentials
   ? await options.desktopSearch?.(layout.root, layout.configRoot, layout.agentRoot, layout.backupsRoot)
   : undefined;
 const host=await createNodeCreationHost({installation,availableResearch:searchPort ? "web" : false,deferPackagedKnowledge:true,events:{postMessage(){}},...(startupSignal ? { startupSignal } : {}),async adapters(context){
  const {FsProjectRepository}=await import("@onepix/persistence");
  const projects=new FsProjectRepository(layout.projectsRoot),documents=new FileDocumentStore(layout.agentRoot);
  const resolver=new NativeFsGuardResolver({executionMode:installation.executionMode,platform:process.platform,resourcesRoot:installation.nativeFsGuardResourcesRoot,target:nativeFsGuardTarget(process.platform,process.arch)});
  const nativeSource=new NativeSourceClient(resolver);
  // Complete the native enrollment before honoring cancellation. An empty
  // enrollment namespace is an unknown outcome and cannot be claimed again.
  startupSignal?.throwIfAborted();
  const globalRootIdentity=await initializeNativeGlobalWorkspace(layout.agentRoot,layout.workspaceRoot,expected=>nativeSource.root(layout.workspaceRoot,expected),process.platform==="darwin"?{fingerprint:expected=>nativeSource.rootContinuity(layout.workspaceRoot,expected)}:undefined);
  startupSignal?.throwIfAborted();
  const preview=new ProjectPreviewProtocol({nativeSource,globalRootIdentity,clock:context.clock,globalWorkspaceRoot:layout.workspaceRoot,nextPreviewId:()=>id("project_preview"),projects});
  files=new ProjectFileService({documentRuntimeRoot:installation.documentRuntimeRoot,nativeSource,globalRootIdentity,agentDocuments:{deleteIfOwned:receipt=>documents.deleteIfOwned(receipt as DocumentCreationReceipt),ingest:input=>ingestProjectAgentDocument(documents,input)},globalWorkspaceRoot:layout.workspaceRoot,privateAppRoot:layout.root,previewProtocol:preview,projects,resources:context.taskResourceStore,shell:{openPath:refuse}});
  const assetStorage = new ManagedAssetStorage({root:layout.agentRoot,tasksRoot:layout.tasksRoot,source:nativeSource});
  materialFiles = createCliMaterialFiles({
   root:layout.agentRoot,artifacts:context.artifactStore,native:nativeSource,storage:assetStorage,clock:context.clock,
   async authorizeScope(scope):Promise<void> {
    const access = host.taskResources.dependencies;
    await (access.resolveMaterial ?? access.resolve)(libraryTarget(scope));
   },
  });
  const native=new NativeWorkspaceClient({leaseRoot:layout.projectLeasesRoot,resolver});
  const authority=new WorkspaceAuthority({root:layout.agentRoot,tasksRoot:layout.tasksRoot,files,assetStorage,now:Date.now,observeOriginalMutations:(requests,trash,signal)=>workspace.observeOriginalMutations(requests,trash,signal),observeOriginalTrialSetup:(request,signal)=>workspace.observeOriginalTrialSetup(request,signal),readOriginalTrialSetup:(request,signal)=>workspace.readOriginalTrialSetup(request,signal),lookupOriginalMutation:(request,signal)=>workspace.lookup(request,signal),readOriginalMutationBinding:(request,signal)=>workspace.readOriginalMutationBinding(request,signal)});
  const references=new NativeCreationFileReferences({root:layout.agentRoot,tasksRoot:layout.tasksRoot,files,authority,resources:context.taskResourceStore,artifacts:context.artifactStore});
  fileReferences = references;
  const workspace:WorkspaceHost=new WorkspaceHost({authenticate:(request,phase,signal)=>authority.authenticate(request,phase,signal),evidence:new FileWorkspaceOperationStore(layout.agentRoot),files,native,resources:context.taskResourceStore,now:Date.now});
  {
   const render = {
    documentRuntimeRoot:installation.documentRuntimeRoot,
    templateLoader:context.bundleLoader,
    content:createRenderContentReader({artifacts:context.artifactStore,resources:context.taskResourceStore}),
   };
   renderer = options.createRenderHost ? await options.createRenderHost(render) : new StandaloneRenderHost(render);
  }
  return {render:renderer??{render:refuse},credentials:credentials??{resolve:refuse},workspace:{assetAdmission:(request,signal)=>authority.assetAdmission(request,signal),assetDirectoryAdmission:(request,signal)=>authority.assetDirectoryAdmission(request,signal),fileReference:(request,signal)=>references.materialize(request.session_id,request.reference,signal),describe:session=>authority.describe(session),skillGrant:session=>authority.skillGrant(session),execute:(request,signal)=>executeWorkspaceCommand(request.command,()=>workspace.execute(request,signal)),lookup:(request,signal)=>workspace.lookup(request,signal),sourceRefresh:(request,signal)=>authority.sourceRefresh(request,signal),sourceAdmission:(request,signal)=>authority.sourceAdmission(request,signal)},browser:{open:refuse,read:refuse,find:refuse,follow:refuse,close:refuse,creator:searchPort ? desktopSearchBridge(searchPort).creator : refuse},search:{search:refuse,searchAdmitted:refuse,available:async()=>[]}};
 }}).catch(async error => {
  await renderer?.close();
  throw error;
 });
 const closeHost = async () => {
  const errors:unknown[]=[];
  try { await host.close(); } catch(error){errors.push(error);}
  try { host.taskResources.dispose(); } catch {errors.push(Error("resource_close_failed"));}
  try { await renderer?.close(); } catch {errors.push(Error("renderer_close_failed"));}
  try { host.providerHost.dispose(); } catch {errors.push(Error("provider_close_failed"));}
  if(errors.length)throw new AggregateError(errors,"node_host_drain_failed");
 };
 try {
  startupSignal?.throwIfAborted();
  const settings=await PersistentProviderSettingsService.create({createSnapshot:createProviderConfigSnapshot,credentials:credentials??{configured:async()=>false},file:createAtomicFileAdapter(layout.configRoot,"providers.json",{previous:{fileName:"providers.json.previous",root:layout.backupsRoot}}),nextPreparedSettingsId:()=>`prepared_provider_settings_${randomUUID()}`,nextProfileId:()=>id("provider_profile")});
  startupSignal?.throwIfAborted();
  await host.providerHost.applyStartupSnapshot(settings.current());
  startupSignal?.throwIfAborted();
  await host.runtimeOptions.agentService.initialize();
  startupSignal?.throwIfAborted();
  await host.taskSessionService.initialize({resumeSeriesMessages:false});
  startupSignal?.throwIfAborted();
 } catch (error) {
  await closeHost();
  throw error;
 }
 const planningTaskMetadata=new FileTaskSessionStore(layout.agentRoot);
 const importer=new AgentDocumentImportService({documents:new FileDocumentStore(layout.agentRoot),attachments:new FilePlanningAttachmentStore(layout.agentRoot),nextDocumentId:()=>`agent-document-${randomUUID().replaceAll("-","")}`,nextOwner:()=>({owner_id:`planning_${randomUUID().replaceAll("-","")}`,owner_token:`${randomUUID().replaceAll("-","")}${randomUUID().replaceAll("-","")}`}),now:()=>new Date().toISOString(),resolveWorkspace:(request,signal)=>resolvePlanningWorkspace({globalWorkspaceRoot:layout.workspaceRoot,projects:host.projectRepository,tasks:planningTaskMetadata},request,signal),reader:new AgentDocumentGrantReader({dialog:{showOpenDialog:refuse},nextGrantId:()=>`agent_grant_${randomUUID().replaceAll("-","")}`,now:Date.now})});
 const service=host.taskSessionService;
 const projectService=(path?:string)=>new ProjectService({clock:host.clock,files:files!,projects:host.projectRepository,workspaces:host.taskWorkspaceStore,mutationLease:new NativeProjectMutationLease(new NativeFsGuardClient({executionMode:installation.executionMode,leaseRoot:layout.projectLeasesRoot,resourcesRoot:installation.nativeFsGuardResourcesRoot,target:nativeFsGuardTarget(process.platform,process.arch)})),nextProjectId:()=>id("project"),nextSelectionId:()=>id("project_selection"),picker:{showOpenDialog:async()=>{if(!path)throw unavailable();return{canceled:false,filePaths:[path]};}}});
 const episodeStore = new FsAgentBatchAdmissionStore(layout.batchesRoot);
 const isEpisodeBatch = async (id:string) => !!await episodeStore.getEpisodes(id);
 const production = () => createCliProductionPorts({
  isEpisodeBatch,
  host, credentials, canRender: () => renderer?.available() ?? Promise.resolve(false),
 });
 const cliWorkspace = createCliWorkspace({
  ...(options.desktopBrowser ? {desktopBrowser:options.desktopBrowser} : {}),
  isEpisodeBatch,measure:(source,record,signal)=>measureCliVideo(layout.mediaCacheRoot,host.resolveFfmpegRuntime,source,record,signal),temporaryVideoHostingEnabled: () => readTemporaryVideoHostingEnabled(host.layout.configRoot),files:files!,fileReferences:fileReferences!,projectService,host
 });

 return {
  readAgentReceipt:(session,operation)=>agentReceipt(host,session,operation),
  async lookupAdmission(task) {
   return (await host.creationEntry.originalAdmission(task))?.task_session_id;
  },
  async execute(command:CreationCliRequest,sourceSignal?:AbortSignal){
   sourceSignal?.throwIfAborted();
   // Observation never becomes authority to cancel an accepted command.
   const signal=new AbortController().signal;
   if (isCliLibraryRequest(command)) return executeCliLibrary(command.input, host.taskResources, materialFiles!, signal);
   const detailResult = async (value: TaskSessionDetailViewV1) => {
    const attempt = value.agent_attempt_ids?.at(-1);
    const planning = attempt ? await host.runtimeOptions.agentService.getForTask(attempt) : undefined;
    return { status: creationCliStatus(value, planning), value };
   };
   const startPlan = async (request: TaskSessionGenerateRequestV1, task: TaskSessionDetailViewV1) => {
    const admitted=await importer.admitTaskGenerateRequest({generate:request,workspace:{display_title:task.display_title,output_policy:task.output_policy,...(task.project_id?{project_id:task.project_id}:{})}},signal);
    return service.generate({...request,host_selection:admitted},signal);
   };
   const settled = async (taskSessionId: string, planningUserEventId?: string) => {
    const read = async () => {
     await host.settleOwnedWork();
     return service.get({ schema_version: 1, task_session_id: taskSessionId }, signal);
    };
    return detailResult(planningUserEventId ? await completeStandaloneCreationAction(read, startPlan, planningUserEventId) : await read());
   };
   const done = (value: TaskSessionDetailViewV1, planningUserEventId?: string) => settled(value.task_session_id, planningUserEventId);
   const observe = async (command:Extract<CreationCliRequest,{command:"inspect"|"status"}>) => {
     const {input}=command;
     if ("operation_id" in input) {
       const receipt=await agentReceipt(host,input.task_session_id,input.operation_id);
       if (!receipt || !("task_id" in receipt)) {
         const failed=receipt?.blocked_reason && receipt.dispatch_state==="not_dispatched";
         return {status:failed?"failed" as const:"unknown" as const,value:{...input,automatic_retry:false,
           next_action:"inspect",dispatch_state:"unknown",...receipt}};
       }
       const observed=await observeTask({command:"status",input:{schema_version:1,task_id:receipt.task_id}});
       return {...observed,value:{...receipt,...observed.value,operation_id:input.operation_id}};
     }
     return observeTask({...command,input});
   };
   const observeTask = async (command:{command:"inspect"|"status";input:Exclude<Extract<CreationCliRequest,{command:"inspect"|"status"}>["input"],{operation_id:string}>}) => {
     const {input}=command;
     const task="task_id" in input ? input.task_id : undefined;
     const lookup="task_session_id" in input ? input : await (async()=>{
       const {task_id,...page}=input;
       const admission=await host.creationEntry.originalAdmission(task_id);
       if(admission)return {...page,task_session_id:admission.task_session_id};
     })();
     if(!lookup)return {status:"unknown" as const,value:{task_id:task,admission:"unknown",next_action:"reconcile",automatic_retry:false}};
     const {status,value}=await detailResult(await service.get(command.command==="status" ? {...lookup,conversation_page_size:1}:lookup,signal));
     const run=task ? value.runs.find(item=>item.task_id===task) : value.runs.find(item=>item.selected) ?? value.runs.at(-1);
     const usage=command.command==="inspect" && run
       ? await new FsTaskResourceUsageStore(layout.tasksRoot).load(run.task_id).catch(()=>undefined)
       : undefined;
     const inspectDetails=command.command==="inspect" ? {
       ...value,trace:conversationTrace(value,run && usage ? {task_id:run.task_id,usage}:undefined),
     } : undefined;
     const current=!task && value.creation ? await journalProgress(host.creationEntry.journal,value.task_session_id) : undefined;
     if (current?.blocked_reason) {
       const blocked=current.dispatch_state==="unknown"?"unknown" as const:"failed" as const;
       const progress={...creationCliProgress(value,blocked),...current,...(run && {last_run_id:run.task_id})};
       return {status:blocked,value:command.command==="status"?progress:{...inspectDetails,progress}};
     }
     const failure = (status === "failed" || status === "unknown") && run?.status === "failed"
      ? (await host.taskStore.loadRun(run.task_id))?.error?.code
      : undefined;
     const direct=await directVideoObservation(host,value,signal,task);
     // A missing receipt must not hide local status or change the decision to resume a run.
     const cloud_tasks=run ? await readCliCloudTasks(host,run.task_id,signal).catch(()=>undefined) : undefined;
     const work_status=run && projectTaskWorkStatus(run,value,cloud_tasks);
     const local=run ? await localRunObservation(host,run.task_id,value.task_session_id,signal) : undefined;
     const completed=task && local?.publication_status==="completed";
     const outcome=completed ? "completed" as const : status;
     const progress={...creationCliProgress(value,outcome,failure),...current,...(task?{task_id:task}:{}),...direct,
       ...(work_status && {work_status}),
       ...(value.creation_local_edit_available && !cloud_tasks?.length && status==="unknown" &&
          {next_action:"reconcile",cloud_receipt:"unavailable"}),
       ...(run && {task_id:run.task_id,...(cloud_tasks
         ? {cloud_tasks,...cloudFollowUp(run.task_id,cloud_tasks,outcome)}
         : {cloud_tasks_unavailable:true})}),...local,
       ...(completed && {reason:"completed",next_action:run?.selected && run.artifact_available?"export":"artifacts"})};
     return {status:outcome,value:command.command==="status"?progress:{...inspectDetails,progress}};
    };
   const episodes = () => createEpisodeHost(host,layout.batchesRoot,cliWorkspace,production,
     task_id=>observeTask({command:"status",input:{schema_version:1,task_id}}));
   switch(command.command){
    case "voice-input":
      return (await import("./cli-voice.js")).cliVoiceInput(installation, command.input, signal);
    case "capabilities": {
     const catalog = cliCapabilities(command.input, {
       render: renderer ? await renderer.available() : false, credentials: credentials !== undefined,
       search: searchPort ? await searchPort.available().catch(() => false) : false,
       fetch: searchPort ? await searchPort.fetchAvailable().catch(() => false) : false,
     });
     return {...catalog,value:{...catalog.value,host:diagnostics}};
    }
    case "projects": {
     const projects = await projectService().list();
     const search = command.input.search?.normalize("NFKC").toLowerCase();
     return {status:"ready",value:{projects:search === undefined ? projects : projects.filter(
      project => project.display_name.normalize("NFKC").toLowerCase().includes(search),
     )}};
    }
    case "tasks": return {status:"ready",value:await service.list(command.input,sourceSignal ?? signal)};
    case "production-catalog": return production().catalog(command.input,sourceSignal);
    case "preflight": {
     if(isEpisodeRequest(command.input)){
       const result=await episodes().preflight(command.input,sourceSignal??signal);
       return {...result,value:{...result.value,host:diagnostics}};
     }
     const result = await production().preflight(command.input,sourceSignal);
     if(result.status==="ready" && command.input.input.pipeline_id==="creation.compose"){
       const {task_id,workspace,input}=command.input;
       const report=await host.frameCuts.preflight({task_id,workspace,input:input.input},sourceSignal??signal);
       return {status:report.ready?"ready":"failed",value:{...result.value,...report,host:diagnostics}};
     }
     return {...result,value:{...result.value,host:diagnostics}};
    }
    case "files": case "file-preview": case "file-references": case "file-reference": case "artifacts": case "artifact-preview": case "export":
     return cliWorkspace.execute(command, command.command === "file-reference" || command.command === "file-references" || command.command === "export"
      ? signal : sourceSignal ?? signal);
    case "episode-status": return episodes().lookup(command.input,sourceSignal??signal);
    case "inspect": case "status": {
      if (command.command === "inspect" && "history" in command.input && command.input.history) {
        const { history, task_session_id, revision } = await service.get(command.input, sourceSignal ?? signal);
        if (!history) throw Error("task_history_unavailable");
        return { status: "ready", value: { schema_version: 1, task_session_id, revision, history } };
      }
      if (command.command === "inspect" && "task_session_id" in command.input &&
          (command.input.creation_text_comparison || command.input.creation_shots)) {
        const result = await service.get(command.input, sourceSignal ?? signal);
        const field = command.input.creation_shots ? "creation_shots" : "creation_text_comparison";
        if (!result[field]) throw Error("creation_revision_unavailable");
        return { status: "ready", value: { schema_version: 1, task_session_id:result.task_session_id,
          revision:result.revision, [field]:result[field] } };
      }
      if ("task_id" in command.input) {
        const batch = await episodes().status(command.input.task_id,sourceSignal??signal);
        if(batch)return batch;
      }
      return observe(command);
    }
    case "cloud-tasks": {
     const {task_id}=command.input;
     if ("refresh" in command.input) {
       const {cloud_task_key}=command.input;
       const result=cloudDownloadResultSchema.parse(await host.cloudTasks.recover({task_id,cloud_task_key,refresh_only:true},signal));
       if(result.task_id!==task_id || result.cloud_task_key!==cloud_task_key || !result.cloud_task) throw Error("cloud_check_mismatch");
       return {status:result.cloud_task.issue ? "unknown" : "ready",value:{task_id,cloud_tasks:[result.cloud_task],
         ...cloudFollowUp(task_id,[result.cloud_task],"unknown")}};
     }
     const cloud_tasks=await readCliCloudTasks(host,task_id,sourceSignal ?? signal);
     return {status:"ready",value:{task_id,cloud_tasks}};
    }
    case "recover-download": {
     const {schema_version:_,...request}=command.input;
     const active="follow_until_ready" in request ? sourceSignal ?? signal : signal;
     const value=cloudDownloadResultSchema.parse(await host.cloudTasks.recover(request,active));
     if(value.task_id!==request.task_id || ("cloud_task_key" in request && value.cloud_task_key!==request.cloud_task_key)) {
       throw Error("cloud_download_mismatch");
     }
     return {status:value.cloud_task ? "unknown" : "ready",value};
    }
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
    case "create":return command.input.kind==="agent"
     ? done(await service.createAgent(command.input.request,signal), command.input.request.initial_message ? command.input.request.idempotency_key : undefined)
     : done(await service.createManual(command.input.request,signal));
    case "update": {
     const updated = await service.update(command.input, signal);
     if (command.input.archived === undefined) return done(updated);
     // An archive change is complete when the shared service commits it. The
     // production outcome (including a past failure) doesn't describe this write.
     const { task_session_id, revision, archived_at } = updated;
     const archived = archived_at !== undefined;
     if (task_session_id !== command.input.task_session_id || archived !== command.input.archived) {
       throw Object.assign(Error("archive_state_changed"), { code: "REVISION_CONFLICT" });
     }
     return { status: "ready", value: {
       schema_version: 1, task_session_id, revision, archived, ...(archived ? { archived_at } : {}),
     } };
    }
    case "new-intent":return done(await service.creationNewIntent(command.input,signal), command.input.operation_id);
    case "start":{
     if(isEpisodeRequest(command.input))return episodes().start(command.input,signal,sourceSignal);
     const {task_id,input,workspace,task_session_id,creation_authorization}=command.input;
     if (await isEpisodeBatch(task_id)) throw Object.assign(Error("episode_batch_id_reserved"),{code:"IDENTITY_CONFLICT"});
     if(task_session_id){const session=await service.get({schema_version:1,task_session_id},signal);if(session.output_policy!==workspace.output_policy||session.project_id!==workspace.project_id)throw Object.assign(Error("workspace_conflict"),{code:"REVISION_CONFLICT"});}
     const prior=await host.creationEntry.originalAdmission(task_id);
     const request=canonicalCliStartRequest(input,prior && !("kind" in prior.request)?prior.request:undefined);
     if(request.pipeline_id==="creation.compose" &&
       (request.pipeline_version!=="1.0.0" || !frameCutInputSchema.safeParse(request.input).success))
       throw Object.assign(Error("invalid_frame_cut_request"),{code:"INVALID_INPUT"});
     if(prior && (request.pipeline_id==="image-to-video"||request.pipeline_id==="creation.compose")){
      checkDirectReplay(prior,request,task_session_id,workspace);
      return observe({command:"inspect",input:{schema_version:1,task_id}});
     }
     await host.creationEntry.start(task_id,request,task_session_id,{
      signal,prepare:()=>cliWorkspace.prepareTaskWorkspace(task_id,workspace),
      ...(creation_authorization === undefined ? {} : { creation_authorization }),
     });
     const admission=await host.creationEntry.originalAdmission(task_id);if(!admission)throw Error("creation_original_operation_unavailable");
     if(request.pipeline_id!=="image-to-video"&&request.pipeline_id!=="creation.compose")return settled(admission.task_session_id);
     await host.settleOwnedWork();
     return observe({command:"inspect",input:{schema_version:1,task_id}});
    }
    case "generate":{
     const task=await service.get({schema_version:1,task_session_id:command.input.task_session_id},signal);
     return done(await startPlan(command.input,task));
    }
    case "approve":{
     const task=await service.get({schema_version:1,task_session_id:command.input.request.task_session_id},signal);
     if(task.plan?.plan_id!==command.input.expected_plan_id||task.plan?.bundle_digest!==command.input.expected_bundle_digest)throw Object.assign(Error("plan_conflict"),{code:"REVISION_CONFLICT"});
     return done(await service.approve(command.input.request,signal));
    }
    case "reject":return done(await service.reject(command.input,signal));
    case "feedback":return done(await service.send(command.input,signal), command.input.recovery_control ? undefined : command.input.idempotency_key);
    case "continue":return done(await service.creationContinue(command.input,signal));
    case "resume": {
     const {task_id,task_session_id} = command.input;
     const admission = await host.creationEntry.originalAdmission(task_id);
     if (admission?.task_session_id===task_session_id) {
       const local=await localRunObservation(host,task_id,task_session_id,signal);
       if (local) {
         if ("recovery_scope" in local && local.next_action==="resume") {
           await host.creationEntry.resume(task_id,task_session_id);
           await host.settleOwnedWork();
         }
         return observe({command:"inspect",input:{schema_version:1,task_id}});
       }
     }
     if (!admission || admission.source.kind!=="direct" || "kind" in admission.request ||
         admission.request.pipeline_id!=="image-to-video" || admission.series_parent || admission.batch_parent) {
      await host.creationEntry.resume(task_id,task_session_id);
      return settled(task_session_id);
     }
     if(admission.task_session_id!==task_session_id)throw Object.assign(Error("admission_owner_mismatch"),{code:"REVISION_CONFLICT"});
     const current=await service.get({schema_version:1,task_session_id,conversation_page_size:1},signal);
     const observation=await directVideoObservation(host,current,signal,task_id);
     if(observation?.next_action==="resume"){
      await host.creationEntry.resume(task_id,task_session_id);
      await host.settleOwnedWork();
     }
     return observe({command:"inspect",input:{schema_version:1,task_id}});
    }
    case "edit":return done(await service.creationEdit(command.input,signal));
    case "undo":return done(await service.creationUndo(command.input,signal));
    case "redo":return done(await service.creationRedo(command.input,signal));
    case "confirm-review":return done(await service.creationConfirmReview(command.input,signal));
    case "select-policy":return done(await service.creationPolicy(command.input,signal));
    case "cancel":return done(await service.cancel(command.input,signal));
   }
  },
  async close(){try{await closeHost();}finally{options.credentials?.dispose();}}
 };
}
