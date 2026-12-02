import { expect, it } from "vitest";
import { creationFixture } from "../../../../packages/application/test/creation-fixture.js";
import { unwrapResource } from "@onepix/application";
import { creationStyleBindings, creationStyleBindingsCoverIntent, rebindCreationStyles, retainedCreationStyleRoot, resolveCreationStylePins } from "../../src/utility/task-session/creation-resources.js";
import { readCreationManagedResourceDirectory, validateCreationResourceBindings } from "../../../../packages/node-engine/src/internal/utility/resources/creation-resource-discovery.js";
import { resourceRefSchema, type StyleSelection, type TaskSessionV1 } from "@onepix/domain";
const ref=(id:string)=>({kind:"style" as const,id,scope:{kind:"global" as const},revision:0,digest:"a".repeat(64)});
const previous:StyleSelection={schema_version:1,preset:ref("old"),components:{layout:ref("old.layout"),brand:ref("old.brand"),art:null,camera:null}};
const metadata={agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}}} as unknown as TaskSessionV1;

it("admits a local title-font suggestion without changing an explicitly selected preset or resolving resources again", async () => {
 const from={...creationFixture(),resource_bindings:[{ref:ref("old")}],style_selection:previous};
 const task={...metadata,agent_composition:{schema_version:3 as const,source_selections:{knowledge:[],skills:[],style:previous}}};
 const proposed={...from,revision:from.revision+1,style_selection:{...previous,title_font:"smiley-sans" as const}};
 await expect(validateCreationResourceBindings({} as never,task,from,proposed,new AbortController().signal)).resolves.toBeUndefined();
});

it("preserves a manually selected title font while allowing a requested change to an earlier Agent choice", async () => {
 const style={...previous,title_font:"noto-sans-sc" as const};
 const from={...creationFixture(),resource_bindings:[{ref:ref("old")}],style_selection:style};
 const proposed={...from,revision:from.revision+1,style_selection:{...previous,title_font:"smiley-sans" as const}};
 const task={...metadata,agent_composition:{schema_version:3 as const,source_selections:{knowledge:[],skills:[],style}}};
 await expect(validateCreationResourceBindings({} as never,task,from,proposed,new AbortController().signal)).rejects.toThrow("creation_resource_explicit_title_font");
 await expect(validateCreationResourceBindings({} as never,metadata,from,proposed,new AbortController().signal)).resolves.toBeUndefined();
});
it("checks global style intent independently of retained non-style bindings",()=>{
 const style=ref("preset"),dependency=ref("preset.layout");
 const intent={schema_version:1 as const,choices:[],rendering_fallback:null,style_root:style,style_pins:[style,dependency]};
 const bindings=[{ref:{...ref("source"),kind:"knowledge" as const}},{ref:style,dependencies:[dependency]}];
 expect(creationStyleBindingsCoverIntent(bindings,intent)).toBe(true);
 expect(creationStyleBindingsCoverIntent([{ref:style}],intent)).toBe(false);
 expect(creationStyleBindingsCoverIntent([...bindings,{ref:ref("unexpected")}],intent)).toBe(false);
 expect(creationStyleBindingsCoverIntent([{ref:style,dependencies:[dependency],target_shot_id:"shot_1"}],intent)).toBe(false);
 expect(creationStyleBindingsCoverIntent([...bindings,{ref:style,dependencies:[dependency],target_shot_id:"shot_1"}],intent)).toBe(false);
});
it("replaces pinned components when a new preset is selected",()=>{
 const document={...creationFixture(),resource_bindings:[{ref:ref("old")}],style_selection:previous};
 const selection:StyleSelection={schema_version:1,preset:ref("new"),components:{layout:ref("new.layout"),brand:ref("new.brand"),art:null,camera:null}};
 const changed=rebindCreationStyles(document,{pages:[],diagnostics:[],styleRoot:ref("new"),stylePins:[ref("new"),ref("new.layout"),ref("new.brand")],styleSelection:selection});
 expect(changed.style_selection).toEqual(selection);
 expect(changed.resource_bindings[0]?.dependencies).toEqual([ref("new.layout"),ref("new.brand")]);
});
it("retains an exact subtitle font and untouched formatting when changing the selected style",()=>{
 const pin={kind:"system" as const,name:"Songti SC",resource:resourceRefSchema.parse({schema_version:1,id:`res_${"a".repeat(26)}`,task_id:"task_1",digest:"b".repeat(64)})};
 const document={...creationFixture(),resource_bindings:[{ref:ref("old")}],style_selection:{...previous,subtitle_font_pin:pin,title_typography:{size_px:56},subtitle_typography:{size_px:30,color:"#123456"}}};
 const selection:StyleSelection={schema_version:1,preset:ref("new"),subtitle_typography:{color:"#654321"}};
 const changed=rebindCreationStyles(document,{pages:[],diagnostics:[],styleRoot:ref("new"),stylePins:[ref("new")],styleSelection:selection});
 expect(changed.style_selection).toEqual({...selection,subtitle_font_pin:pin,title_typography:{size_px:56},subtitle_typography:{size_px:30,color:"#654321"}});
});
it("preserves the pinned component selection when readiness only edits typography for the same style root",()=>{
 const document={...creationFixture(),resource_bindings:[{ref:ref("old")}],style_selection:previous};
 const changed=rebindCreationStyles(document,{pages:[],diagnostics:[],styleRoot:ref("old"),stylePins:[ref("old")],styleSelection:{schema_version:1,subtitle_typography:{size_px:30}}});
 expect(changed.style_selection).toEqual({...previous,subtitle_typography:{size_px:30}});
});
it("does not retain stale components when an older readiness producer supplies a changed root",()=>{
 const changed=rebindCreationStyles({...creationFixture(),resource_bindings:[{ref:ref("old")}],style_selection:previous},{pages:[],diagnostics:[],styleRoot:ref("new"),stylePins:[ref("new")]});
 expect(changed.style_selection).toBeUndefined();
});
it("retains the unique work root for unchanged task selections rather than following a new default",()=>{
 const document={...creationFixture(),resource_bindings:[{ref:ref("old")}],style_selection:previous};
 expect(retainedCreationStyleRoot(metadata,metadata,document)).toEqual(ref("old"));
 const next={...metadata,agent_composition:{schema_version:3 as const,source_selections:{knowledge:[],skills:[],style:{schema_version:1 as const,preset:ref("new")}}}};
 expect(retainedCreationStyleRoot(metadata,next,document)).toBeUndefined();
 expect(retainedCreationStyleRoot(metadata,metadata,{...document,resource_bindings:[...document.resource_bindings,{ref:ref("ambiguous")}]})).toBeUndefined();
 expect(rebindCreationStyles(document,{pages:[],diagnostics:[],styleRoot:ref("old"),stylePins:[ref("old")]}).style_selection).toEqual(previous);
});

