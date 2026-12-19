import {resolveCreationFileArtifact} from "../task-session/creation-file-references.js";
import {resolveCreationAdoptedImage} from "../assets/adopted-image-sources.js";
import {DesktopCreationRepairScope} from "./quality-repair-scope.js";
import {DesktopCreationQuality} from "./creation-quality.js";
import {FileCreationQualityStore} from "@onepix/persistence";
import {DesktopCreationPhaseFeedback} from "../task-session/creation-phase-feedback.js";
import {DesktopPhaseFeedbackAuthority} from "./phase-feedback-authority.js";
import {DesktopFeedbackStoryboardService} from "./phase-feedback-storyboard.js";
import {FilePipelineRunCompositionStore} from "@onepix/persistence";
import { DesktopProductionPhaseService } from "./production-phase.js";
import { createDesktopProductionPhaseReview } from "./production-phase-session.js";
import {resolveCreationWorkspaceArtifact} from "../task-session/creation-source-adoption.js";
import { resolveCreationResearchArtifact } from "../task-session/creation-research-artifacts.js";
import { PipelineRecipeOwner } from "./pipeline-recipe-owner.js";
import { DesktopPipelineRunCompositionPort } from "./full-pipeline-port.js";
import { PipelineRunStyleScenes } from "./pipeline-run-style-owner.js";
import { FileCreationInitializationStore, FileCreationJournalStore } from "@onepix/persistence";
import { CreationCompositionService, type ResourceAttachmentStore, type ResourceCatalogPort, type ResourceOwnerRepository } from "@onepix/application";
import type { StyleSourceBody } from "@onepix/domain";
import type { CompositionSourceEvidence } from "@onepix/media";
import { FileCompositionExecutionStore, FileCompositionPreparationStore, FileCreationCompositionStore, FileProducerCheckpointStore, FileStyleRenderAttemptStore } from "@onepix/persistence";
import { ImmutableTemplateBundleLoader, StyleImageLoader, StyleFontLoader, StylePlanePublisher } from "@onepix/resources/node";
import { DesktopCreationCompositionAuthority, compositionDigest, type DesktopCreationCompositionAuthorityOptions } from "../media/creation-composition-authority.js";
import { CreationCompositionExecutionAuthority } from "../media/creation-composition-execution.js";
import { DesktopCreationCompositionSources, type DesktopCreationCompositionSourcesOptions } from "../media/creation-composition-service.js";
import { CompositionExecutionService, type CompositionExecutionServiceOptions } from "../media/composition-execution-service.js";
import { CreationStyleSceneOwner } from "../media/creation-style-scene-owner.js";
import { StyleSceneRenderService } from "../media/style-scene-render-service.js";
import { TemplateRenderService, type TemplateRenderServiceDependencies } from "../media/template-render-service.js";
import { DesktopCreationTaskInitializer } from "../task-session/creation-task-initializer.js";
import { DesktopCompletedCompositionPublication } from "./completed-publication.js";
import {readCompletedRetainedAudioHistory} from "./completed-retained-audio-history.js";
import { DesktopCreationCompositionPipelinePort } from "./pipeline-port.js";
import { DesktopCompositionPreparation } from "./preparation.js";

