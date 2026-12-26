import {openCreationDetails} from "../creation-detail-fixtures.js";
import {LocaleProvider} from "../../src/renderer/src/localization/LocaleProvider.js";
// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { applyCreationEdit, resourceRefSchema, type CreationEdit } from "@onepix/domain";
import type { TaskSessionDetailViewV1 } from "@onepix/contracts";
import type { TaskSessionApi } from "../../src/preload/task-session-api.js";
import { CreationWork } from "../../src/renderer/src/features/tasks/CreationWork.js";
import { creationFixture } from "../../../../packages/domain/test/creation-fixture.js";
afterEach(cleanup);
function completedPolicyDetail(): TaskSessionDetailViewV1 {
  return {
    task_session_id: `task_session_${"p".repeat(26)}`, revision: 1, phase: "idle", output_policy: "global",
    creation: { aggregate_revision: 17, phase: "completed", current_stage: "final", current_mode: "direct" },
    creation_document: creationFixture(),
    runs: [{ task_id: `task_${"p".repeat(26)}`, ordinal: 1, selected: true, status: "completed", artifact_available: true, updated_at: "2026-11-04T00:00:00Z" }],
  } as unknown as TaskSessionDetailViewV1;
}

it("compares selected text revisions on demand and navigates to the current shot without submitting an edit", async () => {
  const detail = completedPolicyDetail();
  detail.creation_document!.revision = 4;
  const query = {from_revision:1, to_revision:4};
  const get = vi.fn().mockResolvedValueOnce({...detail, creation_text_comparison:{
    ...query, changes:[{kind:"caption", source_id:"shot_1", shot_id:"shot_1", before:"昨日", after:"今日"}],
  }}).mockRejectedValueOnce(Error("missing_document_snapshot"));
  const apply = vi.fn();
  render(<ChineseWork api={{get} as unknown as TaskSessionApi} detail={detail} busy={false} onFeedback={vi.fn()} apply={apply} />);
  openCreationDetails();
  fireEvent.click(screen.getByText("对比剧本和字幕"));
  expect(get).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("原版本"), {target:{value:"1"}});
  fireEvent.click(screen.getByRole("button", {name:"对比版本"}));
  const source = await screen.findByRole("button", {name:"定位到镜头 1"});
  expect(get).toHaveBeenCalledWith({schema_version:1,task_session_id:detail.task_session_id,
    conversation_page_size:1,creation_text_comparison:query});
  const changes = screen.getByRole("region", {name:"文字改动"});
  expect(changes.textContent).toContain("昨日");
  expect(changes.textContent).toContain("今日");
  fireEvent.click(source);
  expect(document.activeElement).toBe(document.querySelector(".creation-shots > li"));
  fireEvent.change(screen.getByLabelText("对比版本号"), {target:{value:"2"}});
  expect(screen.queryByRole("region", {name:"文字改动"})).toBeNull();
  fireEvent.click(screen.getByRole("button", {name:"对比版本"}));
  expect(await screen.findByText("无法读取所选版本，请检查作品权限和版本号后重试。")).toBeTruthy();
  expect(apply).not.toHaveBeenCalled();
});

it("keeps the original recovery control available before any shots or artifacts exist", () => {
  const detail = completedPolicyDetail(), document = detail.creation_document!;
  if (document.work_kind !== "video") throw Error("Video fixture required");
  document.shots = [];
  document.artifacts = [];
  detail.creation!.phase = "working";
  detail.creation!.current_stage = "brief";
  const onContinue = vi.fn();
  render(<ChineseWork api={{} as TaskSessionApi} detail={detail} busy={false} onFeedback={vi.fn()} apply={vi.fn()} onContinue={onContinue} />);
  fireEvent.click(screen.getByRole("button", {name: "继续制作"}));
  expect(onContinue).toHaveBeenCalledOnce();
});

it("changes a completed work policy when only final execution bookkeeping advanced its version", async () => {
  const displayed = completedPolicyDetail(), latest = structuredClone(displayed);
  latest.creation!.aggregate_revision = 18;
  const original = structuredClone(displayed), failures: unknown[] = [];
  const get = vi.fn(async () => latest);
  const creationPolicy = vi.fn(async (request: Parameters<TaskSessionApi["creationPolicy"]>[0]) => {
    if (request.expected_revision !== 18) throw { code: "conflict", retryable: true };
    return { ...latest, creation: { ...latest.creation!, current_mode: request.requested_policy.mode } };
  });
  const props = { api: { get, creationPolicy } as unknown as TaskSessionApi, busy: false, onFeedback: vi.fn(),
    apply: async (action: () => Promise<TaskSessionDetailViewV1>) => {
      try { view.rerender(<ChineseWork {...props} detail={await action()} />); } catch (error) { failures.push(error); }
    } };
  const view = render(<ChineseWork {...props} detail={displayed} />); openCreationDetails();
  fireEvent.change(screen.getByLabelText("推进方式"), { target: { value: "interactive" } });
  await waitFor(() => expect((screen.getByLabelText("推进方式") as HTMLSelectElement).value).toBe("interactive"));
  expect(failures).toEqual([]);
  expect(creationPolicy.mock.calls.map(([request]) => request.expected_revision)).toEqual([17, 18]);
  expect(creationPolicy.mock.calls[1]![0]).toEqual({ ...creationPolicy.mock.calls[0]![0], expected_revision: 18 });
  expect(displayed).toEqual(original);
});