it("retains an explicit style root when a new intent changes only text formatting",()=>{
 const document={...creationFixture(),resource_bindings:[{ref:ref("old")}],style_selection:previous};
 const task={...metadata,agent_composition:{schema_version:3 as const,source_selections:{knowledge:[],skills:[],style:previous}}};
 const next={...task,agent_composition:{...task.agent_composition,source_selections:{...task.agent_composition.source_selections,style:{...previous,subtitle_typography:{italic:true}}}}};
 expect(retainedCreationStyleRoot(task,next,document)).toEqual(ref("old"));
});

it("re-observes an inherited automatic style when a fresh creation intent is submitted",()=>{
 const root=ref("old"),document={...creationFixture(),resource_bindings:[{ref:root}],style_selection:previous};
 const automatic={schema_version:1 as const,choices:[{
  request:{kind:"default" as const,resource_kind:"style" as const,purpose:"creation"},
  observation:{observations:[],automatic_context_suppressed:false},
 }],rendering_fallback:root,style_root:root};
 expect(retainedCreationStyleRoot(metadata,metadata,document,automatic)).toBeUndefined();
 const authored={...document,resource_bindings:[{ref:ref("authored")}]};
 expect(retainedCreationStyleRoot(metadata,metadata,authored,automatic)).toEqual(ref("authored"));
 const explicit={...metadata,agent_composition:{schema_version:3 as const,source_selections:{knowledge:[],skills:[],style:previous}}};
 expect(retainedCreationStyleRoot(explicit,explicit,document,automatic)).toEqual(root);
 const exact={...automatic,choices:[{
  request:{kind:"exact" as const,ref:root},
  observation:{selection:{ref:root,from:{kind:"exact" as const}},observations:[],automatic_context_suppressed:false},
 }],rendering_fallback:null};
 expect(retainedCreationStyleRoot(metadata,metadata,document,exact)).toEqual(root);
});

it("re-observes the neutral fallback of an explicit clear while preserving exact and authored style roots",()=>{
 const root=ref("old"),selection={schema_version:1 as const,preset:null};
 const cleared={...metadata,agent_composition:{schema_version:3 as const,source_selections:{knowledge:[],skills:[],style:selection}}};
 const original={schema_version:1 as const,choices:[{request:{kind:"exact" as const,ref:root},observation:{selection:{ref:root,from:{kind:"exact" as const}},observations:[],automatic_context_suppressed:false}}],rendering_fallback:null,style_root:root,style_selection:selection};
 const document={...creationFixture(),resource_bindings:[{ref:root}],style_selection:selection};
 expect(retainedCreationStyleRoot(cleared,cleared,document,original)).toBeUndefined();
 expect(retainedCreationStyleRoot(cleared,cleared,{...document,resource_bindings:[{ref:ref("authored")}]},original)).toEqual(ref("authored"));
 const exact={...cleared,agent_composition:{...cleared.agent_composition,source_selections:{...cleared.agent_composition.source_selections,style:{...selection,preset:root}}}};
 expect(retainedCreationStyleRoot(exact,exact,document,original)).toEqual(root);
});

