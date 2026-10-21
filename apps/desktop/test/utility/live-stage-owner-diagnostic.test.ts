import {it} from "vitest";
import {join} from "node:path";
import {writeFile} from "node:fs/promises";
import {FileCreationAdmissionStore,FileCreationSessionStore,FileCreationJournalStore,FileProducerCheckpointStore,FileCompositionPreparationStore,FsTaskStore,FsTaskWorkspaceStore,FsCheckpointStore,FsArtifactStore} from "@onepix/persistence";
import {DesktopCreationCompositionAuthority,compositionDigest} from "../../src/utility/media/creation-composition-authority.js";
import {createDesktopCreationResourceSources} from "../../src/utility/resources/sources.js";
import {desktopCreationResourcePolicyKeys} from "../../src/utility/resources/creation-access.js";
it.runIf(Boolean(process.env.ONEPIX_LIVE_STAGE_REUSE))("diagnoses the retained immutable composition owner without execution",async()=>{
 const profile=join(process.env.ONEPIX_LIVE_STAGE_REUSE!,"app-profile/home/.onepix/data"),root=join(profile,"agent"),tasksRoot=join(profile,"tasks");
 const admissions=new FileCreationAdmissionStore(root),sessions=new FileCreationSessionStore(root);
 const parent=(await admissions.get("92c69ac6-69a5-4a51-8d79-68b2c255b223"))!;
 const preparation=(await new FileCompositionPreparationStore(root).get("compose_0a3214bb2ed37cc4be8e52045e15f328ca297bb2"))!;
 const sources=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,root,resourcesRoot:join(process.cwd(),"resources"),policyKeys:desktopCreationResourcePolicyKeys});
 const authority=new DesktopCreationCompositionAuthority({admissions,sessions,journal:new FileCreationJournalStore(root),tasks:new FsTaskStore(tasksRoot),workspaces:new FsTaskWorkspaceStore(tasksRoot),checkpoints:new FsCheckpointStore(tasksRoot),producerCheckpoints:new FileProducerCheckpointStore(root),artifacts:new FsArtifactStore(tasksRoot,{now:()=>new Date()}),styles:sources.repositories.style,catalog:sources.catalog});
 try {
  const result=await authority.prepare({schema_version:1,id:preparation.id,parent_operation_id:parent.operation_id,expected_parent_digest:compositionDigest(parent),task_session_id:parent.task_session_id,work:{kind:"existing",revision:parent.document.revision},variant:preparation.variant,styles:preparation.styles,origins:preparation.origins},new AbortController().signal);
  await writeFile("/tmp/onepix-ui-owner-diagnostic.json",JSON.stringify({ok:true,result},null,2));
 }catch(error){await writeFile("/tmp/onepix-ui-owner-diagnostic.json",JSON.stringify({ok:false,error:String(error),stack:error instanceof Error?error.stack:null},null,2));throw error;}
},30000);