it.each(["document", "mode", "interval", "requested-mode", "creation-phase", "project", "output", "metadata", "run", "review", "non-conflict", "second-conflict"])("preserves a policy conflict for %s instead of overwriting concurrent work", async change => {
  const displayed = completedPolicyDetail(), latest = structuredClone(displayed), failure = { code: change === "non-conflict" ? "unavailable" : "conflict", retryable: true };
  latest.creation!.aggregate_revision = 18;
  if (change === "document") latest.creation_document!.revision++;
  if (change === "mode") latest.creation!.current_mode = "plan_review";
  if (change === "interval") {
    displayed.creation!.current_mode = latest.creation!.current_mode = "interactive";
    latest.creation!.automatic_interval = "script";
  }
  if (change === "requested-mode") latest.creation!.requested_mode = "plan_review";
  if (change === "creation-phase") latest.creation!.phase = "working";
  if (change === "project") latest.project_id = `project_${"p".repeat(26)}`;
  if (change === "output") latest.output_policy = "project";
  if (change === "metadata") latest.revision++;
  if (change === "run") latest.runs[0]!.status = "running";
  if (change === "review") latest.creation!.pending_review = { id: "new-review" } as never;
  const failures: unknown[] = [], get = vi.fn(async () => latest), creationPolicy = vi.fn(async () => { throw failure; });
  render(<ChineseWork api={{ get, creationPolicy } as unknown as TaskSessionApi} detail={displayed} busy={false} onFeedback={vi.fn()} apply={async action => { try { await action(); } catch (error) { failures.push(error); } }} />); openCreationDetails();
  fireEvent.change(screen.getByLabelText("推进方式"), { target: { value: displayed.creation!.current_mode === "interactive" ? "plan_review" : "interactive" } });
  await waitFor(() => expect(failures).toEqual([failure]));
  expect(creationPolicy).toHaveBeenCalledTimes(change === "second-conflict" ? 2 : 1);
  expect(get).toHaveBeenCalledTimes(change === "non-conflict" ? 0 : 1);
  expect((screen.getByLabelText("推进方式") as HTMLSelectElement).value).toBe(displayed.creation!.current_mode);
});

it("routes candidate, subtitle/duration locks and protected narration controls through real document edits", async () => {
  let document = creationFixture();
  document.audio_tracks = [{id:"voice",role:"narration",locked:true,clips:[{
    id:"voice_clip",artifact:{id:"local_video",revision:0},start_frame:0,duration_frames:100,source_in_frame:0,gain:1,
  }]}];
  const edits: CreationEdit[] = [];
  const failures: unknown[] = [];
  const detail = () => ({task_session_id:`task_session_${"a".repeat(26)}`,
    creation:{aggregate_revision:document.revision,current_stage:"script",current_mode:"interactive"},
    creation_document:document,
  }) as unknown as TaskSessionDetailViewV1;
  const api = {creationEdit:async (request:Parameters<TaskSessionApi["creationEdit"]>[0]) => {
    expect(request.document_revision).toBe(document.revision);
    edits.push(request.edit);
    document = applyCreationEdit(document,request.edit);
    return detail();
  }} as TaskSessionApi;
  const props = {api,busy:false,onFeedback:vi.fn(),apply:async (action:()=>Promise<TaskSessionDetailViewV1>)=>{
    try {
      const next = await action();
      view.rerender(<ChineseWork {...props} detail={next} />);
    } catch(error) { failures.push(error); }
  }};
  const view = render(<ChineseWork {...props} detail={detail()} />); openCreationDetails();
  const first = () => within(globalThis.document.querySelector(".creation-shots > li")! as HTMLElement);
  fireEvent.change(first().getByLabelText("候选画面"),{target:{value:"image_b:0"}});
  await waitFor(()=>expect(document.shots[0]!.selected_visual).toEqual({id:"image_b",revision:0}));
  expect(document.timeline.clips[0]!.artifact).toEqual({id:"image_b",revision:0});
  fireEvent.click(first().getByLabelText("锁定画面"));
  await waitFor(()=>expect((first().getByLabelText("候选画面") as HTMLSelectElement).disabled).toBe(true));
  fireEvent.click(first().getByLabelText("锁定字幕"));
  await waitFor(()=>expect((screen.getByLabelText("镜头 1 字幕") as HTMLTextAreaElement).disabled).toBe(true));
  fireEvent.click(first().getByLabelText("锁定时长"));
  await waitFor(()=>expect((first().getByLabelText("时长（帧）") as HTMLInputElement).disabled).toBe(true));
  fireEvent.click(first().getByLabelText("锁定时长"));
  await waitFor(()=>expect((first().getByLabelText("时长（帧）") as HTMLInputElement).disabled).toBe(false));
  fireEvent.blur(first().getByLabelText("时长（帧）"),{target:{value:"180"}});
  await waitFor(()=>expect(failures).toHaveLength(1));
  expect(failures[0]).toMatchObject({code:"LOCKED"});
  expect(document.shots[0]!.duration_frames).toBe(200);
  fireEvent.click(first().getByLabelText("锁定画面"));
  await waitFor(()=>expect(document.shots[0]!.locked.visual).toBe(false));
  fireEvent.click(first().getByLabelText("锁定字幕"));
  await waitFor(()=>expect(document.shots[0]!.locked.caption).toBe(false));
  fireEvent.blur(first().getByLabelText("时长（帧）"),{target:{value:"180"}});
  await waitFor(()=>expect(document.shots[0]!.duration_frames).toBe(180));
  const protectedClips = structuredClone(document.audio_tracks[0]!.clips);
  fireEvent.click(screen.getByLabelText("锁定旁白 voice"));
  await waitFor(()=>expect(document.audio_tracks[0]!.locked).toBe(false));
  fireEvent.click(screen.getByLabelText("锁定旁白 voice"));
  await waitFor(()=>expect(document.audio_tracks[0]!.locked).toBe(true));
  expect(document.audio_tracks[0]!.clips).toEqual(protectedClips);
  expect(edits.map(edit=>edit.type)).toEqual(["select_visual","set_lock","set_lock","set_lock","set_lock","set_duration","set_lock","set_lock","set_duration","set_audio_lock","set_audio_lock"]);
});

