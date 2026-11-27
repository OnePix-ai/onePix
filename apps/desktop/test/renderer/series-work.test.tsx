import {openCreationDetails} from "../creation-detail-fixtures.js";
// @vitest-environment happy-dom
import {afterEach,expect,it,vi} from "vitest";
import {render,screen,fireEvent,cleanup} from "@testing-library/react";
import {LocaleProvider} from "../../src/renderer/src/localization/LocaleProvider.js";
import {CreationWork} from "../../src/renderer/src/features/tasks/CreationWork.js";
import {assetPreparationDocumentSchema,seriesCreationDocumentSchema} from "@onepix/domain";
import type {TaskSessionDetailViewV1} from "@onepix/contracts";
import type {TaskSessionApi} from "../../src/preload/task-session-api.js";
afterEach(cleanup);
it("shows the native selected episode and actual child stage within the existing work details",()=>{
 const onOpenTaskSession=vi.fn();const document=seriesCreationDocumentSchema.parse({schema_version:2,work_kind:"series",id:"series_work",revision:0,brief:{title:"约定",objective:"三集",language:"zh"},artifacts:[],resource_bindings:[],series:{}}),detail={task_session_id:`task_session_${"a".repeat(26)}`,creation_document:document,creation:{aggregate_revision:0,current_stage:"assets",current_mode:"direct",phase:"working"},creation_production:{schema_version:1,assets:[],roles:[],dialogue:[],boards:[],assessment:"not-assessed",series:{series_id:"series_A",title:"约定",current:true,requested_episode_ids:["E2","E3"],shared_status:"succeeded",delivery_status:"running",active_episode_id:"E2",allowance:{call_count:19,max_calls:40,unknown_reserved_count:1,cost:{kind:"unknown"}},episodes:[{task_session_id:`task_session_${"b".repeat(26)}`,episode_id:"E2",title:"第二集",display_number:2,status:"running",stage:"produce_assets",progress:{shot_id:"S2",shot_number:2,operation:"lip-sync"},content:{assets:[],roles:[],dialogue:[{id:"line_B",role_id:"B",text:"九点见。"}],boards:[],assessment:"not-assessed"}},{episode_id:"E3",title:"第三集",display_number:3,status:"planned"}]}}};
 render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async next=>next}} systemLanguages={["zh-CN"]}><CreationWork onOpenTaskSession={onOpenTaskSession} detail={detail as never} api={{} as never} busy={false} apply={vi.fn()} onFeedback={vi.fn()}/></LocaleProvider>); openCreationDetails();expect(screen.getByText("九点见。")).toBeDefined();expect(screen.getByText("镜头 2 · 口型与对白后处理")).toBeDefined();fireEvent.click(screen.getByRole("button",{name:"打开本集任务"}));expect(onOpenTaskSession).toHaveBeenCalledWith(`task_session_${"b".repeat(26)}`);const selector=screen.getByRole("combobox",{name:"选择剧集"});fireEvent.change(selector,{target:{value:"E3"}});expect(screen.queryByText("九点见。")).toBeNull();expect(screen.getByText("等待制作")).toBeDefined();expect(screen.getByText(/19/)).toBeDefined();
});

it("shows retained shot progress and playable episodes when a series stops part way through", () => {
 const document=seriesCreationDocumentSchema.parse({schema_version:2,work_kind:"series",id:"series_work",revision:4,brief:{title:"寻宝",objective:"三集",language:"zh"},artifacts:[],resource_bindings:[],series:{}});
 const video={kind:"video",task_id:"task_child",id:"video",digest:"a".repeat(64)};
 const detail={task_session_id:"task_session_series",creation_document:document,creation:{aggregate_revision:4,current_stage:"assets",current_mode:"direct",phase:"working"},creation_production:{schema_version:1,assets:[],roles:[],dialogue:[],boards:[],assessment:"not-assessed",series:{
   series_id:"series_A",title:"寻宝",current:true,requested_episode_ids:["E1","E2","E3"],delivery_status:"partial",shared_status:"succeeded",allowance:{call_count:2,max_calls:8,unknown_reserved_count:0,cost:{kind:"unknown"}},
   episodes:[{episode_id:"E1",title:"开篇",display_number:1,status:"blocked",progress:{shot_id:"S2",shot_number:2,operation:"video",completed_shots:1,total_shots:5}},
     ...[2,3].map(i=>({episode_id:"E"+i,title:"续篇"+i,display_number:i,status:"succeeded",
       ...(i===2?{audio_gaps:[{cue_id:"theme",role:"music",reason:"source_required"},{cue_id:"start",role:"effect",reason:"source_unavailable"}]}:{}),
       content:{assets:[],roles:[],dialogue:[],boards:[],assessment:"not-assessed",final_video:video}}))]}}};
 render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async next=>next}} systemLanguages={["zh-CN"]}><CreationWork detail={detail as never} api={{} as never} busy={false} apply={vi.fn()} onFeedback={vi.fn()}/></LocaleProvider>);
 openCreationDetails();
 expect(screen.getByText("已保留 1/5 个动态镜头")).toBeDefined();
 expect(screen.getByText("已有 2/3 集可播放")).toBeDefined();
 const available = screen.getByRole("option", {name:"2. 续篇2 · 可播放"});
 fireEvent.change(screen.getByRole("combobox", {name:"选择剧集"}), {target:{value:(available as HTMLOptionElement).value}});
 expect(screen.queryByText("已保留 1/5 个动态镜头")).toBeNull();
 expect(screen.getByText("配乐待补 · 音效待补")).toBeDefined();
 fireEvent.change(screen.getByRole("combobox", {name:"选择剧集"}), {target:{value:"E3"}});
 expect(screen.queryByText("配乐待补 · 音效待补")).toBeNull();
});