it.runIf(Boolean(process.env.ONEPIX_LIVE_STAGE_EXECUTION_DIAG))("diagnoses retained scene execution without dispatching media",async()=>{
 const {FileCreationCompositionStore,FileStyleRenderAttemptStore,TaskResourceStore}=await import("@onepix/persistence");
 const {DesktopCreationCompositionSources}=await import("../../src/utility/media/creation-composition-service.js");
 const {CreationStyleSceneOwner}=await import("../../src/utility/media/creation-style-scene-owner.js");
 const {CreationCompositionExecutionAuthority}=await import("../../src/utility/media/creation-composition-execution.js");
 const {StyleSceneRenderService}=await import("../../src/utility/media/style-scene-render-service.js");
 const {TemplateRenderService}=await import("../../src/utility/media/template-render-service.js");
 const {ImmutableTemplateBundleLoader,StyleFontLoader,StylePlanePublisher}=await import("@onepix/resources/node");
 const {FfmpegRuntimeResolver}=await import("@onepix/media/node");
 const profile=join(process.env.ONEPIX_LIVE_STAGE_EXECUTION_DIAG!,"app-profile/home/.onepix/data"),root=join(profile,"agent"),tasksRoot=join(profile,"tasks"),managed=join(profile,"render-styles");
 const resourcesRoot=join(process.cwd(),"resources"),admissions=new FileCreationAdmissionStore(root),sessions=new FileCreationSessionStore(root),artifacts=new FsArtifactStore(tasksRoot,{now:()=>new Date()}),resources=new TaskResourceStore(tasksRoot),store=new FileCreationCompositionStore(root);
 const input=(await new FileCompositionPreparationStore(root).get("compose_69702ccbed19ba62589c62a41aa6c5d33da96c86"))!,index=(await new FileCompositionPreparationStore(root).getScenes(input.id))!;
 const repositories=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,root,resourcesRoot,policyKeys:desktopCreationResourcePolicyKeys});
 const authority=new DesktopCreationCompositionAuthority({admissions,sessions,journal:new FileCreationJournalStore(root),tasks:new FsTaskStore(tasksRoot),workspaces:new FsTaskWorkspaceStore(tasksRoot),checkpoints:new FsCheckpointStore(tasksRoot),producerCheckpoints:new FileProducerCheckpointStore(root),artifacts,styles:repositories.repositories.style,catalog:repositories.catalog});
 const sources=new DesktopCreationCompositionSources({store,artifacts,utilityRoot:join(profile,"media"),runtimeResolver:()=>new FfmpegRuntimeResolver().resolve({isPackaged:false,repositoryRoot:process.cwd()})});
 const owner=new CreationStyleSceneOwner({store,authority,sources,resources,styles:repositories.repositories.style});
 const forbidden=()=>{throw Error("diagnostic_must_not_render");};
 const scene=new StyleSceneRenderService({authority:owner.sceneAuthority(input.id),artifacts,resources,attempts:new FileStyleRenderAttemptStore(root),render:new TemplateRenderService({bundleLoader:new ImmutableTemplateBundleLoader(managed),bridge:{render:forbidden},ids:{nextRenderRequestId:forbidden,nextCorrelationId:forbidden}}),fonts:new StyleFontLoader({packagedRoot:resourcesRoot,files:repositories.files}),publisher:new StylePlanePublisher(managed)});
 try {const authorized=await new CreationCompositionExecutionAuthority({owner,sources,artifacts,resources,scene,scene_manifests:index.manifests}).resolve(input.origin.intent,new AbortController().signal);
 const {planComposition}=await import("@onepix/media");
 const job=planComposition({document:authorized.document,sources:authorized.sources,scenes:authorized.scenes,output:authorized.output});
 if(compositionDigest(job.document)!==authorized.document_digest)throw Error("diagnostic_work_changed");
 await writeFile("/tmp/onepix-ui-execution-diagnostic.json",JSON.stringify({ok:true}));}
 catch(error){await writeFile("/tmp/onepix-ui-execution-diagnostic.json",JSON.stringify({ok:false,error:String(error),stack:error instanceof Error?error.stack:null},null,2));throw error;}
},30000);

it.runIf(Boolean(process.env.ONEPIX_LIVE_STAGE_COMPLETED_DIAG))("reads the retained approved original work without dispatching media",async()=>{
 const {TaskResourceStore}=await import("@onepix/persistence");
 const {DesktopPipelineRunCompositionPort}=await import("../../src/utility/composition/full-pipeline-port.js");
 const {FfmpegRuntimeResolver}=await import("@onepix/media/node");
 const profile=join(process.env.ONEPIX_LIVE_STAGE_COMPLETED_DIAG!,"app-profile/home/.onepix/data"),root=join(profile,"agent"),tasksRoot=join(profile,"tasks");
 const tasks=new FsTaskStore(tasksRoot),workspaces=new FsTaskWorkspaceStore(tasksRoot),checkpoints=new FsCheckpointStore(tasksRoot),artifacts=new FsArtifactStore(tasksRoot,{now:()=>new Date()}),resources=new TaskResourceStore(tasksRoot);
 const creationAuthority=new DesktopCreationCompositionAuthority({admissions:new FileCreationAdmissionStore(root),sessions:new FileCreationSessionStore(root),journal:new FileCreationJournalStore(root),tasks,workspaces,checkpoints,artifacts});
 const port=new DesktopPipelineRunCompositionPort({root,tasksRoot,tasks,workspaces,checkpoints,artifacts,resources,creationAuthority,utilityRoot:join(profile,"media"),runtime:await new FfmpegRuntimeResolver().resolve({isPackaged:false,repositoryRoot:process.cwd()})});
 try {const document=await port.readCompletedWork("task_a6b560f892c357b4a383101ade",new AbortController().signal);await writeFile("/tmp/onepix-ui-approved-work-diagnostic.json",JSON.stringify({ok:true,document},null,2));}
 catch(error){await writeFile("/tmp/onepix-ui-approved-work-diagnostic.json",JSON.stringify({ok:false,error:String(error),stack:error instanceof Error?error.stack:null},null,2));throw error;}
},30000);
