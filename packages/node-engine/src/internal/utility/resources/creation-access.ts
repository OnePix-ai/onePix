import {readCreationResourceDirectory,readCreationManagedResourceDirectory,validateCreationResourceBindings} from "./creation-resource-discovery.js";
import {ResourceSelectionResolver} from "@onepix/library-management";
import {creationResourceSelectionIntentSchema,currentCreationResourceChoices,type CreationResourceSelectionIntent} from "@onepix/agent-contracts";
import {creationDocumentSchema,currentTaskComposition,taskSessionSchema,hasStyleComponentSelection,styleComponentSelection,styleFontOverrides,styleSelectionReferences,sameResourceRevision,type ResourceRevisionRef} from "@onepix/domain";
import { creationStyleBindingsFromIntent,loadCreationResources, resolveCreationStylePins, type CreationResourceBoundary } from "../task-session/creation-resources.js";
import type { TaskSessionV1 } from "@onepix/domain";
import { createHash } from "node:crypto";
import { canonicalCreationValue, creationSessionSchema, ResourceOwnerError, snapshotResourceOwnerInput, unwrapResource, type CreationSessionService, type CreationSessionV1, type TaskSessionStore } from "@onepix/application";
import { createCreationResourceReadCommands } from "../task-session/creation-resource-commands.js";
import { createDesktopCreationResourceSources } from "./sources.js";
import { textSkillEvaluationPolicyDigest } from "./text-skill-evaluator.js";

const digest = (policy: unknown) => createHash("sha256").update(canonicalCreationValue(policy)).digest("hex");
/** Semantic policy versions, not code hashes. Bump when the corresponding validation changes.
 * Read and effect hosts must use these same keys when observing/publishing availability. */
export const desktopCreationResourcePolicyKeys = Object.freeze({
  knowledge: digest({version:1, owned_source:1, section_index:1}),
  style: digest({version:2, semantic_profile:2, font_validation:2, representative_preview:2, component_resolution:1, compiler:3}),
  skill: digest({version:1, compiled_bundle:2, task_bound_runtime:1, text_evaluation:textSkillEvaluationPolicyDigest}),
});
export interface DesktopCreationResourceAccessOptions {
  readonly root: string;
  readonly resourcesRoot: string;
  readonly metadata: Pick<TaskSessionStore, "get">;
  readonly sessions: Pick<CreationSessionService, "get">;
  now(): string;
  readonly assets?: {
    query(id:string,query:import("@onepix/domain").AssetCatalogQueryV1,signal:AbortSignal):Promise<import("@onepix/application").AssetCatalogPageV1>;
    scopes(id:string,signal:AbortSignal):Promise<readonly import("@onepix/domain").ResourceScope[]>;
  };
  readonly preparation?:{
    owner(task:TaskSessionV1,signal:AbortSignal,operationId?:string):Promise<{owner:Extract<import("@onepix/application").SystemStylePreparation["first_trigger"],{kind:"creator"}>["owner"];intent?:CreationResourceSelectionIntent;adopted?:boolean;check:()=>Promise<void>}>;
    verify(trigger:Extract<import("@onepix/application").SystemStylePreparation["first_trigger"],{kind:"creator"}>,access:import("@onepix/application").ResourceAccessContext,signal:AbortSignal,check:()=>Promise<void>):Promise<void>;
    prepare(trigger:Extract<import("@onepix/application").SystemStylePreparation["first_trigger"],{kind:"creator"}>,access:import("@onepix/application").ResourceAccessContext,signal:AbortSignal,check:()=>Promise<void>):Promise<void>;
  };

}

