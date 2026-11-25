import { readRelevantKnowledge } from "../resources/relevant-knowledge.js";
import { skillInvocationSources } from "../resources/skill-invocation-sources.js";
import { creationAppliedResourceProof, parseCreationAppliedResources, creationResourceSelectionIntentSchema, currentCreationResourceChoices, type CreationResourceSelectionIntent, type CreationAppliedResourceV1, type CreationResourceContextIssue } from "@onepix/agent-contracts";
import { ResourceOwnerError, readStyleDependencies, canonicalCreationValue, creationSessionSchema, snapshotResourceOwnerInput, unwrapResource, type CreationSessionV1, type ResourceOwnedRevision, type TaskSessionStore, type ResourceAccessContext } from "@onepix/application";
import { currentTaskComposition, hasStyleComponentSelection, styleComponentSelection, styleFontOverrides, styleSelectionReferences, type StyleSelection, type TaskSourceSelections, type ResourceScope, type ResourceRevisionRef, sameResourceRevision, taskSessionSchema, type TaskSessionV1, type CreationStage, type CreationResourceSource } from "@onepix/domain";
import { readSkillGuidance, TaskBoundSkillRuntime, SkillResourceOwner, ResourceSelectionResolver, type SkillRuntimeGrants, CreationResourceSourceReader, CREATION_RESOURCE_DEFAULT_PURPOSE, knowledgeResourceBodySchema } from "@onepix/library-management";
import type { createDesktopCreationResourceSources } from "../resources/sources.js";
import { z } from "zod";
import { resourceRevisionRefSchema, sha256Schema, sameResourceScope } from "@onepix/domain";
import { resolveStyleSelection, styleComponentTypes, styleSourceRevisionSchema, type StyleSourceRevision, type CreationDocumentV2 } from "@onepix/domain";
const trialSourceSchema=z.object({trial_id:z.string().min(1).max(128).regex(/^trial_[a-zA-Z0-9_-]+$/u),candidate_ref:resourceRevisionRefSchema.refine(ref=>ref.kind==="skill"),state_revision:z.number().int().nonnegative(),page_digest:sha256Schema}).strict();
export interface CreationResourceBoundary {
  /** Trusted pre-runtime pinning never adopts executable method pages. */
  readonly purpose?:"selection"|"adoption"|"context";
  /** Trusted current task text; enables relevant Knowledge excerpts with original ranges. */
  readonly query?: string;
  readonly max_context_bytes?: number;
  /** Planning supplies indexed citations as its sole Knowledge text channel. */
  readonly knowledge_content?: "relevant" | "directory";
 /** Planner resolves Skill selection and TaskBound proof with its own original owner. */
 readonly planner_skill_guidance?: boolean;
  /** Authenticated original runner registry/grants; structural reads never invent a fallback. */
  readonly skillGrants?: (access:ResourceAccessContext)=>Promise<SkillRuntimeGrants|undefined>;
  readonly signal?: AbortSignal;
  readonly stage?: CreationStage;
  readonly original?: CreationSessionV1;
  /** Only the initial task producer may resolve before publishing its metadata. */
  readonly initializing?: boolean;
  /** Trusted new-intent handler snapshot; candidate selections may differ, ownership may not. */
  readonly original_metadata?: TaskSessionV1;
  /** An original admitted candidate, selected by the trusted runner from its journal. */
  readonly trial?: z.infer<typeof trialSourceSchema>;
  readonly admissionOperationId?:string;
  readonly readiness?:CreationResourceSelectionIntent;
  readonly readinessCommitted?:boolean;
  readonly boundResources?:CreationDocumentV2["resource_bindings"];
 readonly boundStyleSelection?:StyleSelection;
  /** True proves exact system Style readiness through the authenticated preparation owner. */
  readonly prepareResource?:(ref:ResourceRevisionRef)=>Promise<boolean|void>;

}
export interface CreationResolvedResources {
  readonly pages: readonly CreationAppliedResourceV1[];
  readonly diagnostics: readonly CreationResourceContextIssue[];
  readonly stylePins?: readonly ResourceRevisionRef[];
  readonly styleRoot?: ResourceRevisionRef;
  readonly styleSelection?: StyleSelection;
}
/** Pins only exact Style revisions already resolved by the trusted creation source reader. */
export function creationStyleBindings(pages:readonly CreationAppliedResourceV1[], exactPins:readonly ResourceRevisionRef[]=[], root?:ResourceRevisionRef):CreationDocumentV2["resource_bindings"]{
  if(root){const dependencies=[...exactPins,...pages.filter(page=>page.ref.kind==="style").map(page=>page.ref)].filter(ref=>!sameResourceRevision(root,ref));return [{ref:root,...(dependencies.length?{dependencies:dependencies.filter((ref,i)=>dependencies.findIndex(other=>sameResourceRevision(other,ref))===i)}:{})}];}
  const seen=new Set<string>();
  return [...exactPins,...pages.filter(page=>page.ref.kind==="style").map(page=>page.ref)].flatMap(ref=>{
    const key=JSON.stringify(ref);
    if(seen.has(key))return [];
    seen.add(key);
    return [{ref}];
  });
}
/** The original read-only observation freezes the exact closure before preparation. */
export function creationStyleBindingsFromIntent(intent:CreationResourceSelectionIntent):CreationDocumentV2["resource_bindings"] {
 const refs=[...(intent.style_pins??[]),...currentCreationResourceChoices(intent).flatMap(choice=>choice.observation.selection?.ref.kind==="style"?[choice.observation.selection.ref]:[]),...(intent.rendering_fallback?[intent.rendering_fallback]:[])];
 return creationStyleBindings([],refs,intent.style_root);
}
export function creationStyleBindingsCoverIntent(actual:CreationDocumentV2["resource_bindings"],intent:CreationResourceSelectionIntent):boolean {
 const expected=creationStyleBindingsFromIntent(intent);
 const styles=actual.filter(binding=>binding.ref.kind==="style");
 return styles.length===expected.length&&expected.every(binding=>styles.some(value=>!value.target_shot_id&&sameResourceRevision(value.ref,binding.ref)&&(binding.dependencies??[]).every(ref=>value.dependencies?.some(pin=>sameResourceRevision(pin,ref)))));
}
/** A fresh style choice replaces the previous resolved components atomically with its root. */
export function rebindCreationStyles(document:CreationDocumentV2, ready:CreationResolvedResources):CreationDocumentV2 {
  const bindings=creationStyleBindings(ready.pages,ready.stylePins,ready.styleRoot);
  const previous=document.resource_bindings.filter(binding=>!binding.target_shot_id&&binding.ref.kind==="style");
  const unchanged=previous.length===1&&bindings.length===1&&sameResourceRevision(previous[0]!.ref,bindings[0]!.ref);
  const {style_selection:oldSelection,...rest}=document;
  const selection=(hasStyleComponentSelection(ready.styleSelection)?ready.styleSelection:unchanged?oldSelection:undefined)??ready.styleSelection;
  const font=styleFontOverrides(oldSelection,ready.styleSelection);
  const styleSelection=selection||Object.keys(font).length?{...styleComponentSelection(selection),...font}:undefined;
  return {...rest,resource_bindings:[...document.resource_bindings.filter(binding=>binding.ref.kind!=="style"||binding.target_shot_id),...bindings],...(styleSelection?{style_selection:styleSelection}:{})};
}
export function retainedCreationStyleRoot(previous:TaskSessionV1,next:TaskSessionV1,document:CreationDocumentV2,original?:CreationResourceSelectionIntent):ResourceRevisionRef|undefined {
  const before=currentTaskComposition(previous.agent_composition)?.source_selections.style;
  const after=currentTaskComposition(next.agent_composition)?.source_selections.style;
  if(canonicalCreationValue(styleComponentSelection(before))!==canonicalCreationValue(styleComponentSelection(after)))return;
  const roots=document.resource_bindings.filter(binding=>binding.ref.kind==="style"&&!binding.target_shot_id);
  const root=roots.length===1?roots[0]!.ref:undefined;
  const automatic=currentCreationResourceChoices(original).find(choice=>choice.request.kind==="default"&&choice.request.resource_kind==="style");
  const automaticRoot=automatic?.observation.selection?.ref??(automatic?original?.rendering_fallback:undefined);
  const clearedRoot=before?.preset===null&&after?.preset===null&&original?.style_selection?.preset===null?original.style_root:undefined;
  if(!before?.preset&&!after?.preset&&root&&[automaticRoot,clearedRoot].some(ref=>ref&&sameResourceRevision(root,ref)))return;
  return root;
}
/** Exact read-only closure. No preview dispatch, current-default lookup or source mutation. */
export async function resolveCreationStylePins(host:Awaited<ReturnType<typeof createDesktopCreationResourceSources>>,access:ResourceAccessContext,root:ResourceRevisionRef,selection?:StyleSelection) {
  const sources:StyleSourceRevision[]=[];
  const read=async(ref:ResourceRevisionRef)=>{
    const prior=sources.find(value=>sameResourceRevision(value.metadata.ref,ref));if(prior)return prior;
    const source=unwrapResource(await host.repositories.style.readRevision(access,ref));
    if(!source||!sameResourceRevision(source.metadata.ref,ref))throw Error("creation_style_exact_source_missing");
    const parsed=styleSourceRevisionSchema.parse(source);sources.push(parsed);
    for(const leaf of await readStyleDependencies(access,parsed,host.repositories.style))if(!sources.some(value=>sameResourceRevision(value.metadata.ref,leaf.metadata.ref)))sources.push(leaf);
    return parsed;
  };
  const source=await read(root),requested=selection??{schema_version:1 as const},choice=requested.preset===undefined&&(source.body.schema_version===1||source.body.style_type==="preset")?{...requested,preset:{...root,kind:"style" as const}}:requested;
  for(const ref of styleSelectionReferences(choice))await read(ref);
  if(source.body.schema_version===1)return {styleSelection:choice,stylePins:sources.map(value=>value.metadata.ref)};
  const neutral=(await host.inventory.headers()).find(value=>value.metadata.ref.id==="onepix-neutral.layout")?.metadata.ref;
  if(!neutral)throw Error("creation_style_neutral_missing");
  const resolved=resolveStyleSelection({selection:choice,neutral,assets:sources.map(value=>({ref:value.metadata.ref,body:value.body}))});
  const components=(slots:typeof resolved.task)=>Object.fromEntries(styleComponentTypes.map(slot=>[slot,slots[slot].ref?{...slots[slot].ref,kind:"style" as const}:null]));
  const pinned:StyleSelection={...choice,components:components(resolved.task),...(choice.shots?{shots:resolved.shots.map(shot=>({shot_id:shot.shot_id,components:components(shot.slots)}))}:{})};
  for(const ref of styleSelectionReferences(pinned))await read(ref);
  return {styleSelection:pinned,stylePins:sources.map(value=>value.metadata.ref)};
}
/** Old document/Skill V1 names cannot prove a typed owner identity. Preserve them for reselection. */
export function requireResolvedCreationSelections(task: TaskSessionV1): void {
  if (!currentTaskComposition(task.agent_composition)) throw Error("creation_resource_selection_unresolved");
}
/** Only exact creation-purpose defaults are automatic. Discovery remains available for all others. */
export async function loadCreationResources(input: CreationResourceBoundary & {
  readonly taskSession: TaskSessionV1;
  readonly sources: () => ReturnType<typeof createDesktopCreationResourceSources>;
  readonly metadata: Pick<TaskSessionStore, "get">;
}): Promise<CreationResolvedResources> {
  // Detach all trusted owner inputs before source initialization or any other await.
  const task = snapshotResourceOwnerInput(input.taskSession, taskSessionSchema);
  requireResolvedCreationSelections(task);
  const originalMetadata = input.original_metadata && snapshotResourceOwnerInput(input.original_metadata, taskSessionSchema);
  if (originalMetadata) {
    const { agent_composition: _selected, ...candidateOwner } = task;
    const { agent_composition: _previous, ...originalOwner } = originalMetadata;
    if (canonicalCreationValue(candidateOwner) !== canonicalCreationValue(originalOwner)) throw Error("creation_resource_owner_mismatch");
  }
  const original = input.original && snapshotResourceOwnerInput(input.original, creationSessionSchema);
  const stage = input.stage ?? original?.current_stage;
  const signal = input.signal ?? new AbortController().signal;
  const initializing = input.initializing === true;
  const metadata = input.metadata;
  const check = async () => {
    signal.throwIfAborted();
    if (original && (original.task_session_id !== task.task_session_id || original.project_id !== task.project_id)) throw Error("creation_resource_owner_mismatch");
    const current = await metadata.get(task.task_session_id);
    signal.throwIfAborted();
    if (!current && initializing && !originalMetadata) return;
    if (originalMetadata) {
      if (canonicalCreationValue(current) !== canonicalCreationValue(originalMetadata)) throw Error("creation_resource_owner_mismatch");
      return;
    }
    if (!current || current.task_session_id !== task.task_session_id || current.project_id !== task.project_id || canonicalCreationValue(current.agent_composition ?? null) !== canonicalCreationValue(task.agent_composition ?? null)) throw Error("creation_resource_owner_mismatch");
  };
  const scope:ResourceScope=task.project_id ? {kind:"project",project_id:task.project_id} : {kind:"global"};
  const ordinary=await loadCreationResourceGuidance({...(input.query?{query:input.query}:{}),...(input.max_context_bytes===undefined?{}:{max_context_bytes:input.max_context_bytes}),...(input.knowledge_content?{knowledge_content:input.knowledge_content}:{}),sources:input.sources, check, signal, ...(stage ? {stage}:{}), scope, purpose:input.purpose??(input.initializing?"selection":"adoption"),...(input.readiness?{readiness:input.readiness,readinessCommitted:input.readinessCommitted}:{}),...(input.prepareResource?{prepareResource:input.prepareResource}:{}), ...(input.boundResources?{boundResources:input.boundResources}:{}),...(input.boundStyleSelection?{boundStyleSelection:input.boundStyleSelection}:{}), ...(input.skillGrants?{skillGrants:input.skillGrants}:{}), selections:currentTaskComposition(task.agent_composition)!.source_selections});
  if(!input.trial)return ordinary;
  const trial=snapshotResourceOwnerInput(input.trial,trialSourceSchema);
  if(trial.candidate_ref.scope.kind!=="global"&&!sameResourceScope(scope,trial.candidate_ref.scope))throw Error("skill_trial_scope_mismatch");
  const host=await input.sources();await check();
  const access={actor:"agent" as const,task_scope:scope,allow_global:true};
  const current=unwrapResource(await host.repositories.skill.get(access,{kind:"skill",id:trial.candidate_ref.id,scope:trial.candidate_ref.scope}));
  if(current?.state.status.lifecycle!=="live"||!sameResourceRevision(current.state.ref,trial.candidate_ref)||current.state.state_revision!==trial.state_revision)return ordinary;
  const reader=new CreationResourceSourceReader({toolkit:host.toolkit,bytesDigest:host.bytesDigest});
  const page=unwrapResource(await reader.read(access,{ref:trial.candidate_ref,source:{kind:"skill_file",path:"SKILL.md"},offset:0,limit:32768}));
  if(page.page_digest!==trial.page_digest)throw Error("skill_trial_source_changed");
  await check();
  const latest=unwrapResource(await host.repositories.skill.get(access,{kind:"skill",id:trial.candidate_ref.id,scope:trial.candidate_ref.scope}));
  if(latest?.state.status.lifecycle!=="live"||!sameResourceRevision(latest.state.ref,trial.candidate_ref)||latest.state.state_revision!==trial.state_revision)return ordinary;
  const pinned={...page,trial_id:trial.trial_id};
  const sameRangeStart=(existing:CreationAppliedResourceV1)=>sameResourceRevision(existing.ref,pinned.ref)&&canonicalCreationValue(existing.source)===canonicalCreationValue(pinned.source)&&existing.offset===pinned.offset;
  // Use the actual authenticated trial bytes/range even if ordinary context truncation differed.
  const pages=ordinary.pages.some(sameRangeStart)?ordinary.pages.map(existing=>sameRangeStart(existing)?pinned:existing):[...ordinary.pages,pinned];
  const parsedPages = parseCreationAppliedResources(pages);
  if (new TextEncoder().encode(canonicalCreationValue(parsedPages)).byteLength > (input.max_context_bytes ?? 256 * 1024)) throw Error("context_limit");
  return {...ordinary,pages:parsedPages};
}
/** Shared trusted host loader for creator and planner. Callers bind and recheck the actual workspace. */
export async function loadCreationResourceGuidance(input: {
 readonly sources: () => ReturnType<typeof createDesktopCreationResourceSources>;
 readonly query?: string;
 readonly max_context_bytes?: number;
 readonly knowledge_content?: "relevant" | "directory";
 readonly check: () => Promise<void>;
 readonly signal: AbortSignal;
 readonly scope: ResourceScope;
 readonly selections: TaskSourceSelections;
 readonly stage?: CreationStage;
 readonly skillGrants?: CreationResourceBoundary["skillGrants"];
 readonly purpose?:"selection"|"adoption"|"context";
 /** Planner resolves Skill selection and TaskBound proof with its own original owner. */
 readonly planner_skill_guidance?: boolean;
 readonly readiness?:CreationResourceSelectionIntent;
  readonly readinessCommitted?:boolean;
 readonly prepareResource?:(ref:ResourceRevisionRef)=>Promise<boolean|void>;
 readonly boundResources?:CreationDocumentV2["resource_bindings"];
 readonly boundStyleSelection?:StyleSelection;
}): Promise<CreationResolvedResources> {
  const {signal,stage,check}=input;
  const maximumBytes = input.max_context_bytes ?? 256 * 1024;
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 1 || maximumBytes > 256 * 1024) throw Error("context_limit");
  const query = input.query?.trim();
  if (query && new TextEncoder().encode(query).byteLength > 2048) throw Error("creation_resource_query_limit");
  const explicit=structuredClone(input.selections), scope=structuredClone(input.scope);
  signal.throwIfAborted();
  const host = await input.sources();
  await check();
  const access = { actor: "agent" as const, task_scope: scope, allow_global: true };
  const reader = new CreationResourceSourceReader({ toolkit: host.toolkit, bytesDigest: host.bytesDigest });
  const pages: CreationAppliedResourceV1[] = [], diagnostics: CreationResourceContextIssue[] = [];
  const stylePins: ResourceRevisionRef[] = [];
  let resolvedRoot:ResourceRevisionRef|undefined;
  const selections: { request: import("@onepix/library-management").ResourceSelectionRequest; ref: CreationAppliedResourceV1["ref"]; admittedStyle?:boolean }[] = [];
  const readiness=input.readiness?creationResourceSelectionIntentSchema.parse(input.readiness):undefined;
  const readinessChoices=currentCreationResourceChoices(readiness);
  const resolver=new ResourceSelectionResolver({catalog:host.catalog,owners:host.repositories});
  const recheckIntent=async()=>{if(readiness&&!input.readinessCommitted)for(const chosen of readinessChoices)unwrapResource(await resolver.recheck(access,chosen.observation));};
  await recheckIntent();
  const omittedStyles=new Set<string>();
  const omitUnpreparedStyle=async(ref:ResourceRevisionRef)=>{
    if(input.purpose!=="context"||!readiness)return false;
    const system=host.inventory.isSystemId(ref.kind,ref.id);
    const exact=system?unwrapResource(await host.repositories.style.readVersion(access,ref)):undefined;
    const current=system?(exact?{content:exact.content,state:exact.recorded_state}:undefined):unwrapResource(await host.repositories.style.get(access,{kind:"style",id:ref.id,scope:ref.scope}));
    const bound=input.boundResources?.some(binding=>[binding.ref,...(binding.dependencies??[])].some(pin=>sameResourceRevision(pin,ref)));
    // A retired package source cannot supply guidance or rendering authority,
    // but its original work binding must not block unrelated maintenance.
    const missingBoundSystem=!current&&input.readinessCommitted&&bound&&system;
    if(!current&&!missingBoundSystem||current&&(!sameResourceRevision(current.state.ref,ref)||current.state.status.lifecycle!=="live"))throw Error("creation_resource_selection_unavailable");
    if(current){
      const neverPreparedSystem=system&&current.state.state_revision===0&&current.state.status.validation.state==="unverified"&&current.state.status.effective_ref===null;
      if(!current.state.status.requested_enabled&&!neverPreparedSystem)throw Error("creation_resource_selection_unavailable");
      if(current.state.status.effective_ref&&sameResourceRevision(current.state.status.effective_ref,ref)&&current.state.status.validation.state==="passed"&&["ready","not_required"].includes(current.state.status.projection.state))return false;
    }
    diagnostics.push("style:preparation_pending:original rendering readiness is unavailable; ordinary maintenance may continue");
    omittedStyles.add(canonicalCreationValue(ref));return true;
  };
  if(!input.boundResources?.some(binding=>binding.ref.kind==="style"&&!binding.target_shot_id)&&readiness?.rendering_fallback&&!await omitUnpreparedStyle(readiness.rendering_fallback)){
    if(!input.prepareResource)throw Error("creation_rendering_fallback_requires_admission");
    await input.prepareResource(readiness.rendering_fallback);stylePins.push(readiness.rendering_fallback);
  }
  const adopted=input.boundResources??[];
  const adoptedStyle=!hasStyleComponentSelection(explicit.style)?adopted.find(binding=>binding.ref.kind==="style"&&!binding.target_shot_id):undefined;
  const boundStyle=input.boundStyleSelection;
  const selection=[explicit.style,boundStyle].find(hasStyleComponentSelection)??(adoptedStyle?{schema_version:1 as const,preset:{...adoptedStyle.ref,kind:"style" as const}}:undefined)??explicit.style??boundStyle;
  const selectedStyle=selection?{...styleComponentSelection(selection),...styleFontOverrides(readiness?.style_selection,boundStyle,explicit.style)}:undefined;
  const neutralStyle=selectedStyle?.preset===null?(await host.inventory.headers()).find(header=>header.metadata.ref.id==="onepix-neutral")?.metadata.ref:undefined;
  const requests = (["style", "skill", "knowledge"] as const).flatMap<import("@onepix/library-management").ResourceSelectionRequest>(kind => {
    const explicitRefs=kind==="knowledge"?explicit.knowledge:kind==="skill"?explicit.skills:[];
    const bound=kind==="style"?adoptedStyle?[adoptedStyle.ref,...(adoptedStyle.dependencies??[])]:[]:adopted.filter(binding=>binding.ref.kind===kind).map(binding=>binding.ref);
    const refs=explicitRefs.length?explicitRefs:bound;
    if(kind==="style"&&selectedStyle){
      const root=selectedStyle.preset??neutralStyle??adoptedStyle?.ref??readiness?.style_root??readiness?.rendering_fallback;
      const inherited:import("@onepix/library-management").ResourceSelectionRequest[]=selectedStyle.preset===undefined&&!root&&!readiness?[{kind:"default",resource_kind:"style",purpose:CREATION_RESOURCE_DEFAULT_PURPOSE}]:[];
      return [...inherited,...[...(root?[root]:[]),...styleSelectionReferences(selectedStyle)].filter((ref,i,all)=>all.findIndex(other=>sameResourceRevision(other,ref))===i).map(ref=>({kind:"exact" as const,ref}))];
    }
    if(refs.length)return refs.map(ref=>({kind:"exact" as const,ref}));
    if(readiness)return readinessChoices.flatMap(choice=>choice.observation.selection?.ref.kind===kind?[{kind:"exact" as const,ref:choice.observation.selection.ref}]:[]);
    return [{kind:"default",resource_kind:kind,purpose:CREATION_RESOURCE_DEFAULT_PURPOSE}];
  });
  for (const request of requests) {
    signal.throwIfAborted();
    const kind=request.kind === "exact" ? request.ref.kind : request.resource_kind;
    if (kind === "skill" && input.planner_skill_guidance) continue;
    if(kind==="style"&&request.kind==="exact"&&await omitUnpreparedStyle(request.ref))continue;
    const admittedStyle=input.prepareResource && request.kind==="exact" && ["style","knowledge"].includes(request.ref.kind)?await input.prepareResource(request.ref)===true&&kind==="style":false;
    const choice = admittedStyle&&request.kind==="exact"?{status:"ok" as const,value:{ref:request.ref,from:{kind:"exact" as const}}}:await reader.select(access, request);
    signal.throwIfAborted();
    if (choice.status === "error") {
      if(request.kind === "exact") throw Error("creation_resource_selection_unavailable");
      if (choice.error.code !== "revision_conflict" && choice.error.code !== "not_found") throw Error("creation_resource_context_unavailable");
      diagnostics.push(`${kind}:default_inactive:use resources.get-default with purpose creation and reselect an effective resource`);
      continue;
    }
    if (!choice.value) continue;
    const ref = choice.value.ref;
    if(kind==="style"&&!resolvedRoot&&(request.kind==="default"||request.kind==="exact"&&(selectedStyle?.preset&&sameResourceRevision(ref,selectedStyle.preset)||neutralStyle&&sameResourceRevision(ref,neutralStyle))))resolvedRoot=ref;
    if(kind==="skill"){
      const structural=new SkillResourceOwner({...host.ownerDependencies.skill,files:host.files,bytesDigest:host.bytesDigest,runtime:{snapshot:async()=>{throw Error("Structural Skill read cannot resolve invocation authority");}}});
      let guidance;
      try{guidance=await readSkillGuidance(access,[ref],structural);}
      catch(error){if(request.kind==="exact")throw Error(`creation_resource_skill_unavailable: ${error instanceof Error?error.message:"Exact method unavailable"}`);diagnostics.push("skill:default_capability_unavailable:actual task grants or exact dependencies are unavailable");continue;}
      for(const source of guidance)if(!sameResourceRevision(source.ref,ref)&&!requests.some(request=>request.kind==="exact"&&sameResourceRevision(request.ref,source.ref)))requests.push({kind:"exact",ref:source.ref});
      if(input.purpose!=="selection"){
        const runtime=new TaskBoundSkillRuntime({bytesDigest:host.bytesDigest,sources:skillInvocationSources(structural,{isSystemId:host.inventory.isSystemId,assert:host.readiness.assert}),resolveGrants:input.skillGrants??(async()=>undefined)});
        try{await runtime.snapshot(access,[ref]);}
        catch(error){if(!(error instanceof ResourceOwnerError)||error.failure.code!=="validation_failed")throw error;diagnostics.push("skill:execution_unavailable:method guidance is readable; actual actions require current task grants");}
      }
      signal.throwIfAborted();await check();
    }
    // Applicability belongs to the exact selected version (including last-good), never a newer candidate.
    const version = unwrapResource<ResourceOwnedRevision<unknown> | undefined>(await host.repositories[kind].readRevision(access, ref));
    signal.throwIfAborted();
    if (!version || !sameResourceRevision(version.metadata.ref, ref)) throw Error("creation_resource_context_changed");
    // A selected Style is a work binding even when its guidance applies at a later stage.
    // It must still pass the same final trusted-selection recheck as a read page.
    if (kind === "style" && request.kind === "exact") {
      stylePins.push(ref);
      selections.push({ request, ref,admittedStyle });
    }
    const stages = version.metadata.applicability.stages;
    if (stages.length && (!stage || !stages.includes(stage))) {
      diagnostics.push(`${kind}:stage_not_applicable:${request.kind} omitted at this stage; use resources.get-default with purpose creation to inspect`);
      continue;
    }
    const add = async (source: CreationResourceSource, offset: number, limit = 32768, targetRef=ref) => {
      signal.throwIfAborted();
      const page = unwrapResource(await reader.read(access, { ref:targetRef, source, offset, limit }));
      signal.throwIfAborted();
      const previous=pages.find(previous=>sameResourceRevision(previous.ref,page.ref)&&canonicalCreationValue(previous.source)===canonicalCreationValue(page.source)&&previous.offset===page.offset);
      if(previous){if(canonicalCreationValue(previous)!==canonicalCreationValue(page))throw Error("creation_resource_context_changed");return previous;}
      // Bound the exact serialized envelope only after identical ranges are deduplicated.
      try { parseCreationAppliedResources([...pages, page]); if(new TextEncoder().encode(canonicalCreationValue([...pages,page])).byteLength>maximumBytes)throw Error("context_limit"); } catch { throw Error("context_limit"); }
      pages.push(page);
      return page;
    };
    if (kind === "knowledge" && (query || input.knowledge_content === "directory")) {
      if (input.knowledge_content !== "directory") {
        const relevant = await readRelevantKnowledge({ host, access, ref, query: query!, ...(stage ? { stage } : {}), signal, check });
        for (const page of relevant.pages) await add(page.source, page.offset, Math.max(4, (page.next_offset ?? page.total_bytes) - page.offset), page.ref);
        for (const documentRef of relevant.refs) if (!selections.some(value => sameResourceRevision(value.ref, documentRef))) selections.push({ request: { kind: "exact", ref: documentRef }, ref: documentRef });
      }
      selections.push({ request, ref });
      continue;
    }
    const primary = kind === "skill" ? { kind: "skill_file" as const, path: "SKILL.md" } : { kind: "body" as const };
    let page = await add(primary, 0);
    if (query && (kind === "style" || kind === "skill")) while (page.next_offset !== undefined) page = await add(primary, page.next_offset);
    if (kind === "knowledge") {
      // Complete bounded metadata is required to enumerate real sections. Other bodies/methods remain honest excerpts.
      let bodyText = page.text;
      while (page.next_offset !== undefined) { page = await add(primary, page.next_offset); bodyText += page.text; }
      const body = knowledgeResourceBodySchema.parse(JSON.parse(bodyText));
      if (body.subtype === "document") {
        // At most four initial 8 KiB section pages. The body retains every remaining section ref for read tools.
        for (const section of body.sections.slice(0, 4)) await add({ kind: "knowledge_section", section_id: section.id }, 0, 8192);
      }else{
        let cursor:import("@onepix/domain").ResourceCatalogCursor|undefined;
        let catalogPages=0;
        do{
          signal.throwIfAborted();if(++catalogPages>16)throw Error("context_limit");
          const directory=unwrapResource(await reader.discover(access,{scope:access.task_scope,kinds:["knowledge"],query:"",lifecycle:"live",defaults_only:false,limit:64,...(cursor?{cursor}:{})}));
          for(const item of directory.items){
            const document=unwrapResource(await host.knowledge.readRevision(access,item.ref));
            if(document?.body.subtype!=="document"||!sameResourceRevision(document.body.collection,ref))continue;
            unwrapResource(await reader.select(access,{kind:"exact",ref:item.ref}));
            let documentPage=await add({kind:"body"},0,32768,item.ref);
            while(documentPage.next_offset!==undefined)documentPage=await add({kind:"body"},documentPage.next_offset,32768,item.ref);
            for(const section of document.body.sections.slice(0,4))await add({kind:"knowledge_section",section_id:section.id},0,8192,item.ref);
            selections.push({request:{kind:"exact",ref:item.ref},ref:item.ref});
          }
          cursor=directory.next_cursor;
        }while(cursor);
      }
    }
    if (!(kind === "style" && request.kind === "exact")) selections.push({ request, ref });
  }
  // Pinned package Styles reverify their exact admitted proof; ordinary choices retain current-head eligibility.
  for (const selected of selections) {
    if(selected.admittedStyle){if(await input.prepareResource?.(selected.ref)!==true)throw Error("creation_resource_context_changed");continue;}
    const current = await reader.select(access, selected.request);
    if (current.status !== "ok" || !current.value || !sameResourceRevision(current.value.ref, selected.ref)) throw Error("creation_resource_context_changed");
    unwrapResource(await reader.select(access, { kind: "exact", ref: selected.ref }));
  }
  await recheckIntent();
  // Omission is only this context's observation; a changed or now-ready source
  // must be reconsidered on a fresh boundary, never silently adopted here.
  for(const value of omittedStyles){const ref=resourceRevisionRefSchema.parse(JSON.parse(value));if(!await omitUnpreparedStyle(ref))throw Error("creation_resource_context_changed");}
  await check();
  // Also exercise the shared text-free contract here; journal/admission use precisely this conversion.
  pages.forEach(creationAppliedResourceProof);
  const root=adoptedStyle?.ref??readiness?.style_root??resolvedRoot??(explicit.style?(await host.inventory.headers()).find(header=>header.metadata.ref.id==="onepix-neutral")?.metadata.ref:undefined);
  const pinned=root&&!omittedStyles.has(canonicalCreationValue(root))?await resolveCreationStylePins(host,access,root,selectedStyle??readiness?.style_selection):undefined;
  await check();
  return { pages: parseCreationAppliedResources(pages), diagnostics:[...new Set(diagnostics)], stylePins:pinned?.stylePins??stylePins, ...(root?{styleRoot:root}:{}), ...(pinned?{styleSelection:pinned.styleSelection}:{} ) };
}