it("edits one dialogue caption in place using its utterance identity and the existing lock",async()=>{
 let document=creationFixture();const shot=document.shots[0]!;
 shot.performance={schema_version:2,shot_id:shot.id,layout:{id:"room",revision:0,digest:"a".repeat(64)},visible_instance_ids:[],dialogue_cues:["line_a","line_b","line_c"].map(utterance_id=>({utterance_id,delivery:"narration"})),speaker_targets:[],views:[],start_states:[],end_states:[],action:"",gaze:"",axis_id:"axis"};
 shot.dialogue_captions={schema_version:1,cues:["line_a","line_b","line_c"].map((utterance_id,i)=>({utterance_id,text:`line ${i+1}`,start_frame:i*40,duration_frames:30,text_source:"screenplay",timing_source:"clock"}))};
 const edits:CreationEdit[]=[],detail=()=>({task_session_id:`task_session_${"a".repeat(26)}`,creation:{aggregate_revision:document.revision,current_stage:"script",current_mode:"interactive"},creation_document:document}) as unknown as TaskSessionDetailViewV1;
 const api={creationEdit:async(request:Parameters<TaskSessionApi["creationEdit"]>[0])=>{edits.push(request.edit);document=applyCreationEdit(document,request.edit);return detail();}} as TaskSessionApi;
 const props={api,busy:false,onFeedback:vi.fn(),apply:async(action:()=>Promise<TaskSessionDetailViewV1>)=>{view.rerender(<ChineseWork {...props} detail={await action()}/>);}};
 const view=render(<ChineseWork {...props} detail={detail()}/>);openCreationDetails();
 const second=screen.getByLabelText("镜头 1 字幕 · 2");fireEvent.blur(second,{target:{value:"only middle changed"}});
 await waitFor(()=>expect(document.shots[0]!.dialogue_captions!.cues[1]!.text).toBe("only middle changed"));
 expect(edits[0]).toEqual({type:"set_dialogue_caption",expected_revision:0,shot_id:shot.id,utterance_id:"line_b",text:"only middle changed"});
 expect(document.shots[0]!.dialogue_captions!.cues.map(cue=>cue.text)).toEqual(["line 1","only middle changed","line 3"]);
 fireEvent.click(within(globalThis.document.querySelector(".creation-shots > li")! as HTMLElement).getByLabelText("锁定字幕"));
 await waitFor(()=>expect((screen.getByLabelText("镜头 1 字幕 · 2") as HTMLTextAreaElement).disabled).toBe(true));
 expect((screen.getByLabelText("镜头 1 字幕 · 1") as HTMLTextAreaElement).disabled).toBe(true);
});