/** One lazily initialized source set per utility instance, shared by every creator. */
export function createDesktopCreationResourceAccess(options: DesktopCreationResourceAccessOptions) {
  const {root, resourcesRoot, metadata, sessions, now} = options;
  let pending: ReturnType<typeof createDesktopCreationResourceSources> | undefined;
  const initialize = (signal=new AbortController().signal, deferredKnowledgeSignal?: AbortSignal) => {
    if (!pending) {
      pending = createDesktopCreationResourceSources({root,resourcesRoot,policyKeys:desktopCreationResourcePolicyKeys,now,signal,...(deferredKnowledgeSignal ? {deferredKnowledgeSignal} : {})});
      const attempt=pending;void attempt.catch(()=>{if(pending===attempt)pending=undefined;});
    }
    return pending;
  };
  const sources = async () => {
    if (!pending) throw Error("creation_resources_not_initialized");
    const ready = await pending;
    await ready.ensureKnowledge();
    return ready;
  };
  return Object.freeze({initialize,sources,
    async directory(scope:import("@onepix/domain").ResourceScope,signal:AbortSignal){return readCreationResourceDirectory(await sources(),{actor:"agent",task_scope:scope,allow_global:true},signal);},
    async managedDirectory(rawTask:TaskSessionV1,signal:AbortSignal,request:{readonly query?:string;readonly kinds?:readonly (ResourceRevisionRef["kind"]|"media")[];readonly limit?:number;readonly cursor?:import("@onepix/domain").ResourceCatalogCursor|string;readonly stage?:import("@onepix/domain").CreationStage}={}){
      const task=snapshotResourceOwnerInput(rawTask,taskSessionSchema),scope=task.project_id?{kind:"project" as const,project_id:task.project_id}:{kind:"global" as const};
      const check=async()=>{signal.throwIfAborted();const current=await metadata.get(task.task_session_id);if(!current||current.project_id!==task.project_id||canonicalCreationValue(current.agent_composition??null)!==canonicalCreationValue(task.agent_composition??null))throw Error("creation_resource_owner_mismatch");};
      await check();
      const assetScopes=options.assets?await options.assets.scopes(task.task_session_id,signal):undefined;
      const result=await readCreationManagedResourceDirectory(await sources(),{actor:"agent",task_scope:scope,allow_global:true},signal,{...request,selections:currentTaskComposition(task.agent_composition)!.source_selections,...(options.assets?{assets:(query,active)=>options.assets!.query(task.task_session_id,query,active),...(assetScopes?{assetScopes}:{})}: {})});
      await check();return result;
    },
    async validateBindings(task:TaskSessionV1,from:import("@onepix/domain").CreationDocumentV2,proposed:import("@onepix/domain").CreationDocumentV2,signal:AbortSignal){const snapshot=snapshotResourceOwnerInput(task,taskSessionSchema);return validateCreationResourceBindings(await sources(),snapshot,from,proposed,signal);},
    async observe(rawTask:TaskSessionV1,signal=new AbortController().signal,requestedStyle?:ResourceRevisionRef,rawDocument?:import("@onepix/domain").CreationDocumentV2){
      const task=snapshotResourceOwnerInput(rawTask,taskSessionSchema),document=rawDocument?snapshotResourceOwnerInput(rawDocument,creationDocumentSchema):undefined;signal.throwIfAborted();
      const selected=currentTaskComposition(task.agent_composition);if(!selected)throw Error("creation_resource_selection_unresolved");
      const host=await sources(),scope=task.project_id?{kind:"project" as const,project_id:task.project_id}:{kind:"global" as const};
      const access={actor:"agent" as const,task_scope:scope,allow_global:true};
      const resolver=new ResourceSelectionResolver({catalog:host.catalog,owners:host.repositories});
      const choices:ReturnType<typeof currentCreationResourceChoices>[number][]=[];
      let rootChoice:(typeof choices)[number]|undefined;
      const manualStyle=selected.source_selections.style, workStyle=document?.style_selection;
      const selection=(hasStyleComponentSelection(manualStyle)?manualStyle:workStyle)??manualStyle;
      const styleSelection=selection?{...styleComponentSelection(selection),...styleFontOverrides(workStyle,manualStyle)}:undefined;
      const neutral=(await host.inventory.headers()).find(header=>header.metadata.ref.kind==="style"&&header.metadata.ref.id==="onepix-neutral")?.metadata.ref;
      for(const kind of ["style","skill","knowledge"] as const){
        const explicitRefs=kind==="knowledge"?selected.source_selections.knowledge:kind==="skill"?selected.source_selections.skills:[];
        const refs=explicitRefs.length?explicitRefs:document?.resource_bindings.filter(binding=>binding.ref.kind===kind).map(binding=>binding.ref)??[];
        const root=requestedStyle??document?.resource_bindings.find(binding=>binding.ref.kind==="style"&&!binding.target_shot_id)?.ref??(styleSelection?.preset===null?neutral:styleSelection?.preset);
        const rootRequest:import("@onepix/library-management").ResourceSelectionRequest=root?{kind:"exact",ref:root}:{kind:"default",resource_kind:kind,purpose:"creation"};
        const requests:import("@onepix/library-management").ResourceSelectionRequest[]=kind==="style"?[rootRequest,...(styleSelection?styleSelectionReferences(styleSelection).filter(ref=>!root||JSON.stringify(ref)!==JSON.stringify(root)).map(ref=>({kind:"exact" as const,ref})):[])]:refs.length?refs.map(ref=>({kind:"exact",ref})):[{kind:"default",resource_kind:kind,purpose:"creation"}];
        for (const request of requests) {
          signal.throwIfAborted();
          if (request.kind === "exact" && request.ref.kind === "skill") {
            // Skill readiness is already established by the catalog. Check the exact
            // selection before accepting a new intent that cannot use it.
            const effective = await resolver.resolve(access, request);
            if (effective.status === "error" && ["revision_conflict", "not_found"].includes(effective.error.code)) {
              throw Object.assign(new ResourceOwnerError(effective.error.code, "Selected skill version is no longer available"), { code: "SKILL_SELECTION_UNAVAILABLE" });
            }
            unwrapResource(effective);
          }
          const observation = unwrapResource(await resolver.observe(access, request));
          const choice = { request, observation };
          choices.push(choice);
          if (kind === "style" && request === rootRequest) rootChoice = choice;
        }
      }
      const style=rootChoice;
      const rendering_fallback=style?.observation.selection?null:(await host.inventory.headers()).find(header=>header.metadata.ref.kind==="style"&&header.metadata.ref.id==="onepix-neutral")?.metadata.ref;
      if(rendering_fallback===undefined)throw Error("creation_neutral_fallback_missing");
      const styleRoot=style?.observation.selection?.ref??rendering_fallback;
      const pinned=styleRoot?await resolveCreationStylePins(host,access,styleRoot,styleSelection):undefined;
      signal.throwIfAborted();return creationResourceSelectionIntentSchema.parse({schema_version:1,choices,rendering_fallback,style_root:styleRoot,...(pinned?{style_pins:pinned.stylePins}:{}),...(styleSelection?{style_selection:styleSelection}:{} )});
    },
    async resolve(taskSession: TaskSessionV1, boundary: CreationResourceBoundary = {}) {
      const task=snapshotResourceOwnerInput(taskSession,taskSessionSchema),signal=boundary.signal??new AbortController().signal;
      const admitted=options.preparation&&!boundary.initializing?await options.preparation.owner(task,signal,boundary.admissionOperationId):undefined;
      return loadCreationResources({ taskSession:task, ...boundary, sources, metadata,
        ...(admitted?{readiness:admitted.intent,readinessCommitted:admitted.adopted,prepareResource:async(ref:ResourceRevisionRef)=>{
          await admitted.check();
          const host=await sources();if(!host.inventory.isSystemId(ref.kind,ref.id))return;
          if(ref.kind==="style"&&!(boundary.purpose==="context"&&!currentTaskComposition(task.agent_composition)!.source_selections.style&&boundary.boundResources?.some(binding=>[binding.ref,...(binding.dependencies??[])].some(pin=>sameResourceRevision(pin,ref))))&&(!admitted.intent||!creationStyleBindingsFromIntent(admitted.intent).some(binding=>[binding.ref,...(binding.dependencies??[])].some(pin=>sameResourceRevision(pin,ref)))))throw Error("creation_style_preparation_pin_mismatch");
          await options.preparation![admitted.adopted&&boundary.purpose!=="selection"?"verify":"prepare"]({kind:"creator",task_session_id:task.task_session_id,owner:admitted.owner,metadata_digest:digest(task),ref},{actor:"agent",task_scope:task.project_id?{kind:"project",project_id:task.project_id}:{kind:"global"},allow_global:true},signal,admitted.check);
          await admitted.check();
          return ref.kind==="style";
        }}:{}) });
    },
    async recheck(rawTask:TaskSessionV1,boundary:CreationResourceBoundary){
      const task=snapshotResourceOwnerInput(rawTask,taskSessionSchema),signal=boundary.signal??new AbortController().signal;
      if(!options.preparation)throw Error("creation_preparation_unavailable");
      const admitted=await options.preparation.owner(task,signal,boundary.admissionOperationId),host=await sources();
      const context={actor:"agent" as const,task_scope:task.project_id?{kind:"project" as const,project_id:task.project_id}:{kind:"global" as const},allow_global:true},resolver=new ResourceSelectionResolver({catalog:host.catalog,owners:host.repositories});
      await admitted.check();
      const choices=currentCreationResourceChoices(admitted.intent);
      if(!admitted.adopted)for(const choice of choices)unwrapResource(await resolver.recheck(context,choice.observation));
      for(const ref of [...choices.flatMap(choice=>choice.observation.selection?[choice.observation.selection.ref]:[]),...(admitted.intent?.rendering_fallback?[admitted.intent.rendering_fallback]:[])]){
        if(ref.kind==="style"&&host.inventory.isSystemId(ref.kind,ref.id))await options.preparation.verify({kind:"creator",task_session_id:task.task_session_id,owner:admitted.owner,metadata_digest:digest(task),ref},context,signal,admitted.check);
        else unwrapResource(await resolver.resolve(context,{kind:"exact",ref}));
      }
      await admitted.check();signal.throwIfAborted();
    },
    async commands(session: CreationSessionV1) {
    // Detach before initialization yields, so callers cannot retarget the original owner.
    const original = snapshotResourceOwnerInput(session,creationSessionSchema);
    const host = await sources();
    return createCreationResourceReadCommands({toolkit:host.toolkit,original,metadata,sessions,now});
  }});
}