export interface DesktopCompositionHostOptions {
  readonly temporaryVideoHostingEnabled?: () => Promise<boolean>;
  readonly retainedRateLimit?: Pick<NonNullable<DesktopCreationCompositionAuthorityOptions["retainedRateLimit"]>,"events"|"savedSnapshots">;
  readonly retainedImageConfiguration?: import("./full-pipeline-port.js").DesktopPipelineRunCompositionPortOptions["retainedImageConfiguration"];
  readonly revision?:import("./pipeline-port.js").DesktopCreationCompositionPipelinePortOptions["revision"];
  readonly dramaFinal?:Pick<import("../short-drama/final-sources.js").NativeDramaFinalSources,"read">;
  readonly dramaPreparation?:Pick<import("../short-drama/phase-sources.js").NativeDramaPhaseSources,"read">;
  readonly manualMetadata?:Pick<import("@onepix/application").TaskSessionStore,"get">;
  readonly localProductionFence?:{assertActive(taskId:string):void};
  readonly nativeAdmission?:()=>import("@onepix/application").CreationCommitAdmission|undefined;
  readonly root: string;
  readonly tasksRoot: string;
  readonly utilityRoot: string;
  readonly tasks: DesktopCreationCompositionAuthorityOptions["tasks"];
  readonly workspaces: DesktopCreationCompositionAuthorityOptions["workspaces"] & Pick<import("@onepix/persistence").FsTaskWorkspaceStore, "loadSnapshot">;
  readonly checkpoints: DesktopCreationCompositionAuthorityOptions["checkpoints"];
  readonly admissions: DesktopCreationCompositionAuthorityOptions["admissions"];
  readonly sessions: DesktopCreationCompositionAuthorityOptions["sessions"];
  readonly artifacts: CompositionExecutionServiceOptions["artifacts"];
  readonly resources: CompositionExecutionServiceOptions["resources"] & Partial<Pick<import("@onepix/persistence").TaskResourceStore,"putDerivedMedia" | "snapshotStream">>;
  readonly runtime: CompositionExecutionServiceOptions["runtime"];
  readonly runtimeResolver: DesktopCreationCompositionSourcesOptions["runtimeResolver"];
  /** Same typed source/catalog/files used by the resource host; no second style writer. */
  readonly recipeBundles?: ConstructorParameters<typeof PipelineRecipeOwner>[0];
  readonly stylePreparation?: Pick<import("../resources/system-style-preparation.js").DesktopSystemStylePreparation, "prepare"> & Partial<Pick<import("../resources/system-style-preparation.js").DesktopSystemStylePreparation,"verifyChoice">>;
  readonly styles: Pick<ResourceOwnerRepository<StyleSourceBody>, "readRevision" | "get">;
  readonly catalog: Pick<ResourceCatalogPort, "getDefault">;
  readonly files: ResourceAttachmentStore;
  readonly packagedResourcesRoot: string;
  /** Existing canonical managed directory shared by plane publication and bundle loading. */
  readonly managedPlaneRoot: string;
  readonly bridge: TemplateRenderServiceDependencies["bridge"];
  readonly ids: TemplateRenderServiceDependencies["ids"];
  readonly clock: { now(): Date };
}

export interface DesktopCompositionHost {
  readonly quality:DesktopCreationQuality;
  readonly repairScope:DesktopCreationRepairScope;
  readonly fullPipeline: DesktopPipelineRunCompositionPort;
  readonly productionPhase: DesktopProductionPhaseService;
  readonly phaseFeedback:DesktopCreationPhaseFeedback;
  readonly preparation: DesktopCompositionPreparation;
  readonly pipeline: DesktopCreationCompositionPipelinePort;
  readonly completed: DesktopCompletedCompositionPublication;
  /** Original source/child capabilities for producer capture and later embedded composition. */
  readonly sourceAuthority: DesktopCreationCompositionAuthority;
  readonly sources: DesktopCreationCompositionSources;
  readonly composition: CreationCompositionService<CompositionSourceEvidence>;
}