it("edits optional short-drama titles and character introductions through creation edits", async () => {
  let document = creationFixture();
  document.production = { schema_version: 1, recipe: { id: "short-drama", version: "1.0.0" } };
  const shot = document.shots[0]!;
  const state = { instance_id: "lin_instance", position: { x: 0, y: 0, z: 0 }, pose: "", held_instance_ids: [] };
  shot.performance = { schema_version: 2, shot_id: shot.id, layout: { id: "room", revision: 0, digest: "a".repeat(64) }, visible_instance_ids: [state.instance_id], dialogue_cues: [], speaker_targets: [], views: [], start_states: [state], end_states: [state], action: "", gaze: "", axis_id: "axis" };
  shot.dialogue_captions = { schema_version: 1, cues: [] };
  const detail = (): TaskSessionDetailViewV1 => ({ ...completedPolicyDetail(), creation_document: document, creation_production: {
    schema_version: 1, assets: [], dialogue: [], boards: [], assessment: "not-assessed" as const,
    episode_presentation: { series_title: "窗边故事", episode_number: 3 },
    roles: [{ id: "lin", name: "林清", instance_id: state.instance_id }, { id: "an", name: "安然", instance_id: "an_instance" }],
  } });
  const creationEdit = vi.fn(async (request: Parameters<TaskSessionApi["creationEdit"]>[0]) => {
    expect(request.document_revision).toBe(document.revision);
    document = applyCreationEdit(document, request.edit);
    return detail();
  });
  const props = { api: { creationEdit } as unknown as TaskSessionApi, busy: false, onFeedback: vi.fn(), apply: async (action: () => Promise<TaskSessionDetailViewV1>) => {
    view.rerender(<ChineseWork {...props} detail={await action()} />);
  } };
  const view = render(<ChineseWork {...props} detail={detail()} />); openCreationDetails();
  expect((screen.getByLabelText("显示片头") as HTMLInputElement).checked).toBe(false);
  expect((screen.getByLabelText("显示片尾") as HTMLInputElement).checked).toBe(false);
  fireEvent.click(screen.getByLabelText("显示片头"));
  await waitFor(() => expect(document.shots[0]!.overlays).toEqual([{ id: "opening", kind: "opening", series_title: "窗边故事", episode_number: 3, start_frame: 0, duration_frames: 60 }]));
  fireEvent.blur(screen.getByLabelText("片头剧名"), { target: { value: "光与房间" } });
  await waitFor(() => expect(document.shots[0]!.overlays?.[0]).toMatchObject({ series_title: "光与房间" }));
  fireEvent.click(screen.getByLabelText("显示片尾"));
  await waitFor(() => expect(document.shots.at(-1)!.overlays?.[0]).toMatchObject({ kind: "ending", start_frame: 140, duration_frames: 60 }));

  const first = () => within(globalThis.document.querySelector(".creation-shots > li")! as HTMLElement);
  expect(first().queryByLabelText("介绍角色 安然")).toBeNull();
  fireEvent.click(first().getByLabelText("介绍角色 林清"));
  await waitFor(() => expect(document.shots[0]!.overlays?.[1]).toMatchObject({ kind: "character", role_id: "lin", name: "林清", placement: "left" }));
  fireEvent.blur(first().getByLabelText("身份"), { target: { value: "记者" } });
  await waitFor(() => expect(document.shots[0]!.overlays?.[1]).toMatchObject({ identity: "记者" }));
  fireEvent.blur(first().getByLabelText("出现时间（秒）"), { target: { value: "1.5" } });
  await waitFor(() => expect(document.shots[0]!.overlays?.[1]).toMatchObject({ start_frame: 45 }));
  expect(creationEdit.mock.calls.at(-1)?.[0]).toMatchObject({ expected_revision: 17, document_revision: 5, edit: { type: "set_short_drama_overlays", expected_revision: 5, shot_id: shot.id } });
});

it("shows admitted neutral fallback and suppression separately from explicitly selected neutral",()=>{
 const document=creationFixture(),ref={id:"onepix-neutral",kind:"style" as const,scope:{kind:"global" as const},revision:1,digest:"a".repeat(64)};
 const detail={task_session_id:`task_session_${"f".repeat(26)}`,creation:{aggregate_revision:0,current_stage:"script",current_mode:"interactive"},creation_document:document,creation_style_provenance:{ref,source:"product_fallback",automatic_context_suppressed:true}} as TaskSessionDetailViewV1;
 const props={api:{} as TaskSessionApi,busy:false,apply:vi.fn(),onFeedback:vi.fn()};const view=render(<ChineseWork {...props} detail={detail}/>); openCreationDetails();
 expect(screen.getByText(/渲染样式：产品中性兜底/).textContent).toContain("已关闭自动样式上下文");
 view.rerender(<ChineseWork {...props} detail={{...detail,creation_style_provenance:{ref,source:"explicit",automatic_context_suppressed:false}}}/>);
 expect(screen.getByText(/渲染样式：明确选择/)).toBeDefined();expect(screen.queryByText(/产品中性兜底/)).toBeNull();expect(screen.queryByText(/已关闭自动样式上下文/)).toBeNull();
 expect(screen.queryByText(/此运行已停止，阶段预览与质量报告当前不可用/)).toBeNull();
 view.rerender(<ChineseWork {...props} detail={{...detail,runs:[{task_id:"task_original",ordinal:1,selected:true,status:"failed",artifact_available:false,updated_at:"2026-10-05T00:00:00Z"}]}}/>);
 expect(screen.getByText(/此运行已停止，阶段预览与质量报告当前不可用/)).toBeDefined();
});

