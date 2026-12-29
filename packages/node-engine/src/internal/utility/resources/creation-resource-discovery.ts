import { creationManagedResourceDirectorySchema, type CreationManagedResourceDirectory } from "@onepix/agent-contracts";
import type { SkillDiscoveryEntry } from "@onepix/dsh-integration";
import {unwrapResource,canonicalCreationValue,requireOwnerScope,snapshotResourceAccessContext,assetCatalogPageSchema,type AssetCatalogPageV1,type ResourceAccessContext} from "@onepix/application";
import {CreationResourceSourceReader,ResourceSelectionResolver,readSkillGuidance,SkillResourceOwner} from "@onepix/library-management";
import {creationDocumentSchema,currentTaskComposition,sameResourceRevision,styleComponentSelection,styleSelectionReferences,type CreationDocumentV2,type TaskSessionV1,type ResourceRevisionRef,type ResourceCatalogCursor,type TaskSourceSelections,type CreationStage,type AssetCatalogQueryV1,type ResourceScope,sameResourceScope} from "@onepix/domain";
import {resolveCreationStylePins} from "../task-session/creation-resources.js";
import type {createDesktopCreationResourceSources} from "./sources.js";
type Sources=Awaited<ReturnType<typeof createDesktopCreationResourceSources>>;
/** Metadata only; a directory entry neither adopts content nor grants its actions. */
export async function readCreationResourceDirectory(sources:Sources,access:ResourceAccessContext,signal:AbortSignal){
 signal.throwIfAborted();
 const page=unwrapResource(await sources.catalog.list(access,{scope:access.task_scope,kinds:["knowledge","skill","style"],query:"",lifecycle:"live",defaults_only:false,limit:16}));
 signal.throwIfAborted();return page;
}
export interface CreationManagedDiscoveryOptions {
 readonly query?: string;
 readonly kinds?: readonly (ResourceRevisionRef["kind"] | "media")[];
 readonly limit?: number;
 readonly cursor?: ResourceCatalogCursor | string;
 readonly selections?: TaskSourceSelections;
 readonly stage?: CreationStage;
 /** Host-owned query with fresh scope/path checks; never a model supplied inventory. */
 readonly assets?: (queries: readonly AssetCatalogQueryV1[], signal: AbortSignal) => Promise<{page:AssetCatalogPageV1;index:number;scopes:readonly ResourceScope[]}>;
}
/** Small per-owner pages prevent one large library from hiding other resources or media. Continue each exact query/cursor independently. */
export async function readCreationManagedResourceDirectory(sources:Sources,rawAccess:ResourceAccessContext,signal:AbortSignal,rawOptions:CreationManagedDiscoveryOptions={}):Promise<CreationManagedResourceDirectory>{
 const access=snapshotResourceAccessContext(rawAccess),{assets,...raw}=rawOptions,options=structuredClone(raw);
 const kinds=options.kinds??["style","knowledge","skill","media"];
 if(!kinds.length||kinds.length>4||new Set(kinds).size!==kinds.length||kinds.some(kind=>!["style","knowledge","skill","media"].includes(kind)))throw Error("creation_discovery_kinds_invalid");
 const requestedLimit=options.limit??16;
 if(!Number.isSafeInteger(requestedLimit)||requestedLimit<1||requestedLimit>16||options.cursor&&kinds.length!==1)throw Error("creation_discovery_page_invalid");
 const query=(options.query??"").trim();if(new TextEncoder().encode(query).byteLength>2048)throw Error("creation_discovery_query_limit");
 const stopWords=new Set(["please","create","video","using","with","from","make","that","this","film","into","want","have"]);
 // Split common Chinese request/function phrases, never resource-specific vocabulary.
 // Keep the original phrase first so names containing these words still match exactly.
 const chunks=query.replace(/(?:请(?:帮我)?|帮我|制作|创作|创建|生成|一(?:个|部|段)|使用|采用|运用|呈现|以及|并且|然后|视频|影片|短片|电影|用|的|和|与)/gu," ");
 const terms=[...new Set((chunks.match(/[\p{L}\p{N}]+/gu)??[]).filter(word=>(word.length>=3||word.length>=2&&/\p{Script=Han}/u.test(word))&&!stopWords.has(word.toLowerCase())))].sort((a,b)=>b.length-a.length).slice(0,3);
 const searches=!options.kinds&&query?[...new Set([query,...terms,""])]:[query];
 const directory:CreationManagedResourceDirectory={schema_version:1,scope:access.task_scope,items:[],coverage:[],continuation_tool:"resources.discover"};
 const resolver=new ResourceSelectionResolver({catalog:sources.catalog,owners:sources.repositories});
 signal.throwIfAborted();
 const pages=kinds.map((kind,index)=>({kind,limit:Math.floor(requestedLimit/kinds.length)+(index<requestedLimit%kinds.length?1:0)})).filter(item=>item.limit>0);
 if(options.cursor&&(typeof options.cursor==="string")!==(pages[0]!.kind==="media"))throw Error("creation_discovery_cursor_kind");
 const cursor=typeof options.cursor==="string"?undefined:options.cursor;
 const groups=pages.flatMap(({kind,limit})=>kind==="media"?[]:[searches.map(query=>({
   scope:access.task_scope,kinds:[kind],query,lifecycle:"live" as const,defaults_only:false,limit,...(cursor?{cursor}:{}),
 }))]);
 const results=groups.length?unwrapResource(await sources.catalog.listFirstByGroup(access,groups)):[];
 let groupIndex=0;
 for(const {kind,limit} of pages){
  signal.throwIfAborted();
  if(kind==="media"){
   if(!assets){directory.coverage.push({kind,query,page_size:limit,returned_count:0,availability:"unavailable"});continue;}
   if(options.cursor&&typeof options.cursor!=="string")throw Error("creation_discovery_cursor_kind");
   const cursor=options.cursor??null;
   const queries:AssetCatalogQueryV1[]=[...new Set(searches.map(search=>search.slice(0,128)))].map(name=>({
    schema_version:1,...(name?{name,match:"semantic" as const}:{}),limit,cursor,required_views:[],
   }));
   const found=await assets(queries,signal);
   signal.throwIfAborted();
   const matched=queries[found.index];
   if(!matched)throw Error("creation_discovery_page_missing");
   const actualQuery=matched.name??"",page=assetCatalogPageSchema.parse(found.page);
   if(page.items.length>limit)throw Error("creation_discovery_page_exceeded");
   for(const item of page.items){
    if(!found.scopes.some(scope=>sameResourceScope(scope,item.version.scope)))throw Error("asset_source_scope_denied");
    const ready=item.availability==="available"&&item.adoptable;
    const reason=!item.selected?"not_current":!ready?"not_ready":query&&!actualQuery?"not_relevant":"eligible";
    directory.items.push({managed_reference:{kind:"asset",ref:item.version},name:item.name,summary:[item.media.map(media=>media.kind).join(", "),item.match?.terms.join(", ")].filter(Boolean).join(" · "),status:"discovered",ready,automatic_candidate:reason==="eligible",candidate_reason:reason});
   }
   directory.coverage.push({kind,query:actualQuery,page_size:limit,returned_count:page.items.length,availability:"available",...(page.cursor?{next_cursor:page.cursor}:{})});continue;
  }
  const result=results[groupIndex++];
  if(!result)throw Error("creation_discovery_page_missing");
  const actualQuery=searches[result.index]!,page=result.page;
  if(page.items.length>limit)throw Error("creation_discovery_page_exceeded");
  const observed=unwrapResource(await resolver.observe(access,{kind:"default",resource_kind:kind,purpose:"creation"}));
  const explicitRefs=kind==="knowledge"?options.selections?.knowledge:kind==="skill"?options.selections?.skills:undefined;
  const skills: (SkillDiscoveryEntry & { itemIndex: number })[] = [];
  for(const item of page.items){
   requireOwnerScope(access,item.ref.scope);
   const ready=item.status.lifecycle==="live"&&item.status.requested_enabled&&Boolean(item.status.effective_ref&&sameResourceRevision(item.status.effective_ref,item.ref))&&item.status.validation.state==="passed"&&["ready","not_required"].includes(item.status.projection.state);
   const style=options.selections?.style;
   const selectedStyle=style&&(styleSelectionReferences(style).some(ref=>sameResourceRevision(ref,item.ref))||style.preset===null&&item.ref.id==="onepix-neutral"||style.preset===undefined&&(observed.selection?sameResourceRevision(observed.selection.ref,item.ref):item.ref.id==="onepix-neutral"));
   const selected=explicitRefs?.length?explicitRefs.some(ref=>sameResourceRevision(ref,item.ref)):kind==="style"&&style?Boolean(selectedStyle):true;
   const preferred=Boolean(explicitRefs?.length||kind==="style"&&style||observed.selection&&sameResourceRevision(observed.selection.ref,item.ref));
   const reason=!ready?"not_ready":!selected?"explicit_selection":observed.automatic_context_suppressed&&!explicitRefs?.length&&!(kind==="style"&&style)?"automatic_context_suppressed":item.applicability.stages.length&&(!options.stage||!item.applicability.stages.includes(options.stage))?"stage_not_applicable":query&&!actualQuery&&!preferred?"not_relevant":"eligible";
   directory.items.push({managed_reference:{kind:"resource",ref:item.ref},name:item.name,summary:item.summary,status:"discovered",ready,automatic_candidate:reason==="eligible",candidate_reason:reason});
   if(kind==="skill" && reason==="eligible") {
    skills.push({
     itemIndex: directory.items.length - 1, id: item.ref.id,
     priority: explicitRefs?.length ? "explicit" : preferred ? "default" : item.ref.scope.kind,
     description: item.summary || item.name, whenToUse: item.applicability.condition,
    });
   }
  }
  if(skills.length) {
   const { discoverSkills } = await import("@onepix/dsh-integration");
   const recommended = await discoverSkills(skills, signal);
   for(const [position, skill] of skills.entries()) {
    const item = directory.items[skill.itemIndex]!;
    const match = recommended.get(position);
    if(!match) {
     item.automatic_candidate = false;
     item.candidate_reason = "skill_shadowed";
    } else if(match.whenToUse) item.when_to_use = match.whenToUse;
   }
  }
  unwrapResource(await resolver.recheck(access,observed));
  directory.coverage.push({kind,query:actualQuery,page_size:limit,returned_count:page.items.length,total_count:page.total_count,availability:"available",...(page.next_cursor?{next_cursor:page.next_cursor}:{})});
 }
 signal.throwIfAborted();
 // Optional skill routing hints must never displace exact refs or cursors.
 if(directory.items.some(item => item.when_to_use)) {
  const withHints = creationManagedResourceDirectorySchema.safeParse(directory);
  if(withHints.success)return withHints.data;
  for(const item of directory.items) delete item.when_to_use;
 }
 return creationManagedResourceDirectorySchema.parse(directory);
}
/** Rechecked by the existing original mutation admission, including immediately before CAS. */
export async function validateCreationResourceBindings(host:Sources,task:TaskSessionV1,from:CreationDocumentV2,raw:CreationDocumentV2,signal:AbortSignal){
 from=creationDocumentSchema.parse(from);
 const proposed=creationDocumentSchema.parse(raw),explicit=currentTaskComposition(task.agent_composition)!.source_selections;
 signal.throwIfAborted();
 const protectedTitleFont = explicit.style?.title_font;
 if (protectedTitleFont !== undefined && proposed.style_selection?.title_font !== protectedTitleFont) throw Error("creation_resource_explicit_title_font");
 const selectionPins = (doc: CreationDocumentV2) => styleComponentSelection(doc.style_selection);
 const sameSelectionPins = canonicalCreationValue(selectionPins(from)) === canonicalCreationValue(selectionPins(proposed));
 if (sameSelectionPins && canonicalCreationValue(from.resource_bindings) === canonicalCreationValue(proposed.resource_bindings)) return;
 const access={actor:"agent" as const,task_scope:task.project_id?{kind:"project" as const,project_id:task.project_id}:{kind:"global" as const},allow_global:true};
 const resolver=new ResourceSelectionResolver({catalog:host.catalog,owners:host.repositories});
 const style=(doc:CreationDocumentV2)=>({bindings:doc.resource_bindings.filter(b=>b.ref.kind==="style"),selection:selectionPins(doc)});
 if(explicit.style&&canonicalCreationValue(style(from))!==canonicalCreationValue(style(proposed)))throw Error("creation_resource_explicit_selection");
 if(canonicalCreationValue(style(from))!==canonicalCreationValue(style(proposed))){
  const roots=proposed.resource_bindings.filter(binding=>binding.ref.kind==="style"&&!binding.target_shot_id),preset=proposed.style_selection?.preset;
  if(roots.length>1||proposed.style_selection&&roots.length!==1||preset&&roots[0]&&!sameResourceRevision(roots[0].ref,preset)||preset===null&&roots[0]?.ref.id!=="onepix-neutral")throw Error("creation_resource_style_root_mismatch");
 }
 const structural=new SkillResourceOwner({...host.ownerDependencies.skill,files:host.files,bytesDigest:host.bytesDigest,runtime:{snapshot:async()=>{throw Error("Guidance grants no execution");}}});
 const checks: (()=>Promise<unknown>)[]=[];
 for(const binding of proposed.resource_bindings){
  signal.throwIfAborted();
  if(from.resource_bindings.some(old=>canonicalCreationValue(old)===canonicalCreationValue(binding))&&(binding.ref.kind!=="style"||sameSelectionPins))continue;
  const selected=binding.ref.kind==="knowledge"?explicit.knowledge:binding.ref.kind==="skill"?explicit.skills:[];
  if(selected.length&&!selected.some(ref=>sameResourceRevision(ref,binding.ref)))throw Error("creation_resource_explicit_selection");
  if(!selected.length&&!(binding.ref.kind==="style"&&explicit.style)){
   const observed=unwrapResource(await resolver.observe(access,{kind:"default",resource_kind:binding.ref.kind,purpose:"creation"}));
   if(observed.automatic_context_suppressed)throw Error("creation_resource_automatic_context_suppressed");
   checks.push(async()=>unwrapResource(await resolver.recheck(access,observed)));
  }
  const exact=async()=>{
   for(const ref of [binding.ref,...(binding.dependencies??[])]){signal.throwIfAborted();unwrapResource(await resolver.resolve(access,{kind:"exact",ref}));if(host.inventory.isSystemId(ref.kind,ref.id))await host.readiness.assert(ref);}
  };
  await exact();checks.push(exact);
  const source=unwrapResource<import("@onepix/application").ResourceOwnedRevision<unknown>|undefined>(await host.repositories[binding.ref.kind].readRevision(access,binding.ref));if(!source)throw Error("creation_resource_source_missing");
  const expected=binding.ref.kind==="style"?(await resolveCreationStylePins(host,access,binding.ref,binding.target_shot_id?undefined:proposed.style_selection)).stylePins.filter(ref=>!sameResourceRevision(ref,binding.ref)):binding.ref.kind==="skill"?(await readSkillGuidance(access,[binding.ref],structural)).filter(source=>!sameResourceRevision(source.ref,binding.ref)).map(source=>source.ref):source.metadata.dependencies;
  if(expected.length!==(binding.dependencies??[]).length||expected.some(ref=>!binding.dependencies?.some(pin=>sameResourceRevision(pin,ref))))throw Error("creation_resource_dependency_mismatch");
 }
 for(const check of checks)await check();signal.throwIfAborted();
}

