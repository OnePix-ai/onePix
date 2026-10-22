import { skillInvocationSources } from "./skill-invocation-sources.js";
import { type ArtifactStore, type ResourceAccessContext, type ResourceMutationContext } from "@onepix/application";
import { MemoryResourceOwner, SkillResourceOwner, TaskBoundSkillRuntime, StyleResourceOwner, createResourceToolkit, type SkillEvaluationPort, type SkillRuntimeGrants } from "@onepix/library-management";
import { FileCompositionExecutionStore, FileCreationJournalStore, FileTaskSessionStore, FileStylePreviewTaskOwner, FileStyleRenderAttemptStore, FileSystemResourceAvailabilityStore, type ProjectRepository, type TaskResourceStore } from "@onepix/persistence";
import { ContentAddressedBlobStore, ImmutableTemplateBundleLoader, StyleImageLoader, StyleFontLoader, StylePlanePublisher, StyleSourceValidator } from "@onepix/resources/node";
import type { VerifiedFfmpegRuntime } from "@onepix/media/node";
import { StyleRepresentativeSceneOwner } from "../media/style-representative-owner.js";
import { StyleRepresentativeProjectionService } from "../media/style-representative-projection.js";
import { TemplateRenderService, type TemplateRenderServiceDependencies } from "../media/template-render-service.js";
import { DesktopSystemResourceAvailability } from "./system-availability.js";
import type { createDesktopCreationResourceSources } from "./sources.js";
import { DesktopMemoryEvidence } from "./memory-evidence.js";
import { CreationConversationReader } from "../task-session/creation-conversation.js";

export interface DesktopCreationResourceHostOptions {
  readonly sources: Awaited<ReturnType<typeof createDesktopCreationResourceSources>>;
  readonly root: string;
  readonly tasksRoot: string;
  readonly resourcesRoot: string;
  /** Canonical, existing controlled bundle root, also passed to composition host. */
  readonly managedPlaneRoot: string;
  readonly artifacts: ArtifactStore;
  readonly resources: Pick<TaskResourceStore, "putJson" | "resolve">;
  readonly projects: Pick<ProjectRepository, "get">;
  /** Settings can assemble source owners without resolving media until an actual preview. */
  readonly runtime: VerifiedFfmpegRuntime | (() => Promise<VerifiedFfmpegRuntime>);
  readonly utilityRoot: string;
  readonly clock: { now(): Date };
  readonly bridge: TemplateRenderServiceDependencies["bridge"];
  readonly ids: TemplateRenderServiceDependencies["ids"] & { nextTaskId(): string };
  /** Must be bound by the host to the original authenticated task/execution.
   * ResourceAccessContext has no task ID; shared global scope alone cannot select grants. */
  readonly resolveSkillGrants: (context: ResourceAccessContext) => Promise<SkillRuntimeGrants | undefined>;
  readonly skillEvaluation: SkillEvaluationPort;
  /** Resolve the original invocation lifetime; resource scope cannot select a task signal. */
  readonly resolveStyleExecution: (context: ResourceMutationContext) => Promise<{ readonly signal: AbortSignal }>;
}

/** One actual owner family. Construct after exclusive startup recovery, before accepting work. */
export async function createDesktopCreationResourceHost(options: DesktopCreationResourceHostOptions) {
  if (typeof options.resolveStyleExecution !== "function") throw Error("Style preview requires its original execution lifetime");
  const sources = options.sources;
  const { policies, inventory, bytesDigest, catalog } = sources;
  const { memory, skill } = sources.ownerDependencies;
  const styleOwner = createDesktopStyleResourceOwner(options);
  const memoryEvidence = new DesktopMemoryEvidence({ sessions: new FileTaskSessionStore(options.root), conversations: new CreationConversationReader(new FileCreationJournalStore(options.root)) });
  // This closure is used only after construction; it reads the same actual owner family.
  const skillRuntime: TaskBoundSkillRuntime = new TaskBoundSkillRuntime({
    bytesDigest, resolveGrants: options.resolveSkillGrants,
    sources: { readEffectiveSource: (context, ref): ReturnType<SkillResourceOwner["readEffectiveSource"]> => skillInvocationSources(owners.skill,{isSystemId:sources.inventory.isSystemId,assert:sources.readiness.assert}).readEffectiveSource(context, ref) },
  });
  const owners = Object.freeze({
    knowledge: sources.knowledge,
    memory: new MemoryResourceOwner({ ...memory, evidence: memoryEvidence, publications: memory.repository }),
    skill: new SkillResourceOwner({ ...skill, files: inventory.files, bytesDigest, runtime: skillRuntime, evaluation: options.skillEvaluation }),
    style: styleOwner,
  });
  const availability = new DesktopSystemResourceAvailability({ store: new FileSystemResourceAvailabilityStore(options.root), source: inventory, owners, policyKeys: policies, clock: () => options.clock.now().toISOString() });

  return Object.freeze({
    owners, catalog, files: inventory.files, availability, memoryEvidence, skillRuntime,
    repositories: sources.repositories,
    toolkit: createResourceToolkit({ owners, catalog, files: inventory.files }),
  });
}
export type DesktopCreationResourceHost = Awaited<ReturnType<typeof createDesktopCreationResourceHost>>;

export type DesktopStyleResourceOwnerOptions = Omit<DesktopCreationResourceHostOptions, "resolveSkillGrants" | "skillEvaluation"> & {
  readonly taskOwner?: Pick<FileStylePreviewTaskOwner, "ensure" | "complete">;
};
/** Shared concrete style owner assembly for creator operations and admitted system preparation. */
export function createDesktopStyleResourceOwner(options: DesktopStyleResourceOwnerOptions) { return createDesktopStyleResourceServices(options).owner; }
export function createDesktopStyleResourceServices(options: DesktopStyleResourceOwnerOptions) {
  const { inventory, bytesDigest } = options.sources;
  const { style } = options.sources.ownerDependencies;
  const resolveStyleExecution = options.resolveStyleExecution.bind(options);
  const fonts = new StyleFontLoader({ packagedRoot: options.resourcesRoot, files: inventory.files });
  const taskOwner = options.taskOwner ?? new FileStylePreviewTaskOwner({ root: options.root, tasksRoot: options.tasksRoot, projects: options.projects, ids: options.ids });
  const sceneOwner = new StyleRepresentativeSceneOwner({ styles: style.repository, taskOwner, artifacts: options.artifacts, resources: options.resources, blobs: new ContentAddressedBlobStore(options.resourcesRoot) });
  const render = new TemplateRenderService({ bridge: options.bridge, ids: options.ids, bundleLoader: new ImmutableTemplateBundleLoader(options.managedPlaneRoot) });
  const projections = new StyleRepresentativeProjectionService({
    owner: sceneOwner, taskOwner, artifacts: options.artifacts, resources: options.resources, clock: options.clock,
    scene: { images:new StyleImageLoader(inventory.files), fonts, publisher: new StylePlanePublisher(options.managedPlaneRoot), render, attempts: new FileStyleRenderAttemptStore(options.root) },
    execution: { store: new FileCompositionExecutionStore(options.root), runtime: options.runtime, utilityRoot: options.utilityRoot },
  });
  const owner = new StyleResourceOwner({ ...style, files: inventory.files, bytesDigest, validation: new StyleSourceValidator({ files: inventory.files, fonts, styles: style.repository }), projections: {
      async reconcile(context, content) {
        const { signal } = await resolveStyleExecution(context);
        signal.throwIfAborted();
        return projections.reconcile(context, content, signal);
      },
    } });
  return { owner, projections };
}