it("labels the document's font as a planned choice without claiming it is the effective template font", () => {
  const document = creationFixture();
  document.style_selection = { schema_version: 1, title_font: "ma-shan-zheng" };
  const detail = { ...completedPolicyDetail(), creation_document: document };
  const props = { api: {} as TaskSessionApi, busy: false, apply: vi.fn(), onFeedback: vi.fn() };
  const view = render(<ChineseWork {...props} detail={detail} />);
  openCreationDetails();
  expect(screen.getByText("方案标题字体：马善政毛笔楷体")).toBeDefined();

  view.rerender(<ChineseWork {...props} detail={{ ...detail, creation_document: creationFixture() }} />);
  expect(screen.queryByText(/方案标题字体/)).toBeNull();
});

it("shows the saved delivery FPS on the current work", () => {
  const document = creationFixture();
  document.delivery_fps = { numerator: 30000, denominator: 1001 };
  const detail = { ...completedPolicyDetail(), creation_document: document };
  render(<ChineseWork api={{} as TaskSessionApi} detail={detail} busy={false} apply={vi.fn()} onFeedback={vi.fn()} />);
  openCreationDetails();
  expect(screen.getByText("交付帧率：29.97 fps")).toBeDefined();
});

it.each([
  ["zh-CN", "标题文字：PingFang SC · 颜色 #C4A373 · 72 像素 · 字重 700 · 斜体", "对白字幕：Noto Sans SC · 36 像素 · 正体", "对白字幕：颜色 #FFF0AB"],
  ["en-US", "Title text: PingFang SC · Color #C4A373 · 72 px · Weight 700 · Italic", "Dialogue captions: Noto Sans SC · 36 px · Upright", "Dialogue captions: Color #FFF0AB"],
] as const)("shows the selected title and dialogue caption typography in %s", async (locale, title, captions, onlyCaptionColor) => {
  const document = creationFixture();
  document.style_selection = {
    schema_version: 1,
    title_font: "ma-shan-zheng",
    title_font_pin: { kind: "system", name: "PingFang SC", resource: resourceRefSchema.parse({ schema_version: 1, task_id: `task_${"a".repeat(26)}`, id: `res_${"b".repeat(26)}`, digest: "b".repeat(64) }) },
    subtitle_font_pin: { kind: "packaged", name: "Noto Sans SC", id: "noto-sans-sc", digest: "c".repeat(64) },
    title_typography: { color: "#C4A373", size_px: 72, weight: 700, italic: true },
    subtitle_typography: { size_px: 36, italic: false },
  };
  const detail = completedPolicyDetail();
  const settings = { get: async () => ({ ui_language: locale }), update: async (value: Readonly<Record<string, unknown>>) => ({ ...value }) };
  const props = { api: {} as TaskSessionApi, busy: false, apply: vi.fn(), onFeedback: vi.fn() };
  const view = (creation_document: typeof document) => <LocaleProvider settings={settings}><CreationWork {...props} detail={{ ...detail, creation_document }} /></LocaleProvider>;
  const rendered = render(view(document));
  openCreationDetails();
  expect(await screen.findByText(title)).toBeDefined();
  expect(screen.getByText(captions)).toBeDefined();
  expect(screen.queryByText(/Planned title font|方案标题字体/u)).toBeNull();

  rendered.rerender(view({ ...document, style_selection: { schema_version: 1, subtitle_typography: { color: "#FFF0AB" } } }));
  expect(screen.queryByText(title)).toBeNull();
  expect(screen.queryByText(captions)).toBeNull();
  expect(screen.getByText(onlyCaptionColor)).toBeDefined();
});

