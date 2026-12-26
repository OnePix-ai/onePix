// @vitest-environment happy-dom
import {afterEach,expect,it,vi} from "vitest";
import {act,cleanup,fireEvent,render,screen,waitFor,within} from "@testing-library/react";
import {useState} from "react";
import {MaterialWorkbench} from "../../src/renderer/src/features/libraries/MaterialWorkbench.js";
import {LocaleProvider} from "../../src/renderer/src/localization/LocaleProvider.js";
import {compileMaterialText,ResourceOwnerError} from "@onepix/application";
import type {MaterialActionV1,MaterialValueV1} from "@onepix/contracts";
import type {ResourceScope} from "@onepix/domain";
import {mockSettingsScroll} from "./settings-scroll-fixture.js";
const projectId=`project_${"a".repeat(26)}`,style={scope:{kind:"global"},id:"sample",revision:0,digest:"a".repeat(64),kind:"style"};
vi.mock("../../src/renderer/src/features/render-styles/RenderStyleWorkbench.js",()=>({RenderStyleWorkbench:(props:any)=><div data-testid="styles-category"><span>{props.scopeFilter}</span><button onClick={()=>props.onUseStyle(style)}>Use selected style</button></div>}));
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
async function fixture(scope:ResourceScope={kind:"global"},name="Guide"){const {manifest}=await compileMaterialText({scope,asset_id:"guide",name,description:"Original description",text:"Original text"}),version={...manifest.asset,digest:"a".repeat(64)},row={version,name:manifest.name,description:"Original description",kind:"document" as const,source:"manual" as const,reference_count:0,updated_at:null};return{version,manifest,row};}
function harness(run:(action:MaterialActionV1,scope:ResourceScope)=>Promise<MaterialValueV1>,options:{initialAsset?:any;initialReference?:any;file?:any;withProject?:boolean;missing?:boolean;materialScopes?:()=>Promise<readonly string[]>}={}){
 const settings=vi.fn(async(request:any)=>{
  const scope:ResourceScope=request.target.project_id?{kind:"project",project_id:request.target.project_id}:{kind:"global"};
  try{return{kind:"settings",value:{kind:"material",value:await run(request.action.action,scope)}};}
  catch(error){if(error instanceof ResourceOwnerError)return{kind:"error",code:error.failure.code};throw error;}
 }),file=options.file??vi.fn(async()=>({kind:"none"})),use=vi.fn(),api={taskResources:{settings},project:{materialFiles:file,materialScopes:options.materialScopes,listFiles:vi.fn(),openFolder:vi.fn()}} as never;
 function Harness(){const[detail,setDetail]=useState<React.ReactNode>();return <><main><MaterialWorkbench active={false} api={api} projects={options.withProject||options.missing?[{schema_version:1,project_id:projectId,display_name:"剧集项目",availability:options.missing?"missing":"available",revision:0}] as never:[]} {...options} onDetailChange={setDetail} onUseStyle={use} useDisabled={false} utilityReady/></main><aside aria-label="素材详情">{detail}</aside></>;}
 render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async value=>value}} systemLanguages={["zh-CN"]}><Harness/></LocaleProvider>);return{settings,file,use,api};
}
it("retains missing and removed project scopes in the material library",async()=>{
 const removed=`project_${"r".repeat(26)}`;
 const h=harness(async(_action,scope)=>({kind:"page",scope,catalog_revision:0,offset:0,items:[],total_count:0}),{
  missing:true,materialScopes:async()=>[projectId,removed],
 });
 const option=await screen.findByRole("option",{name:new RegExp(removed)});
 const scope=option.closest("select")!;
 fireEvent.change(scope,{target:{value:`project:${projectId}`}});
 await screen.findByText("暂无已登记素材，可以新建或导入。");
 expect(screen.getByRole("button",{name:"新建素材"})).toHaveProperty("disabled",false);
 expect(h.settings).toHaveBeenCalledWith(expect.objectContaining({target:{kind:"workspace",project_id:projectId}}));
 fireEvent.change(scope,{target:{value:`project:${removed}`}});
 await screen.findByText("暂无已登记素材，可以新建或导入。");
 expect(screen.getByRole("button",{name:"导入素材"})).toHaveProperty("disabled",false);
 expect(h.settings).toHaveBeenCalledWith(expect.objectContaining({target:{kind:"workspace",project_id:removed}}));
 fireEvent.click(screen.getByRole("tab",{name:"样式"}));
 expect(within(scope).queryByRole("option",{name:new RegExp(removed)})).toBeNull();
});
it("groups asset actions above the search and keeps refresh available after a load error",async()=>{
 let failed=true;
 harness(async(_action,scope)=>{
  if(failed) throw Error("catalog unavailable");
  return {kind:"page",scope,catalog_revision:1,offset:0,items:[],total_count:0};
 });
 await screen.findByRole("alert");
 const actions=within(screen.getByRole("group",{name:"素材"}));
 expect(actions.getAllByRole("button").map(button=>button.getAttribute("aria-label")??button.textContent)).toEqual(["新建素材","导入素材","刷新"]);
 expect(screen.getByRole("searchbox",{name:"搜索素材"}).closest(".management-search")?.querySelector("svg")).toBeTruthy();
 expect(screen.queryByRole("table")).toBeNull();
 failed=false;
 fireEvent.click(actions.getByRole("button",{name:"刷新"}));
 await screen.findByText("暂无已登记素材，可以新建或导入。");
});
it("opts into semantic matches only for nonempty searches and resets the result when disabled",async()=>{
 const {row}=await fixture();
 const filters:Extract<MaterialActionV1,{kind:"list"}>["filter"][]=[];
 harness(async(action,scope)=>{
  if(action.kind!=="list")throw Error("expected material list");
  filters.push(action.filter);
  const items=action.filter.match==="semantic"?[{...row,match:{score:0.87,terms:["灯塔","海边"]}}]:[];
  return {kind:"page",scope,catalog_revision:1,offset:0,items,total_count:items.length};
 });
 await screen.findByText("暂无已登记素材，可以新建或导入。");
 const toggle=screen.getByRole("checkbox",{name:"语义搜索"});
 expect(toggle).toHaveProperty("checked",false);
 fireEvent.click(toggle);
 expect(toggle).toHaveProperty("checked",true);
 const input=screen.getByRole("searchbox",{name:"搜索素材"});
 fireEvent.change(input,{target:{value:"  "}});
 await waitFor(()=>expect(filters.at(-1)?.query).toBe("  "));
 expect(filters.every(filter=>!("match" in filter))).toBe(true);
 expect(screen.queryByText("各范围内按相关度排序")).toBeNull();
 fireEvent.change(input,{target:{value:"海岸航标"}});
 const terms=await screen.findByText("匹配词 灯塔 · 海边");
 expect(terms.closest("tr")?.textContent).toContain("Guide");
 expect(screen.getByText("各范围内按相关度排序")).toBeDefined();
 expect(filters.at(-1)).toMatchObject({query:"海岸航标",match:"semantic",kind:"all",source:"all"});
 fireEvent.click(toggle);
 await screen.findByText("没有匹配的素材。");
 expect(filters.at(-1)).not.toHaveProperty("match");
 expect(screen.queryByText(/匹配词/)).toBeNull();
});
it("defaults both asset tabs to All and labels each material by its own scope",async()=>{
 const removed=`project_${"r".repeat(26)}`;
 const global=await fixture(),project=await fixture({kind:"project",project_id:projectId},"Project guide"),
  detached=await fixture({kind:"project",project_id:removed},"Detached guide");
 const h=harness(async(action,scope)=>{
  const item=scope.kind==="global"?global:scope.project_id===projectId?project:detached;
  if(action.kind==="list")return{kind:"page",scope,catalog_revision:1,offset:0,items:[item.row],total_count:1};
  return{kind:"detail",files_status:"available",row:item.row,manifest:item.manifest,current_version:item.version,versions:[item.version],text:"Original text"};
 },{withProject:true,materialScopes:async()=>[projectId,removed]});
 const scope=screen.getByRole("combobox",{name:"范围"});
 expect(scope).toHaveProperty("value","all");
 expect(within(scope).getByRole("option",{name:"全部"})).toBeTruthy();
 const table=screen.getByRole("table");
 expect(within(table).getByRole("columnheader",{name:"范围"})).toBeTruthy();
 const globalRow=await within(table).findByRole("row",{name:/^Guide /});
 const projectRow=within(table).getByRole("row",{name:/Project guide/});
 expect(within(globalRow).getByRole("cell",{name:"全局"})).toBeTruthy();
 expect(within(projectRow).getByRole("cell",{name:"剧集项目"})).toBeTruthy();
 expect(within(await within(table).findByRole("row",{name:/Detached guide/})).getByRole("cell",{name:new RegExp(removed)})).toBeTruthy();
 fireEvent.click(within(projectRow).getByRole("button",{name:"Project guide"}));
 expect((await screen.findByDisplayValue("Project guide")).closest(".management-input")).toBeTruthy();
 expect(globalRow.dataset.selected).toBe("false");
 expect(projectRow.dataset.selected).toBe("true");
 expect(h.settings).toHaveBeenCalledWith({
  target:{kind:"workspace",project_id:projectId},action:{kind:"material",action:{kind:"read",version:project.version}},
 });
 fireEvent.change(scope,{target:{value:"global"}});
 await screen.findByRole("button",{name:"Guide"});
 expect(screen.queryByRole("button",{name:"Project guide"})).toBeNull();
 fireEvent.change(scope,{target:{value:`project:${projectId}`}});
 await screen.findByRole("button",{name:"Project guide"});
 expect(screen.queryByRole("button",{name:"Guide"})).toBeNull();
 fireEvent.change(scope,{target:{value:"all"}});
 fireEvent.click(screen.getByRole("tab",{name:"样式"}));
 expect(scope).toHaveProperty("value","all");
 expect(screen.getByTestId("styles-category").firstChild?.textContent).toBe("all");
});
it("loads the next project only after the global continuation in All",async()=>{
 const scroll=mockSettingsScroll(),global=await fixture(),project=await fixture({kind:"project",project_id:projectId},"Project guide");
 const cursor={catalog_revision:1,query_digest:"b".repeat(64),offset:1};
 const h=harness(async(action,scope)=>{
  if(action.kind!=="list")throw Error("unexpected");
  if(scope.kind==="project")return{kind:"page",scope,catalog_revision:1,offset:0,items:[project.row],total_count:1};
  if(action.filter.cursor)return{kind:"page",scope,catalog_revision:1,offset:1,items:[{...global.row,name:"Next global guide",version:{...global.version,asset_id:"next"}}],total_count:2};
  return{kind:"page",scope,catalog_revision:1,offset:0,items:[global.row],total_count:2,next_cursor:cursor};
 },{withProject:true});
 await screen.findByRole("button",{name:"Guide"});
 expect(screen.queryByRole("button",{name:"Project guide"})).toBeNull();
 await waitFor(()=>{
  act(()=>scroll.reveal());
  expect(screen.getByRole("button",{name:"Next global guide"})).toBeTruthy();
 });
 await waitFor(()=>{
  act(()=>scroll.reveal());
  expect(screen.getByRole("button",{name:"Project guide"})).toBeTruthy();
 });
 expect(h.settings.mock.calls.filter(([request])=>request.action.action.kind==="list").map(([request])=>({
  project:request.target.project_id,cursor:request.action.action.filter.cursor,
 }))).toEqual([{project:undefined,cursor:undefined},{project:undefined,cursor},{project:projectId,cursor:undefined}]);
});
it("switches the two connected asset tabs with the keyboard",async()=>{
 harness(async(_action,scope)=>({kind:"page",scope,catalog_revision:0,offset:0,items:[],total_count:0}));
 const group=screen.getByRole("tablist",{name:"资产分类"});
 expect(group.querySelector("span[aria-hidden]")).toBeTruthy();
 const [materials,styles]=within(group).getAllByRole("tab");
 expect(materials?.textContent).toBe("素材");
 expect(styles?.textContent).toBe("样式");
 materials!.focus();
 fireEvent.keyDown(materials!,{key:"ArrowRight"});
 expect(styles?.getAttribute("aria-selected")).toBe("true");
 expect(styles?.tabIndex).toBe(0);
 expect(materials?.tabIndex).toBe(-1);
 expect(document.activeElement).toBe(styles);
 expect(screen.getByRole("tabpanel",{name:"样式"})).toBeTruthy();
 fireEvent.keyDown(styles!,{key:"Home"});
 expect(materials?.getAttribute("aria-selected")).toBe("true");
 expect(document.activeElement).toBe(materials);
 expect(screen.getByRole("tabpanel",{name:"素材"})).toBeTruthy();
 fireEvent.keyDown(materials!,{key:"End"});
 expect(document.activeElement).toBe(styles);
 expect(styles?.getAttribute("aria-controls")).toBe(screen.getByRole("tabpanel", { name: "样式" }).id);
 expect(await screen.findByTestId("styles-category")).toBeTruthy();
});
it("defaults to the scoped compact material table, keeps open controls in the right pane and preserves styles",async()=>{
 const f=await fixture(),run=vi.fn(async(action:MaterialActionV1):Promise<MaterialValueV1>=>action.kind==="list"?{kind:"page",scope:{kind:"global"},catalog_revision:1,offset:0,items:[f.row],total_count:1}:{kind:"detail",files_status:"available",row:f.row,manifest:f.manifest,current_version:f.version,versions:[f.version],text:"Original text"});const h=harness(run);
 await screen.findByRole("table");expect(screen.getByRole("tab",{name:"素材"}).getAttribute("aria-selected")).toBe("true");expect(within(screen.getByRole("main")).queryByRole("button",{name:"打开文件夹"})).toBeNull();
 fireEvent.click(screen.getByRole("button",{name:"Guide"}));await screen.findByDisplayValue("Original description");expect(within(screen.getByRole("complementary")).getByRole("button",{name:"打开文件"})).toBeTruthy();expect(screen.queryByText("文件预览失败")).toBeNull();expect(h.file).not.toHaveBeenCalledWith(expect.objectContaining({kind:"preview"}));
 fireEvent.click(screen.getByRole("tab",{name:"样式"}));fireEvent.click(screen.getByRole("button",{name:"Use selected style"}));expect(h.use).toHaveBeenCalledWith(style);
});
it("creates bounded text and saves immutable edits with an expected exact head",async()=>{
 const f=await fixture(),run=vi.fn(async(action:MaterialActionV1):Promise<MaterialValueV1>=>{if(action.kind==="list")return{kind:"page",scope:{kind:"global"},catalog_revision:0,offset:0,items:[],total_count:0};if(action.kind==="create")return{kind:"saved",operation_id:action.operation_id,version:f.version};if(action.kind==="edit")return{kind:"saved",operation_id:action.operation_id,version:{...f.version,revision:2}};return{kind:"detail",files_status:"available",row:f.row,manifest:f.manifest,current_version:f.version,versions:[f.version],text:"Original text"};});harness(run);await screen.findByRole("button",{name:"新建素材"});fireEvent.click(screen.getByRole("button",{name:"新建素材"}));fireEvent.change(screen.getByLabelText("名称"),{target:{value:"My note"}});fireEvent.change(screen.getByLabelText("正文"),{target:{value:"# Exact source"}});fireEvent.click(screen.getByRole("button",{name:"保存素材"}));await waitFor(()=>expect(run).toHaveBeenCalledWith(expect.objectContaining({kind:"create",name:"My note",text:"# Exact source"}),f.version.scope));await screen.findByDisplayValue("Original description");fireEvent.change(screen.getByLabelText("名称"),{target:{value:"Renamed"}});fireEvent.click(screen.getByRole("button",{name:"保存修改"}));await waitFor(()=>expect(run).toHaveBeenCalledWith(expect.objectContaining({kind:"edit",version:f.version,name:"Renamed"}),f.version.scope));
});
it("shows all blocking tasks instead of deleting a referenced material",async()=>{
 const f=await fixture(),run=vi.fn(async(action:MaterialActionV1):Promise<MaterialValueV1>=>{if(action.kind==="list")return{kind:"page",scope:{kind:"global"},catalog_revision:1,offset:0,items:[f.row],total_count:1};if(action.kind==="delete_impact")return{kind:"impact",asset_id:"guide",current_version:f.version,deletable:false,blocking_task_count:1,restricted_count:0,dependency_count:0,pending_publication_count:0,tasks:[{task_id:"task_"+"b".repeat(26),display_title:"Live consumer"}]};return{kind:"detail",files_status:"available",row:f.row,manifest:f.manifest,current_version:f.version,versions:[f.version],text:"Original text"};});harness(run,{initialAsset:f.version});await screen.findByDisplayValue("Original description");fireEvent.click(screen.getByRole("button",{name:"删除素材"}));await screen.findByText("Live consumer");expect(screen.getByText(/请先删除所有引用任务/)).toBeTruthy();expect(run.mock.calls.some(([action])=>action.kind==="delete")).toBe(false);
});
it("retains the original version when opened from an exact reference and leaves explicit style navigation intact",async()=>{
 const f=await fixture(),current={...f.version,revision:2,digest:"b".repeat(64)},run=vi.fn(async(action:MaterialActionV1):Promise<MaterialValueV1>=>action.kind==="list"?{kind:"page",scope:{kind:"global"},catalog_revision:2,offset:0,items:[{...f.row,version:current}],total_count:1}:{kind:"detail",files_status:"available",row:f.row,manifest:f.manifest,current_version:current,versions:[f.version,current],text:"Original text"});harness(run,{initialAsset:f.version});await screen.findByText(f.version.digest);expect(run).toHaveBeenCalledWith({kind:"read",version:f.version},f.version.scope);expect(screen.getByRole("button",{name:"保存修改"})).toHaveProperty("disabled",true);
 cleanup();harness(async()=>{throw Error("material query must not run");},{initialReference:style});expect(screen.getByRole("tab",{name:"样式"}).getAttribute("aria-selected")).toBe("true");
});
it("discards a stale search response and shows no page controls",async()=>{
 const f=await fixture();let resolveOld!:(value:MaterialValueV1)=>void;const old=new Promise<MaterialValueV1>(r=>{resolveOld=r;}),run=vi.fn(async(action:MaterialActionV1):Promise<MaterialValueV1>=>{if(action.kind!=="list")throw Error("unexpected");if(action.filter.query==="old")return old;return{kind:"page",scope:{kind:"global"},catalog_revision:1,offset:0,items:action.filter.query==="new"?[{...f.row,name:"New result"}]:[],total_count:action.filter.query==="new"?1:0};});harness(run);await screen.findByRole("table");fireEvent.change(screen.getByLabelText("搜索素材"),{target:{value:"old"}});await waitFor(()=>expect(run).toHaveBeenCalledWith(expect.objectContaining({filter:expect.objectContaining({query:"old"})}),f.version.scope));fireEvent.change(screen.getByLabelText("搜索素材"),{target:{value:"new"}});await screen.findByRole("button",{name:"New result"});await act(async()=>resolveOld({kind:"page",scope:{kind:"global"},catalog_revision:1,offset:0,items:[{...f.row,name:"Stale result"}],total_count:1}));expect(screen.queryByRole("button",{name:"Stale result"})).toBeNull();expect(screen.queryByRole("button",{name:"下一页"})).toBeNull();
});
it("appends materials at the bottom without replacing existing rows or selection",async()=>{
 const scroll=mockSettingsScroll(),f=await fixture(),next={...f.row,name:"More materials",version:{...f.version,asset_id:"next"}};
 const cursor={catalog_revision:1,query_digest:"b".repeat(64),offset:1};
 let resolveNext!:(value:MaterialValueV1)=>void;
 const continuation=new Promise<MaterialValueV1>(resolve=>{resolveNext=resolve;});
 const run=vi.fn(async(action:MaterialActionV1):Promise<MaterialValueV1>=>{
  if(action.kind==="list")return action.filter.cursor?continuation:{kind:"page",scope:f.version.scope,catalog_revision:1,offset:0,items:[f.row],total_count:2,next_cursor:cursor};
  return{kind:"detail",files_status:"available",row:f.row,manifest:f.manifest,current_version:f.version,versions:[f.version],text:"Original text"};
 });
 harness(run);
 fireEvent.click(await screen.findByRole("button",{name:"Guide"}));
 await screen.findByDisplayValue("Original description");
 const row=screen.getByRole("row",{name:/Guide/});
 expect(run.mock.calls.filter(([action])=>action.kind==="list")).toHaveLength(1);
 act(()=>{scroll.reveal();scroll.reveal();});
 expect(run.mock.calls.filter(([action])=>action.kind==="list")).toHaveLength(2);
 expect(screen.getByRole("row",{name:/Guide/})).toBe(row);
 await act(async()=>resolveNext({kind:"page",scope:f.version.scope,catalog_revision:1,offset:1,items:[next],total_count:2}));
 expect(screen.getByRole("button",{name:"More materials"})).toBeTruthy();
 expect(screen.getByRole("row",{name:/Guide/})).toBe(row);
 expect(row.dataset.selected).toBe("true");
 expect(screen.queryByRole("button",{name:"下一页"})).toBeNull();
});
it("rebases material rows on the new snapshot when the continuation expires",async()=>{
 const scroll=mockSettingsScroll(),f=await fixture(),inserted={...f.row,name:"Inserted material",version:{...f.version,asset_id:"inserted"}};
 const oldCursor={catalog_revision:1,query_digest:"b".repeat(64),offset:1};
 const freshCursor={...oldCursor,catalog_revision:2,query_digest:"c".repeat(64)};
 let changed=false;
 const run=vi.fn(async(action:MaterialActionV1):Promise<MaterialValueV1>=>{
  if(action.kind!=="list")throw Error("unexpected");
  const cursor=action.filter.cursor;
  if(cursor?.catalog_revision===1){changed=true;throw new ResourceOwnerError("cursor_invalid","material_cursor_stale");}
  if(cursor)return{kind:"page",scope:f.version.scope,catalog_revision:2,offset:1,items:[f.row],total_count:2};
  return{kind:"page",scope:f.version.scope,catalog_revision:changed?2:1,offset:0,items:[changed?inserted:f.row],total_count:2,next_cursor:changed?freshCursor:oldCursor};
 });
 harness(run);
 await screen.findByRole("button",{name:"Guide"});
 await waitFor(()=>{
  act(()=>scroll.reveal());
  expect(changed).toBe(true);
 });
 await screen.findByRole("button",{name:"Inserted material"});
 expect(screen.getAllByRole("button",{name:"Guide"})).toHaveLength(1);
 expect(run.mock.calls.map(([action])=>action.kind==="list"?action.filter.cursor:undefined)).toEqual([undefined,oldCursor,undefined,freshCursor]);
});
it("observes the next material continuation when a load settles in one render",async()=>{
 const scroll=mockSettingsScroll(),f=await fixture();
 harness(async action=>{
  if(action.kind!=="list")throw Error("unexpected");
  const offset=action.filter.cursor?.offset??0;
  const row={...f.row,name:`Material ${offset}`,version:{...f.version,asset_id:`material_${offset}`}};
  return{kind:"page",scope:f.version.scope,catalog_revision:1,offset,items:[row],total_count:3,...(offset<2?{next_cursor:{catalog_revision:1,query_digest:"b".repeat(64),offset:offset+1}}:{})};
 });
 await screen.findByRole("button",{name:"Material 0"});
 await act(async()=>scroll.reveal());
 expect(screen.getByRole("button",{name:"Material 1"})).toBeTruthy();
 expect(screen.queryByRole("button",{name:"Material 2"})).toBeNull();
 await act(async()=>scroll.reveal());
 expect(screen.getByRole("button",{name:"Material 2"})).toBeTruthy();
});
it("reports a supported image decoding failure and offers a bounded preview retry",async()=>{
 const f=await fixture();f.manifest.entries[0]!.media_type="image/png";f.manifest.entries[0]!.metadata={kind:"image",width:1,height:1};const row={...f.row,kind:"image" as const};
 const file=vi.fn(async()=>({kind:"preview",preview:{kind:"media",url:"onepix-project://project_preview_"+"a".repeat(26)+"/"+"a".repeat(64)+".png",media_type:"image/png"}}));
 harness(async(action)=>action.kind==="list"?{kind:"page",scope:{kind:"global"},catalog_revision:1,offset:0,items:[row],total_count:1}:{kind:"detail",files_status:"available",row,manifest:f.manifest,current_version:f.version,versions:[f.version],text:null},{initialAsset:f.version,file});
 const image=await screen.findByRole("img",{name:"Guide"});
 fireEvent.click(screen.getByRole("button",{name:"放大查看Guide"}));
 const enlarged=within(screen.getByRole("dialog",{name:"放大查看Guide"})).getByRole("img");
 expect(enlarged.getAttribute("src")).toBe(image.getAttribute("src"));
 fireEvent.click(screen.getByRole("button",{name:"关闭图片预览"}));
 expect(file).toHaveBeenCalledTimes(1);
 fireEvent.error(image);await screen.findByText("文件预览失败。");fireEvent.click(screen.getByRole("button",{name:"重试"}));await waitFor(()=>expect(file).toHaveBeenCalledTimes(2));
});
it("uses the exact picked operation for import and replacement without renderer file paths",async()=>{
 const f=await fixture(),file=vi.fn(async(request:any)=>request.kind==="pick_import"?{kind:"picked",handle:`material_import_${request.operation_id.slice(-32)}`,name:"source.txt",media_type:"text/plain",byte_count:10}:{kind:"none"}),run=vi.fn(async(action:MaterialActionV1):Promise<MaterialValueV1>=>{if(action.kind==="list")return{kind:"page",scope:{kind:"global"},catalog_revision:1,offset:0,items:[],total_count:0};if(action.kind==="import"||action.kind==="edit")return{kind:"saved",operation_id:action.operation_id,version:f.version};return{kind:"detail",files_status:"available",row:f.row,manifest:f.manifest,current_version:f.version,versions:[f.version],text:"Original text"};});harness(run,{file});fireEvent.click(await screen.findByRole("button",{name:"导入素材"}));await screen.findByDisplayValue("source.txt");fireEvent.click(screen.getByRole("button",{name:"保存素材"}));await screen.findByDisplayValue("Original description");const importCall=run.mock.calls.map(([a])=>a).find(a=>a.kind==="import")!;expect(importCall).toMatchObject({operation_id:file.mock.calls[0]![0].operation_id});
 fireEvent.click(screen.getByRole("button",{name:"替换文件"}));await screen.findByText("已选择替换文件：source.txt");fireEvent.click(screen.getByRole("button",{name:"保存修改"}));await waitFor(()=>expect(run.mock.calls.map(([a])=>a).find(a=>a.kind==="edit")).toMatchObject({version:f.version,operation_id:file.mock.calls[1]![0].operation_id,replacement_import:`material_import_${file.mock.calls[1]![0].operation_id.slice(-32)}`}));
});
it("retries an unresolved save with the same original action instead of creating another operation",async()=>{
 const f=await fixture();let failure=true;const run=vi.fn(async(action:MaterialActionV1):Promise<MaterialValueV1>=>{if(action.kind==="list")return{kind:"page",scope:{kind:"global"},catalog_revision:0,offset:0,items:[],total_count:0};if(action.kind==="create"){if(failure){failure=false;throw Error("unknown transport outcome");}return{kind:"saved",operation_id:action.operation_id,version:f.version};}return{kind:"detail",files_status:"available",row:f.row,manifest:f.manifest,current_version:f.version,versions:[f.version],text:"Original text"};});harness(run);fireEvent.click(await screen.findByRole("button",{name:"新建素材"}));fireEvent.change(screen.getByLabelText("名称"),{target:{value:"New"}});fireEvent.change(screen.getByLabelText("正文"),{target:{value:"Original request"}});fireEvent.click(screen.getByRole("button",{name:"保存素材"}));const retry=await screen.findByRole("button",{name:"重试原操作"});expect(screen.getByLabelText("正文")).toHaveProperty("disabled",true);fireEvent.click(retry);await screen.findByDisplayValue("Original description");const actions=run.mock.calls.map(([a])=>a).filter(a=>a.kind==="create");expect(actions).toHaveLength(2);expect(actions[1]).toEqual(actions[0]);
});
it("keeps a rejected draft editable and reloads the current head without losing user changes",async()=>{
 const f=await fixture(),current={...f.version,revision:2,digest:"c".repeat(64)};let rejected=false;
 const run=vi.fn(async(action:MaterialActionV1):Promise<MaterialValueV1>=>{if(action.kind==="list")return{kind:"page",scope:{kind:"global"},catalog_revision:1,offset:0,items:[f.row],total_count:1};if(action.kind==="edit"){if(!rejected){rejected=true;return{kind:"rejected",reason:"revision_conflict",applied:false} as never;}return{kind:"saved",operation_id:action.operation_id,version:current};}const latest=action.kind==="read"&&action.version.digest===current.digest;return{kind:"detail",files_status:"available",row:latest?{...f.row,version:current,name:"Server name"}:f.row,manifest:latest?{...f.manifest,asset:{...f.manifest.asset,revision:2},name:"Server name"}:f.manifest,current_version:rejected?current:f.version,versions:[f.version,current],text:"Original text"};});
 harness(run,{initialAsset:f.version});await screen.findByDisplayValue("Original description");fireEvent.change(screen.getByLabelText("名称"),{target:{value:"My draft"}});fireEvent.click(screen.getByRole("button",{name:"保存修改"}));await screen.findByText("操作未完成，请重新加载或重试原操作。");expect(screen.getByLabelText("名称")).toHaveProperty("disabled",false);
 fireEvent.click(screen.getByRole("button",{name:"重新加载当前版本"}));await waitFor(()=>expect(run).toHaveBeenCalledWith({kind:"read",version:current},f.version.scope));expect(screen.getByLabelText("名称")).toHaveProperty("value","My draft");fireEvent.click(screen.getByRole("button",{name:"保存修改"}));await waitFor(()=>expect(run).toHaveBeenCalledWith(expect.objectContaining({kind:"edit",version:current,name:"My draft"}),f.version.scope));
});
it("rejects an oversized UTF-8 draft before reserving an operation and keeps the form editable",async()=>{
 const run=vi.fn(async(_action:MaterialActionV1):Promise<MaterialValueV1>=>({kind:"page",scope:{kind:"global"},catalog_revision:0,offset:0,items:[],total_count:0}));harness(run);fireEvent.click(await screen.findByRole("button",{name:"新建素材"}));fireEvent.change(screen.getByLabelText("名称"),{target:{value:"Large"}});fireEvent.change(screen.getByLabelText("正文"),{target:{value:"字".repeat(87382)}});fireEvent.click(screen.getByRole("button",{name:"保存素材"}));await screen.findByText("操作未完成，请重新加载或重试原操作。");expect(screen.getByLabelText("正文")).toHaveProperty("disabled",false);expect(run.mock.calls.every(([action])=>action.kind==="list")).toBe(true);
});
it("selects a material from any cell and through the row keyboard controls",async()=>{
 const f=await fixture(),run=vi.fn(async(action:MaterialActionV1):Promise<MaterialValueV1>=>action.kind==="list"?{kind:"page",scope:{kind:"global"},catalog_revision:1,offset:0,items:[f.row],total_count:1}:{kind:"detail",files_status:"available",row:f.row,manifest:f.manifest,current_version:f.version,versions:[f.version],text:"Original text"});harness(run);
 const table=await screen.findByRole("table");fireEvent.click(within(table).getByRole("cell",{name:"文档"}));await screen.findByDisplayValue("Original description");
 const row=within(table).getByRole("row",{name:/Guide/});expect(row.tabIndex).toBe(0);fireEvent.keyDown(row,{key:"Enter"});await waitFor(()=>expect(run.mock.calls.filter(([a])=>a.kind==="read").length).toBe(2));fireEvent.keyDown(row,{key:" "});await waitFor(()=>expect(run.mock.calls.filter(([a])=>a.kind==="read").length).toBe(3));
});
it("shows unavailable managed material metadata without offering a location repair",async()=>{
 const f=await fixture();
 harness(async action=>action.kind==="list"
  ?{kind:"page",scope:{kind:"global"},catalog_revision:1,offset:0,items:[f.row],total_count:1}
  :{kind:"detail",files_status:"root-unbound",row:f.row,manifest:f.manifest,current_version:f.version,versions:[f.version],text:null},
  {initialAsset:f.version});
 await screen.findByText("托管素材目录不可用。");
 expect(screen.getByDisplayValue("Original description")).toHaveProperty("disabled",true);
 expect(screen.getByRole("button",{name:"删除素材"})).toHaveProperty("disabled",false);
 expect(screen.queryByRole("button",{name:"恢复素材访问"})).toBeNull();
});