/** Concrete local assembly. Original owners and journals retain all authorization and budgets. */
export function createDesktopCompositionHost(options: DesktopCompositionHostOptions): DesktopCompositionHost {
  for (const [name, method] of [
    ["styles.readRevision", options.styles?.readRevision], ["styles.get", options.styles?.get],
    ["catalog.getDefault", options.catalog?.getDefault], ["files.readRange", options.files?.readRange],
    ["bridge.render", options.bridge?.render], ["ids.nextRenderRequestId", options.ids?.nextRenderRequestId],
    ["ids.nextCorrelationId", options.ids?.nextCorrelationId], ["runtimeResolver", options.runtimeResolver],
    ["clock.now", options.clock?.now], ["workspaces.loadSnapshot", options.workspaces?.loadSnapshot],
  ] as const) if (typeof method !== "function") throw Error(`Composition host requires ${name}`);
  if (!options.runtime) throw Error("Composition host requires verified runtime");

  // Admission may run while the original task resource writer holds its queue.
  // The same guarded atomic snapshot reader serves both original authority paths.
  const workspaces = { load: options.workspaces.loadSnapshot.bind(options.workspaces) };
  const store = new FileCreationCompositionStore(options.root);
  const preparation = new DesktopCompositionPreparation(new FileCompositionPreparationStore(options.root));
  const sourceAuthority = new DesktopCreationCompositionAuthority({
    resources: options.resources,
    ...(options.retainedRateLimit?{retainedRateLimit:{...options.retainedRateLimit,inputs:{resolve:options.resources.resolve.bind(options.resources)}}}:{}),
    retainedAudioSource:(input,signal)=>fullPipeline.readCompletedRetainedAudio(input,signal),
    assetSource:(sessionId,ref,signal)=>resolveCreationAdoptedImage(options,sessionId,ref,signal),
    fileSource:(sessionId,ref,signal)=>resolveCreationFileArtifact(options,sessionId,ref,signal),
    workspaceSource: (sessionId,ref) => resolveCreationWorkspaceArtifact(options,sessionId,ref),
    researchSource: (sessionId,ref) => resolveCreationResearchArtifact(options,sessionId,ref),
    admissions: options.admissions, sessions: options.sessions, tasks: options.tasks, journal: new FileCreationJournalStore(options.root),
    retainedIntent:{root:options.root,initializations:new FileCreationInitializationStore(options.root)},
    workspaces, checkpoints: options.checkpoints, artifacts: options.artifacts,
    styles: options.styles, catalog: options.catalog, producerCheckpoints: new FileProducerCheckpointStore(options.root),
  });
  const sources = new DesktopCreationCompositionSources({ store, artifacts: options.artifacts, utilityRoot: options.utilityRoot, runtimeResolver: options.runtimeResolver });
  const composition = new CreationCompositionService({ store, authority: sourceAuthority, sources, digest: compositionDigest });
  const recipes = options.recipeBundles ? new PipelineRecipeOwner(options.recipeBundles) : undefined;
  const owner = new CreationStyleSceneOwner({ store, authority: sourceAuthority, sources, resources: options.resources, styles: options.styles, ...(recipes ? { recipes } : {}) });

  // Both constructors pin the same host-controlled directory; the render bridge loads exactly
  // the immutable HTML/CSS/font bundles published by the style plane producer.
  const publisher = new StylePlanePublisher(options.managedPlaneRoot);
  const render = new TemplateRenderService({ bundleLoader: new ImmutableTemplateBundleLoader(options.managedPlaneRoot), bridge: options.bridge, ids: options.ids });
  const fonts = new StyleFontLoader({ packagedRoot: options.packagedResourcesRoot, files: options.files });
  const attempts = new FileStyleRenderAttemptStore(options.root);
  const scene = (childId: string) => new StyleSceneRenderService({
    authority: owner.sceneAuthority(childId), artifacts: options.artifacts, resources: options.resources,
    attempts, render, images:new StyleImageLoader(options.files), fonts, publisher,
  });
  const execution = { store: new FileCompositionExecutionStore(options.root), artifacts: options.artifacts, resources: options.resources, runtime: options.runtime, utilityRoot: options.utilityRoot };
  const pipeline = new DesktopCreationCompositionPipelinePort({
    ...(options.revision?{revision:options.revision}:{}),preparation, initializer: new DesktopCreationTaskInitializer({ root: options.root, tasksRoot: options.tasksRoot }),
    tasks: options.tasks, composition, owner, sources, scene, execution, clock: options.clock,
  });
  // The completed verifier calls only verifyPublished. Keep a genuine original authority on
  // its common service as well; no throwing placeholder or terminal execution fallback.
  const common = new CompositionExecutionService({ ...execution, authority: { resolve: async (intent, signal) => {
    signal.throwIfAborted();
    if (intent.owner.kind !== "creation") throw Error("Creation execution requires its original creation identity");
    const id = intent.owner.admission_id, index = await preparation.store.getScenes(id);
    if (!index) throw Error("composition_original_scene_index_missing");
    return new CreationCompositionExecutionAuthority({ owner, sources, artifacts: options.artifacts, resources: options.resources, scene: scene(id), scene_manifests: index.manifests }).resolve(intent, signal);
  } } });
  const completed = new DesktopCompletedCompositionPublication({ root: options.root, tasksRoot: options.tasksRoot, resources: options.resources, common,
    retainedAudioSource:(input,signal)=>readCompletedRetainedAudioHistory(options,input,signal) });
  const phaseOwners=new FilePipelineRunCompositionStore(options.root),phaseJournal=new FileCreationJournalStore(options.root);
  const feedbackAuthority=new DesktopPhaseFeedbackAuthority({...options.dramaPreparation?{dramaPreparation:options.dramaPreparation}:{},owners:phaseOwners,sessions:options.sessions,journal:phaseJournal,checkpoints:options.checkpoints,creationAuthority:sourceAuthority});
  const fullPipeline = new DesktopPipelineRunCompositionPort({
    ...(options.temporaryVideoHostingEnabled && {temporaryVideoHostingEnabled: options.temporaryVideoHostingEnabled}),
    ...(options.retainedImageConfiguration ? { retainedImageConfiguration: options.retainedImageConfiguration } : {}),
    ...(options.dramaFinal?{dramaFinal:options.dramaFinal}:{}),
    ...(options.dramaPreparation?{dramaPreparation:options.dramaPreparation}:{}),
    feedbackAuthority,...(options.manualMetadata?{manualMetadata:options.manualMetadata}:{}),...(options.localProductionFence?{localProductionFence:options.localProductionFence}:{}),...(options.nativeAdmission?{nativeAdmission:options.nativeAdmission}:{}),
    ...(recipes ? { recipes } : {}), root: options.root, tasksRoot: options.tasksRoot, tasks: options.tasks, workspaces, checkpoints: options.checkpoints,
    ...execution, ...(options.stylePreparation ? { stylePreparation: options.stylePreparation } : {}), creationAuthority: sourceAuthority, sessions: options.sessions, styleScenes: new PipelineRunStyleScenes({ ...(recipes ? { recipes } : {}), styles: options.styles, artifacts: options.artifacts, resources: options.resources, attempts, render, images:new StyleImageLoader(options.files), fonts, publisher }),
  });
  const quality=new DesktopCreationQuality({artifacts:options.artifacts,sessions:options.sessions,reports:new FileCreationQualityStore(options.root),clock:options.clock,tasks:options.tasks,readComposition:async(ownerId,signal)=>{const owner=await store.get(ownerId),parent=owner&&await options.admissions.get(owner.parent.operation_id);if(!parent)throw Error("quality_composition_original_missing");return completed.readQualityPublication(parent,signal);},readPublication:fullPipeline.readQualityPublication.bind(fullPipeline)});
  const phaseOptions={publishQuality:quality.publish.bind(quality),...fullPipeline.options,composition:fullPipeline,sessions:options.sessions,clock:options.clock,verifyDerivation:(proof:import("@onepix/application").CreationProductionPhaseDerivation,state:import("@onepix/application").CreationStateV2,signal:AbortSignal)=>phaseFeedback.verifyDerivation(proof,state,signal)};
  const storyboards=new DesktopFeedbackStoryboardService({...phaseOptions,feedbackAuthority,owners:phaseOwners});
  const phaseFeedback=new DesktopCreationPhaseFeedback({phase:phaseOptions,journal:phaseJournal,authority:feedbackAuthority,storyboards});
  const phaseReview=createDesktopProductionPhaseReview({...phaseOptions,sessions:options.sessions,clock:options.clock});
  const productionPhase=new DesktopProductionPhaseService({...phaseOptions,review:phaseReview,resolveProduction:phaseReview.resolveProduction});
  const repairScope=new DesktopCreationRepairScope({owners:phaseOwners,resources:options.resources,authority:sourceAuthority});
  return { repairScope, quality, preparation, pipeline, completed, sourceAuthority, sources, composition, fullPipeline, productionPhase, phaseFeedback };
}
export { DesktopPipelineRunCompositionPort } from "./full-pipeline-port.js";