it.each(["en-US","zh-CN"])("shows localized %s source status after 32 checks and fences old scoped events",async locale=>{
 const document=creationFixture(),artifact=document.artifacts[0]!;if(artifact.kind==="text")throw Error("fixture");
 const id=`adoption_${"a".repeat(26)}`;
 const detail={task_session_id:`task_session_${"a".repeat(26)}`,creation:{aggregate_revision:0,current_stage:"script",current_mode:"interactive"},creation_document:document,creation_source_links:[{adoption_id:id,path:"source/picture.png",status:"changed",refresh_revision:34,checked_at:"2026-10-01T00:00:00.000Z",affected_shots:["shot_1","shot_2"],artifact:artifact.content,snapshot_status:"retained"}],creation_source_links_truncated:true} as unknown as TaskSessionDetailViewV1;
 const listeners:Array<(paths?:readonly string[])=>void>=[];const workspace={onFilesChanged:vi.fn((_scope,listener)=>{listeners.push(listener);return ()=>{};})};
 const settings={get:async()=>({ui_language:locale}),update:async(value:Readonly<Record<string,unknown>>)=>({...value})};
 const onFeedback=vi.fn(),props={api:{} as TaskSessionApi,workspace,busy:false,apply:vi.fn(),onFeedback};
 const body=(value:TaskSessionDetailViewV1)=><LocaleProvider settings={settings}><CreationWork {...props} detail={value}/></LocaleProvider>;
 const view=render(body(detail)); openCreationDetails(); const en=locale==="en-US";
 const region=await screen.findByRole("region",{name:en?"Source materials":"素材来源"});
 expect(within(region).getByText(en?/Source content changed/:/来源内容已变更/)).toBeDefined();
 expect(within(region).getByText(en?/Affected shots: 1, 2/:/受影响镜头：1、2/)).toBeDefined();
 expect(within(region).getByText(en?/Last checked:/:/最后检查：/)).toBeDefined();
 expect(within(region).getByText(en?/latest 128 sources/:/最近 128 个来源/)).toBeDefined();
 const button=within(region).getByRole("button",{name:en?"Request source refresh":"请求刷新来源"});expect((button as HTMLButtonElement).disabled).toBe(false);fireEvent.click(button);
 expect(onFeedback).toHaveBeenCalledWith(expect.stringContaining(id));expect(onFeedback).toHaveBeenCalledWith(expect.stringContaining("34"));expect(onFeedback).toHaveBeenCalledWith(expect.stringContaining(en?"Keep the current snapshot":"保留当前快照"));
 openCreationDetails(); const old=listeners.at(-1)!;old(["source/picture.png"]);await waitFor(()=>expect(screen.getByText(en?/Source status needs refresh/:/来源状态待刷新/)).toBeDefined());
 view.rerender(body({...detail,task_session_id:`task_session_${"b".repeat(26)}`}));
 openCreationDetails(); await waitFor(()=>expect(screen.getByText(en?/Source content changed/:/来源内容已变更/)).toBeDefined());
 old(["source/picture.png"]);await new Promise(resolve=>setTimeout(resolve,0));
 expect(screen.queryByText(en?/Source status needs refresh/:/来源状态待刷新/)).toBeNull();
 view.rerender(body({...detail,creation_source_links:detail.creation_source_links!.map(link=>({...link,snapshot_status:"unavailable",status:"snapshot-unavailable"}))}));
 openCreationDetails(); expect(screen.getByRole("alert").textContent).toContain(en?"Cannot verify":"无法核验");
 expect((screen.getByRole("button",{name:en?"Request source refresh":"请求刷新来源"}) as HTMLButtonElement).disabled).toBe(true);
});

it("opens the initial phase proxy at its exact revision before any feedback",async()=>{
 const document=creationFixture(),artifact={schema_version:1 as const,id:`art_${"p".repeat(26)}`,task_id:"task_fixture",kind:"video" as const,digest:"a".repeat(64)};
 const detail={task_session_id:`task_session_${"a".repeat(26)}`,creation:{aggregate_revision:0,current_stage:"rough_cut",current_mode:"interactive",phase_preview:{phase_id:"phase_original",document_revision:7,preview:artifact}},creation_document:document} as unknown as TaskSessionDetailViewV1;
 const get=vi.fn(async()=>{throw Error("read probe");});
 render(<ChineseWork api={{get} as unknown as TaskSessionApi} detail={detail} busy={false} apply={vi.fn()} onFeedback={vi.fn()}/>); openCreationDetails();
 const region=screen.getByRole("region",{name:"阶段粗剪预览"}),disclosure=region.querySelector("details")!;
 disclosure.open=true;fireEvent(disclosure,new Event("toggle"));
 await waitFor(()=>expect(get).toHaveBeenCalledWith({schema_version:1,task_session_id:detail.task_session_id,creation_preview:{document_revision:7,artifact}}));
});

it("shows the exact explicit spoken parts separately from visual intent and captions",()=>{
 const document=creationFixture();document.shots[0]!.narration={schema_version:1,parts:["First spoken part.","Second spoken part."]};document.shots[0]!.intent="Visual intent only";document.shots[0]!.caption="Subtitle only";
 const detail={task_session_id:`task_session_${"a".repeat(26)}`,creation:{aggregate_revision:0,current_stage:"rough_cut",current_mode:"interactive"},creation_document:document} as unknown as TaskSessionDetailViewV1;
 render(<ChineseWork api={{} as TaskSessionApi} detail={detail} busy={false} apply={vi.fn()} onFeedback={vi.fn()}/>); openCreationDetails();
 const region=screen.getByRole("region",{name:"镜头 1 旁白"});expect(within(region).getByText("First spoken part.")).toBeDefined();expect(within(region).getByText("Second spoken part.")).toBeDefined();expect(region.textContent).not.toContain("Visual intent only");expect(region.textContent).not.toContain("Subtitle only");
});