it("pins exact preset components and admits a discovered replacement only when style is delegated",async()=>{
 const { createDesktopCreationResourceSources }=await import("../../src/utility/resources/sources.js");
 const { mkdtemp,rm }=await import("node:fs/promises"),{tmpdir}=await import("node:os"),{join,resolve}=await import("node:path");
 const root=await mkdtemp(join(tmpdir(),"onepix-style-pin-"));
 try{
  const signal=AbortSignal.timeout(150_000);
  const host=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal,root,resourcesRoot:resolve("resources"),policyKeys:{knowledge:"1".repeat(64),style:"2".repeat(64),skill:"3".repeat(64)}});
  const headers=await host.inventory.headers();
  const preset=headers.find(item=>item.metadata.ref.id==="onepix.1080x1920.image-default")!.metadata.ref;
  const access={actor:"agent",task_scope:{kind:"global"},allow_global:true} as const;
  const pinned=await resolveCreationStylePins(host,access,preset,{schema_version:1,components:{brand:null}});
  expect(pinned.styleSelection.preset).toEqual(preset);
  expect(pinned.styleSelection.components?.brand).toBeNull();
  expect(pinned.styleSelection.components?.layout?.id).toBe(`${preset.id}.layout`);
  expect(pinned.stylePins.map(value=>value.id)).toContain(`${preset.id}.brand`);

  const alternate=headers.find(item=>item.metadata.ref.id==="onepix.000.stacked")!.metadata;
  const catalog=await readCreationManagedResourceDirectory(host,access,signal,{kinds:["style"],query:alternate.name});
  expect(catalog.items).toContainEqual(expect.objectContaining({managed_reference:{kind:"resource",ref:alternate.ref},ready:true,automatic_candidate:true}));
  expect(unwrapResource(await host.repositories.style.readRevision(access,alternate.ref))?.metadata.ref).toEqual(alternate.ref);
  const chosen=await resolveCreationStylePins(host,access,alternate.ref,{schema_version:1,title_font:"smiley-sans"});
  const from={...creationFixture(),resource_bindings:creationStyleBindings([],pinned.stylePins,preset),style_selection:pinned.styleSelection};
  const proposed={...from,revision:from.revision+1,resource_bindings:creationStyleBindings([],chosen.stylePins,alternate.ref),style_selection:chosen.styleSelection};
  expect(proposed.style_selection).toMatchObject({preset:alternate.ref,title_font:"smiley-sans"});
  await expect(validateCreationResourceBindings(host,metadata,from,proposed,signal)).resolves.toBeUndefined();
  const manual={...metadata,agent_composition:{schema_version:3 as const,source_selections:{knowledge:[],skills:[],style:{schema_version:1 as const,preset:{...preset,kind:"style" as const}}}}};
  await expect(validateCreationResourceBindings(host,manual,from,proposed,signal)).rejects.toThrow("creation_resource_explicit_selection");
 }finally{await rm(root,{recursive:true,force:true});}
},180_000);

it.each([true,false])("resolves a creation default before explicit components in the shared loader without readiness (active=%s)",async active=>{
 const {vi}=await import("vitest"),{CreationResourceSourceReader,resourceSelectionRequestSchema}=await import("@onepix/library-management"),{loadCreationResourceGuidance}=await import("../../src/utility/task-session/creation-resources.js"),{createDesktopCreationResourceSources}=await import("../../src/utility/resources/sources.js");
 const {mkdtemp,rm}=await import("node:fs/promises"),{tmpdir}=await import("node:os"),{join,resolve}=await import("node:path"),root=await mkdtemp(join(tmpdir(),"onepix-default-inheritance-"));
 let select:ReturnType<typeof vi.spyOn>|undefined;
 try{
  const signal=AbortSignal.timeout(90_000);
  // The desktop host can resolve these Style pins before the packaged Knowledge index is needed.
  const host=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal,deferredKnowledgeSignal:signal,root,resourcesRoot:resolve("resources"),policyKeys:{knowledge:"1".repeat(64),style:"2".repeat(64),skill:"3".repeat(64)}}),headers=await host.inventory.headers();
  const preset=headers.find(item=>item.metadata.ref.id==="onepix.000.full-bleed")!.metadata.ref,brand=headers.find(item=>item.metadata.ref.id==="onepix.000.stacked.brand")!.metadata.ref;
  select=vi.spyOn(CreationResourceSourceReader.prototype,"select").mockImplementation(async(_access,raw)=>{const request=resourceSelectionRequestSchema.parse(raw);return {status:"ok",value:request.kind==="exact"?{ref:request.ref}:request.resource_kind==="style"&&active?{ref:preset}:undefined} as never;});
  const result=await loadCreationResourceGuidance({sources:async()=>host,check:async()=>{},signal,scope:{kind:"global"},selections:{knowledge:[],skills:[],style:{schema_version:1,components:{brand:{...brand,kind:"style"}}}}});
  expect(result.styleRoot?.id).toBe(active?preset.id:"onepix-neutral");expect(result.styleSelection?.components?.layout?.id).toBe(active?`${preset.id}.layout`:"onepix-neutral.layout");expect(result.styleSelection?.components?.brand).toEqual(brand);
 }finally{select?.mockRestore();await rm(root,{recursive:true,force:true});}
},120_000);