// Discovery is constrained by the original task's exact selections, enabled
// versions, stage and DSH priority. Read method text only. No Skill actions.
export async function readSpecialistMethod(host:Sources,access:ResourceAccessContext,signal:AbortSignal,
    {id,selections,stage}:{id:string;selections:TaskSourceSelections;stage?:CreationStage}){
  const query = id==="film-directing"?"导演":id==="cinematography"?"摄影":id==="screenwriting"?"编剧":undefined;
  if(!query)return;
  const directory=await readCreationManagedResourceDirectory(host,access,signal,{
    kinds:["skill"],query,selections,...(stage?{stage}:{}),
  });
  const ref=directory.items.find(item=>item.automatic_candidate && item.managed_reference.kind==="resource" &&
    item.managed_reference.ref.kind==="skill" && item.managed_reference.ref.id===id)?.managed_reference;
  if(ref?.kind!=="resource")return;
  const reader=new CreationResourceSourceReader({toolkit:host.toolkit,bytesDigest:host.bytesDigest});
  const page=unwrapResource(await reader.read(access,{ref:ref.ref,source:{kind:"skill_file",path:"SKILL.md"},offset:0,limit:8192}));
  signal.throwIfAborted();
  if(!sameResourceRevision(page.ref,ref.ref))throw Error("creation_resource_context_changed");
  return page;
}