it("keeps manual review and exact bounded repair requests beside the corresponding report",()=>{
 const document=creationFixture(),onFeedback=vi.fn();
 const report={id:"quality_original",work:{revision:3},artifacts:[],findings:[{id:"caption_issue",category:"placeholder-copy",source:"hard-check",status:"concern",targets:[{kind:"cue",id:"caption:shot_1"}],explanation:"Example caption",coverage:{kind:"authored-text",examined_ids:["caption:shot_1"],expected_ids:["caption:shot_1"]},remedies:[{kind:"text",target:{kind:"cue",id:"caption:shot_1"},explanation:"Correct this caption",estimated_cost:{kind:"local"}}]}]};
 const detail={task_session_id:`task_session_${"a".repeat(26)}`,creation:{aggregate_revision:0,current_stage:"final",current_mode:"interactive",quality_report:{status:"current",report}},creation_document:document} as unknown as TaskSessionDetailViewV1;
 const props={api:{} as TaskSessionApi,detail,busy:false,apply:vi.fn(),onFeedback},view=render(<ChineseWork {...props}/>); openCreationDetails();
 fireEvent.click(screen.getByRole("button",{name:"请求复查"}));expect(onFeedback).toHaveBeenLastCalledWith(expect.stringContaining("先读取当前质量报告"));
 openCreationDetails(); fireEvent.click(screen.getByRole("button",{name:"请求局部修复"}));expect(onFeedback).toHaveBeenLastCalledWith(expect.stringContaining("镜头 1 字幕"));expect(onFeedback).toHaveBeenLastCalledWith(expect.stringContaining("不改动其他镜头和锁定音轨"));
 openCreationDetails(); expect(onFeedback.mock.calls.at(-1)![0]).not.toMatch(/quality_original|caption_issue|shot_1/);expect(screen.getByText("需关注 · 示例文字 · 镜头 1 字幕")).toBeDefined();
 expect(detail.creation!.quality_report!.report).toBe(report);
 expect(screen.getByText("仅修改作品，重新编码另计；不重新生成素材。")).toBeDefined();
 view.rerender(<ChineseWork {...props} detail={{...detail,creation:{...detail.creation!,quality_report:{status:"stale",report} as never}}}/>);
 expect((screen.getByRole("button",{name:"请求局部修复"}) as HTMLButtonElement).disabled).toBe(true);
 expect((screen.getByRole("button",{name:"请求复查"}) as HTMLButtonElement).disabled).toBe(false);
 const unknown={...report,findings:[{...report.findings[0]!,targets:[{kind:"cue",id:"unmapped_cue"}]}]};
 view.rerender(<ChineseWork {...props} detail={{...detail,creation:{...detail.creation!,quality_report:{status:"current",report:unknown} as never}}}/>);
 openCreationDetails(); fireEvent.click(screen.getByRole("button",{name:"请求局部修复"}));
 const draft=onFeedback.mock.calls.at(-1)![0];expect(draft).toContain("需确认位置");expect(draft).toContain("目标或问题无法唯一对应时先澄清");expect(draft).not.toContain("镜头 1");
});

it("names the exact dialogue caption in quality feedback without exposing internal cue identifiers",()=>{
 const document=creationFixture(),shot=document.shots[0]!,onFeedback=vi.fn();
 shot.dialogue_captions={schema_version:1,cues:["line_a","line_b"].map((utterance_id,i)=>({utterance_id,text:`Line ${i+1}`,start_frame:i*30,duration_frames:30,text_source:"screenplay",timing_source:"clock"}))};
 const report={id:"quality_original",work:{revision:0},artifacts:[],findings:[{id:"caption_issue",category:"text-bounds",source:"hard-check",status:"concern",targets:[{kind:"cue",id:"dialogue:line_b"}],explanation:"Caption overflows",coverage:{kind:"authored-text",examined_ids:["dialogue:line_b"],expected_ids:["dialogue:line_b"]},remedies:[{kind:"text",target:{kind:"cue",id:"dialogue:line_b"},explanation:"Adjust caption",estimated_cost:{kind:"local"}}]}]};
 const detail={task_session_id:`task_session_${"a".repeat(26)}`,creation:{aggregate_revision:0,current_stage:"final",current_mode:"interactive",quality_report:{status:"current",report}},creation_document:document} as unknown as TaskSessionDetailViewV1;
 render(<ChineseWork api={{} as TaskSessionApi} detail={detail} busy={false} apply={vi.fn()} onFeedback={onFeedback}/>);openCreationDetails();
 fireEvent.click(screen.getByRole("button",{name:"请求局部修复"}));
 expect(onFeedback).toHaveBeenCalledWith(expect.stringContaining("镜头 1 字幕 · 2"));
 expect(onFeedback.mock.calls.at(-1)![0]).not.toContain("dialogue:line_b");
});

function ChineseWork(props:Parameters<typeof CreationWork>[0]){return <LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async next=>next}} systemLanguages={["zh-CN"]}><CreationWork {...props}/></LocaleProvider>;}