it("opens the shared episode work version while identifying the separate delivery preview", () => {
 const selectedSessionId = `task_session_${"b".repeat(26)}`;
 const deliveredSessionId = `task_session_${"c".repeat(26)}`;
 const deliveredVideo = {schema_version:1,kind:"video",task_id:"task_delivered_episode",id:`art_${"a".repeat(26)}`,digest:"a".repeat(64)};
 const document = seriesCreationDocumentSchema.parse({schema_version:2,work_kind:"series",id:"series_work",revision:4,
   brief:{title:"寻宝",objective:"两集",language:"zh"},artifacts:[],resource_bindings:[],series:{}});
 const content = {assets:[],roles:[],dialogue:[],boards:[],assessment:"not-assessed"};
 const detail = {
  task_session_id:`task_session_${"a".repeat(26)}`, creation_document:document,
  creation:{aggregate_revision:4,current_stage:"final",current_mode:"direct",phase:"completed"},
  series_iteration:{episodes:[{episode_id:"E1",task_session_id:selectedSessionId,task_id:"task_creative_episode",document_revision:6}]},
  creation_production:{...content,schema_version:1,series:{series_id:"series_A",title:"寻宝",current:true,
    requested_episode_ids:["E1","E2"],delivery_status:"complete",shared_status:"succeeded",
    allowance:{call_count:2,max_calls:8,unknown_reserved_count:0,cost:{kind:"unknown"}},episodes:[
      {episode_id:"E1",title:"开篇",display_number:1,status:"succeeded",task_session_id:deliveredSessionId,
        task_id:deliveredVideo.task_id,content:{...content,final_video:deliveredVideo}},
      {episode_id:"E2",title:"续篇",display_number:2,status:"succeeded"},
    ]}},
 };
 const openTask = vi.fn();
 render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async next=>next}} systemLanguages={["zh-CN"]}>
  <CreationWork detail={detail as never} api={{} as never} busy={false} apply={vi.fn()} onFeedback={vi.fn()} onOpenTaskSession={openTask}/>
 </LocaleProvider>);
 openCreationDetails();
 expect(screen.getByText("创作版本 6")).toBeDefined();
 expect(screen.getByText("整季交付预览")).toBeDefined();
 fireEvent.click(screen.getByRole("button", {name:"打开本集任务"}));
 expect(openTask).toHaveBeenCalledWith(selectedSessionId);
 fireEvent.change(screen.getByRole("combobox", {name:"选择剧集"}), {target:{value:"E2"}});
 expect(screen.queryByText("创作版本 6")).toBeNull();
});

it.each(["asset_preparation","series"] as const)("retains %s work quick actions and its pending review gate without opening details",kind=>{
 const common={schema_version:2,work_kind:kind,id:"production_work",revision:3,brief:{title:"约定",objective:"准备作品",language:"zh"},artifacts:[],resource_bindings:[]};
 const document=kind==="series"?seriesCreationDocumentSchema.parse({...common,series:{}}):assetPreparationDocumentSchema.parse({...common,packages:[]});
 const detail={task_session_id:`task_session_${"a".repeat(26)}`,creation_document:document,creation:{aggregate_revision:8,current_stage:"assets",current_mode:"interactive",phase:"awaiting_review",work_actions:{undo:true,redo:true,continue:false},pending_review:{id:"production_review",stage:"assets",document_revision:3}}} as TaskSessionDetailViewV1;
 const calls:Array<{kind:string;request:unknown}>=[];
 const api=Object.fromEntries(["creationUndo","creationRedo","creationContinue","creationConfirmReview"].map(kind=>[kind,async(request:unknown)=>{calls.push({kind,request});return detail;}])) as unknown as TaskSessionApi;
 const onContinue=vi.fn(),props={detail,api,busy:false,onContinue,apply:(action:()=>Promise<TaskSessionDetailViewV1>)=>{void action();},onFeedback:vi.fn()};
 const body=(busy=false)=><LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async next=>next}} systemLanguages={["zh-CN"]}><CreationWork {...props} busy={busy}/></LocaleProvider>;
 const view=render(body());
 const continueButton=screen.getByRole("button",{name:"继续制作"});expect(continueButton).toHaveProperty("disabled",true);fireEvent.click(continueButton);expect(onContinue).not.toHaveBeenCalled();
 for(const name of ["撤销","重做","确认此版本并继续"])fireEvent.click(screen.getByRole("button",{name}));
 expect(calls.map(call=>call.kind)).toEqual(["creationUndo","creationRedo","creationConfirmReview"]);
 for(const {request} of calls)expect(request).toMatchObject({task_session_id:detail.task_session_id,expected_revision:8,document_revision:3,operation_id:expect.stringMatching(/^task_session_operation_/)});
 expect(calls[2]!.request).toMatchObject({review_id:"production_review",stage:"assets"});
 view.rerender(body(true));for(const name of ["撤销","重做","确认此版本并继续"])expect(screen.getByRole("button",{name})).toHaveProperty("disabled",true);
 detail.creation!.work_actions={undo:false,redo:false,continue:false};
 view.rerender(body());for(const name of ["撤销","重做","继续制作"])expect(screen.getByRole("button",{name})).toHaveProperty("disabled",true);
 expect(screen.queryByRole("dialog")).toBeNull();
});
