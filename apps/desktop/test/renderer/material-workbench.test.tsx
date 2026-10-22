// @vitest-environment happy-dom
import {afterEach,expect,it,vi} from "vitest";
import {cleanup,fireEvent,render,screen,waitFor} from "@testing-library/react";
import {useState} from "react";
import {MaterialWorkbench} from "../../src/renderer/src/features/libraries/MaterialWorkbench.js";
import {LocaleProvider} from "../../src/renderer/src/localization/LocaleProvider.js";
const projectId=`project_${"a".repeat(26)}`,style={scope:{kind:"global"},id:"sample",revision:0,digest:"a".repeat(64),kind:"style"};
vi.mock("../../src/renderer/src/features/render-styles/RenderStyleWorkbench.js",()=>({RenderStyleWorkbench:(props:any)=><div data-testid="styles-category"><span>{props.scopeFilter}</span><button onClick={()=>props.onUseStyle(style)}>Use selected style</button></div>}));
vi.mock("../../src/renderer/src/features/projects/ProjectFilePreview.js",()=>({ProjectFilePreview:({node,scope}:any)=><div data-testid="material-preview">{node?.label??"none"}:{scope.kind}:{scope.project_id??""}</div>}));
afterEach(cleanup);
it("keeps style use and native scoped file previews under one asset entry without another settings surface",async()=>{
 const listFiles=vi.fn(async(scope:any)=>({schema_version:1,scope,scope_revision:0,cursor:null,items:[{schema_version:1,node_id:`project_node_${"b".repeat(26)}`,kind:"file",label:"asset-manifest.v1.json",relative_path:"asset-manifest.v1.json",size:128,expandable:false}]})),use=vi.fn(),api={project:{listFiles,openFolder:vi.fn(async()=>{}),previewFile:vi.fn()},taskResources:{}} as never;
 function Harness(){const[detail,setDetail]=useState<React.ReactNode>();return <><MaterialWorkbench active={false} api={api} projects={[{schema_version:1,project_id:projectId,display_name:"剧集项目",availability:"available",revision:0}] as never} onDetailChange={setDetail} onUseStyle={use} useDisabled={false} utilityReady/><aside>{detail}</aside></>;}
 render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async value=>value}} systemLanguages={["zh-CN"]}><Harness/></LocaleProvider>);expect(await screen.findByRole("heading",{name:"资产"})).toBeTruthy();expect(Array.from((screen.getByRole("combobox",{name:"范围"}) as HTMLSelectElement).options,option=>option.value)).toEqual(["global",`project:${projectId}`]);expect(screen.getByRole("tab",{name:"样式"}).getAttribute("aria-selected")).toBe("true");fireEvent.click(screen.getByRole("button",{name:"Use selected style"}));expect(use).toHaveBeenCalledWith(style);expect(listFiles).not.toHaveBeenCalled();fireEvent.click(screen.getByRole("tab",{name:"素材"}));await screen.findByText("asset-manifest.v1.json");expect(listFiles).toHaveBeenLastCalledWith({kind:"global"},null,null);fireEvent.click(screen.getByRole("button",{name:/asset-manifest/}));await waitFor(()=>expect(screen.getByTestId("material-preview").textContent).toContain("asset-manifest.v1.json:global"));fireEvent.change(screen.getByRole("combobox",{name:"范围"}),{target:{value:`project:${projectId}`}});await waitFor(()=>expect(listFiles).toHaveBeenLastCalledWith({kind:"project",project_id:projectId},null,null));expect(screen.getByTestId("material-preview").textContent).not.toContain("asset-manifest");fireEvent.click(screen.getByRole("tab",{name:"样式"}));expect(screen.getByTestId("styles-category").textContent).toContain(`project:${projectId}`);
});

it("opens the exact asset receipt in the existing detail panel without silently substituting the current head",async()=>{
 const {assetAdoptionFixture}=await import("../../../../packages/application/test/asset-adoption-fixture.js");const f=assetAdoptionFixture(),version=f.publication.version;
 const settings=vi.fn(async()=>({kind:"settings",value:{kind:"read_asset",version,manifest:f.manifest,current_version:{...version,revision:2,digest:"c".repeat(64)},lifecycle_revision:2,archived:false,files_verified:false}}));
 const api={taskResources:{settings},project:{listFiles:vi.fn(async(scope:any)=>({schema_version:1,scope,scope_revision:0,cursor:null,items:[]})),openFolder:vi.fn()}} as never;
 function Harness(){const[detail,setDetail]=useState<React.ReactNode>();return <><MaterialWorkbench active={false} api={api} projects={[]} initialAsset={version} onDetailChange={setDetail} onUseStyle={()=>{}} useDisabled={false} utilityReady/><aside>{detail}</aside></>;}
 render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async value=>value}} systemLanguages={["zh-CN"]}><Harness/></LocaleProvider>);
 await screen.findByText(version.digest);expect(settings).toHaveBeenCalledWith({target:{kind:"workspace"},action:{kind:"read_asset",version}});expect(screen.getByText("Cup")).toBeTruthy();expect(screen.getByText("已读取原始版本清单；素材文件尚未校验")).toBeTruthy();expect(screen.getByText("此回执保留了历史精确版本；详情中可查看当前版本和历史。")).toBeTruthy();
});