it.each([
  ["roll_visual_cut",{left_clip_id:"clip_1",right_clip_id:"clip_2"},"200 → 204"],
  ["slide_visual_clip",{left_clip_id:"clip_1",clip_id:"clip_2",right_clip_id:"clip_3"},"200–400 → 204–404"],
  ["slip_visual_clip",{clip_id:"clip_3"},"0 → 4"],
  ["roll_audio_cut",{track_id:"sync",left_clip_id:"a",right_clip_id:"b"},"400 → 404"],
] as const)("previews and submits %s by frame using the same revision and clip IDs as CLI edit", async (kind, ids, frames) => {
  const detail=completedPolicyDetail(),work=creationFixture();
  work.revision=3;
  work.audio_tracks=[{id:"sync",role:"source",locked:false,clips:["a","b"].map((id,i)=>({
    id,artifact:{id:"local_video",revision:0},start_frame:200+200*i,duration_frames:200,source_in_frame:0,gain:1,
  }))}];
  detail.creation_document=work;
  const creationEdit=vi.fn(async (req: Parameters<TaskSessionApi["creationEdit"]>[0]) => ({
    ...detail,creation_document:applyCreationEdit(work,req.edit),
  }));
  render(<ChineseWork api={{creationEdit} as unknown as TaskSessionApi} detail={detail} busy={false}
    apply={async action=>{await action();}} onFeedback={vi.fn()}/>);
  openCreationDetails();
  fireEvent.click(screen.getByText("精确剪辑"));
  fireEvent.change(screen.getByLabelText("剪辑方式"),{target:{value:kind}});
  fireEvent.change(screen.getByLabelText("偏移帧数"),{target:{value:"4"}});
  expect(screen.getByText(frames,{exact:false})).toBeTruthy();
  expect(creationEdit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button",{name:"应用剪辑"}));
  await waitFor(()=>expect(creationEdit).toHaveBeenCalledOnce());
  expect(creationEdit.mock.calls[0]![0]).toMatchObject({schema_version:1,task_session_id:detail.task_session_id,
    expected_revision:17,document_revision:3,edit:{...ids,type:kind,expected_revision:3,delta_frames:4}});
  expect(work.revision).toBe(3);
});

it("requires a valid cut, honours locks and confirms affected transition parameters before precision edits", () => {
  const detail=completedPolicyDetail(),work=creationFixture();
  work.shots[2]!.locked.duration=true;
  work.timeline.transitions=[{id:"fade",kind:"crossfade",duration_frames:12,left_clip_id:"clip_1",right_clip_id:"clip_2"}];
  detail.creation_document=work;
  const apply=vi.fn();
  render(<ChineseWork api={{} as TaskSessionApi} detail={detail} busy={false} apply={apply} onFeedback={vi.fn()}/>);
  openCreationDetails();
  fireEvent.click(screen.getByText("精确剪辑"));
  const submit=()=>screen.getByRole("button",{name:"应用剪辑"}) as HTMLButtonElement;
  fireEvent.change(screen.getByLabelText("偏移帧数"),{target:{value:"200"}});
  expect(submit().disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("偏移帧数"),{target:{value:"1"}});
  expect(submit().disabled).toBe(true);
  fireEvent.click(screen.getByLabelText(/保留现有转场参数/u));
  expect(submit().disabled).toBe(false);
  fireEvent.change(screen.getByLabelText("目标片段或切点"),{target:{value:"1"}});
  expect(submit().disabled).toBe(true);
  expect(screen.getByText(/已锁定/u)).toBeTruthy();
  expect(apply).not.toHaveBeenCalled();
});

it("exposes source cuts between independently authored tracks", async () => {
  const detail=completedPolicyDetail(),work=creationFixture();
  work.audio_tracks=["a","b"].map((id,i)=>({id,role:"source",locked:false,clips:[{
    id:"sound_"+id,artifact:{id:"local_video",revision:0},start_frame:200+200*i,duration_frames:200,source_in_frame:i*8,gain:1,
  }]}));
  detail.creation_document=work;
  const creationEdit=vi.fn(async (_: Parameters<TaskSessionApi["creationEdit"]>[0])=>detail);
  render(<ChineseWork api={{creationEdit} as unknown as TaskSessionApi} detail={detail} busy={false}
    apply={async action=>{await action();}} onFeedback={vi.fn()}/>);
  openCreationDetails();
  fireEvent.click(screen.getByText("精确剪辑"));
  fireEvent.change(screen.getByLabelText("剪辑方式"),{target:{value:"roll_audio_cut"}});
  fireEvent.change(screen.getByLabelText("偏移帧数"),{target:{value:"-2"}});
  fireEvent.click(screen.getByRole("button",{name:"应用剪辑"}));
  expect(creationEdit.mock.calls[0]?.[0].edit).toEqual({type:"roll_audio_cut",track_id:"a",right_track_id:"b",
    left_clip_id:"sound_a",right_clip_id:"sound_b",expected_revision:0,delta_frames:-2});
});
