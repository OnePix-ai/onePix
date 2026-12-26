import {openCreationDetails} from "../creation-detail-fixtures.js";
import {LocaleProvider} from "../../src/renderer/src/localization/LocaleProvider.js";
// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { TaskSessionDetailViewV1 } from "@onepix/contracts";
import { artifactRefSchema, previewRefSchema } from "@onepix/domain";
import type { TaskSessionApi } from "../../src/preload/task-session-api.js";
import { CreationPreview, CreationWork } from "../../src/renderer/src/features/tasks/CreationWork.js";
afterEach(cleanup);
it.each([
  {task_id:"task_"+"x".repeat(26)},
  {digest:"e".repeat(64)},
  {expires_at:"2020-01-01T00:00:00Z"},
])("does not expose a stale or mismatched preview grant %o",async mismatch=>{
  const artifact=artifactRefSchema.parse({schema_version:1,task_id:"task_"+"a".repeat(26),id:"art_"+"b".repeat(26),kind:"image",digest:"c".repeat(64)});
  const preview=previewRefSchema.parse({schema_version:1,task_id:artifact.task_id,id:"preview_"+"d".repeat(26),
    digest:artifact.digest,media_type:"image/png",expires_at:"2099-01-01T00:00:00Z",...mismatch});
  const api={get:async()=>({creation_preview:preview})} as unknown as TaskSessionApi;
  const detail={task_session_id:"task_session_"+"e".repeat(26)} as TaskSessionDetailViewV1;
  render(<CreationPreview api={api} detail={detail} artifact={artifact} documentRevision={1}/>);
  const disclosure=screen.getByText("View image preview").closest("details")!;
  disclosure.open=true;
  fireEvent(disclosure,new Event("toggle"));
  await screen.findByRole("button",{name:"Read preview again"});
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.queryByRole("toolbar")).toBeNull();
});

it("loads expanded previews once per immutable identity and retains the producing revision", async () => {
  const artifact = artifactRefSchema.parse({
    schema_version: 1,
    task_id: `task_${"a".repeat(26)}`,
    id: `art_${"b".repeat(26)}`,
    kind: "image",
    digest: "c".repeat(64)
  });
  const ref = previewRefSchema.parse({
    schema_version: 1,
    task_id: artifact.task_id,
    id: `preview_${"d".repeat(26)}`,
    digest: artifact.digest,
    media_type: "image/png",
    expires_at: "2099-01-01T00:00:00Z"
  });
  const get = vi.fn(async () => ({
    creation_preview: ref
  }) as TaskSessionDetailViewV1);
  const api = {
    get
  } as unknown as TaskSessionApi;
  const detail = {
    task_session_id: `task_session_${"a".repeat(26)}`,
    creation: {
      document_revision: 1
    }
  } as TaskSessionDetailViewV1;
  const view = render(<ChinesePreview api={api} detail={detail} artifact={artifact} documentRevision={1} />);
  expect(get).not.toHaveBeenCalled();
  const disclosure = screen.getByText("查看图像预览").closest("details")!;
  disclosure.open = true;
  fireEvent(disclosure, new Event("toggle"));
  const image = await screen.findByAltText("作品素材预览");
  const original = `onepix-media://${ref.id}/${artifact.digest}.png`;
  const open = screen.getByRole("button",{name:"放大查看作品素材预览"});
  open.focus();
  fireEvent.click(open);
  const dialog = screen.getByRole("dialog",{name:"放大查看作品素材预览"});
  expect(within(dialog).getByRole("img").getAttribute("src")).toBe(original);
  fireEvent.keyDown(window,{key:"Escape"});
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(open);
  fireEvent.click(screen.getByRole("button",{name:"放大"}));
  expect(image.style.zoom).toBe("1.25");
  fireEvent.click(screen.getByRole("button",{name:"缩小"}));
  expect(image.style.zoom).toBe("1");
  fireEvent.click(screen.getByRole("button",{name:"选择缩放比例"}));
  fireEvent.click(screen.getByText("适应窗口"));
  expect(image.style.zoom).toBe("");
  expect(image.getAttribute("src")).toBe(original);
  expect(get).toHaveBeenCalledWith(expect.objectContaining({
    creation_preview: {
      document_revision: 1,
      artifact
    }
  }));
  view.rerender(<ChinesePreview api={api} detail={{
    ...detail,
    creation: {
      ...detail.creation!,
      document_revision: 2
    }
  }} artifact={artifact} documentRevision={1} />);
  await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
  view.unmount();
  render(<ChinesePreview api={api} detail={detail} artifact={artifact} documentRevision={1} />);
  const restored = screen.getByText("查看图像预览").closest("details")!;
  restored.open = true;
  fireEvent(restored, new Event("toggle"));
  await screen.findByAltText("作品素材预览");
  expect(get).toHaveBeenCalledTimes(1);
});

it("opens the exact shot candidate inside work review without changing selection or closing the review", async () => {
  const media = (revision:number, digit:string) => ({
    id:"keyframe", revision, kind:"image",
    content:{schema_version:1,task_id:"task_"+"a".repeat(26),id:"art_"+digit.repeat(26),kind:"image",digest:digit.repeat(64)},
  });
  const candidate=media(2,"b");
  const detail = {
    task_session_id: `task_session_${"a".repeat(26)}`,
    creation: { aggregate_revision: 4, current_mode: "interactive", current_stage: "visual" },
    creation_document: { work_kind:"video", revision: 4, shots: [{ id: "shot", intent: "First", duration_frames: 30, locked: {},
      candidates: [{id:"keyframe",revision:2}], selected_visual:{id:"keyframe",revision:2} }],
      timeline:{clips:[]}, audio_tracks: [], artifacts: [media(1,"a"),candidate] },
  } as unknown as TaskSessionDetailViewV1;
  const get=vi.fn(async()=>({creation_preview:previewRefSchema.parse({
    schema_version:1,id:"preview_"+"c".repeat(26),task_id:candidate.content.task_id,digest:candidate.content.digest,
    media_type:"image/png",expires_at:"2099-01-01T00:00:00Z",
  })}));
  const apply=vi.fn();
  render(<ChineseWork api={{get} as unknown as TaskSessionApi} detail={detail} busy={false} apply={apply} onFeedback={vi.fn()} />);
  openCreationDetails();
  expect(get).not.toHaveBeenCalled();
  const preview=screen.getByText("预览镜头 1 的候选 1 · 版本 2").closest("details")!;
  preview.open=true;
  fireEvent(preview,new Event("toggle"));
  const image=await screen.findByRole("img",{name:"预览镜头 1 的候选 1 · 版本 2"});
  expect(get).toHaveBeenCalledWith({schema_version:1,task_session_id:detail.task_session_id,
    creation_preview:{document_revision:4,artifact:candidate.content}});
  fireEvent.click(image);
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(image.style.zoom).toBe("2");
  fireEvent.click(screen.getByRole("button",{name:"缩小"}));
  expect(image.style.zoom).toBe("1.75");
  fireEvent.click(screen.getByRole("button",{name:"适应窗口"}));
  expect(image.style.zoom).toBe("");
  expect(apply).not.toHaveBeenCalled();
  expect(get).toHaveBeenCalledTimes(1);
});

it("keeps the editing surface open when an edit invalidates the displayed review", () => {
  const detail = {
    task_session_id: `task_session_${"a".repeat(26)}`,
    creation: { aggregate_revision: 1, current_mode: "interactive", current_stage: "script", pending_review: {stage: "script", document_revision: 1} },
    creation_document: { work_kind:"video", revision: 1, timeline:{clips:[]}, shots: [], audio_tracks: [], artifacts: [{id:"script", revision:1, kind:"text", content:"Draft"}] },
  } as unknown as TaskSessionDetailViewV1;
  const props = { api: {} as TaskSessionApi, busy: false, apply: vi.fn(), onFeedback: vi.fn() };
  const view = render(<ChineseWork {...props} detail={detail} />); openCreationDetails();
  expect(screen.getByRole("dialog")).toBeDefined();
  const {pending_review: _review, ...withoutReview} = detail.creation!;
  const edited = {...detail, creation: withoutReview};
  view.rerender(<ChineseWork {...props} detail={edited} />);
  expect(screen.getByRole("dialog")).toBeDefined();
  fireEvent.click(screen.getByRole("button",{name:"关闭"}));
  view.rerender(<ChineseWork {...props} detail={{...edited, creation_document: {...edited.creation_document!, revision:2}}} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  openCreationDetails();
  view.rerender(<ChineseWork {...props} detail={{...edited, task_session_id:`task_session_${"b".repeat(26)}`}} />);
  expect(screen.queryByRole("dialog")).toBeNull();
});


it("offers a named drag handle and moves a shot before its target", async () => {
  const detail = {
    task_session_id: `task_session_${"a".repeat(26)}`,
    creation: { aggregate_revision: 1, current_mode: "interactive", current_stage: "script" },
    creation_document: { work_kind:"video", revision: 1, timeline:{clips:[]}, shots: ["first", "second"].map(id => ({
      id, intent: id, caption: "", duration_frames: 30, candidates: [],
      locked: { visual: false, caption: false, duration: false },
    })), audio_tracks: [], artifacts: [] },
  } as unknown as TaskSessionDetailViewV1;
  const creationEdit = vi.fn(async () => detail);
  const apply = vi.fn(async (action: () => Promise<unknown>) => action());
  const props = { api: { creationEdit } as unknown as TaskSessionApi, busy: false, apply, onFeedback: vi.fn() };
  const view = render(<ChineseWork {...props} detail={detail} />); openCreationDetails();
  const handle = screen.getByRole("button", { name: "拖动镜头 2 到目标镜头之前" });
  expect(handle.getAttribute("draggable")).toBe("true");
  fireEvent.dragStart(screen.getByLabelText("镜头 2 字幕"));
  fireEvent.drop(document.querySelector(".creation-shots > li")!);
  expect(creationEdit).not.toHaveBeenCalled();
  fireEvent.dragStart(handle);
  fireEvent.drop(document.querySelector(".creation-shots > li")!);
  await waitFor(() => expect(creationEdit).toHaveBeenCalledWith(expect.objectContaining({
    edit: expect.objectContaining({ type: "reorder_shots", shot_ids: ["second", "first"] }),
  })));
  view.rerender(<ChineseWork {...props} busy detail={detail} />);
  expect(screen.getByRole("button", { name: "拖动镜头 2 到目标镜头之前" }).getAttribute("draggable")).toBe("false");
});


it("names immutable media by exact shot and audio associations rather than ambiguous version-only labels", () => {
  const media = (id: string, kind: "image" | "audio" | "video", revision = 0) => ({
    id, revision, kind, content: { id: `art_${"b".repeat(26)}`, task_id: `task_${"a".repeat(26)}`, kind, digest: "c".repeat(64), schema_version: 1 },
  });
  const detail = {
    task_session_id: `task_session_${"a".repeat(26)}`,
    creation: { aggregate_revision: 1, current_mode: "interactive", current_stage: "final" },
    creation_document: { work_kind:"video", revision: 4, timeline:{clips:[]}, shots: [{ id: "shot", intent: "First", caption: "", duration_frames: 30, locked: {}, candidates: [{id:"visual",revision:0}], selected_visual:{id:"visual",revision:0} }],
      audio_tracks: [{id:"voice",role:"narration",locked:true,clips:[{artifact:{id:"voice",revision:0}}]}],
      artifacts: [media("visual","image"),media("voice","audio"),media("visual","image",1),media("result","video")],
    },
  } as unknown as TaskSessionDetailViewV1;
  render(<ChineseWork api={{} as TaskSessionApi} detail={detail} busy={false} apply={vi.fn()} onFeedback={vi.fn()} />); openCreationDetails();
  expect(screen.getByText("镜头 1 图像候选（已选） · 版本 0")).toBeTruthy();
  expect(screen.getByText("旁白 · 版本 0")).toBeTruthy();
  expect(screen.getByText("图像素材 3 · 版本 1")).toBeTruthy();
  expect(screen.getByText("视频产物 4 · 版本 0")).toBeTruthy();
});

function ChineseWork(props:Parameters<typeof CreationWork>[0]){return <LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async next=>next}} systemLanguages={["zh-CN"]}><CreationWork {...props}/></LocaleProvider>;}
function ChinesePreview(props:Parameters<typeof CreationPreview>[0]){return <LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async next=>next}} systemLanguages={["zh-CN"]}><CreationPreview {...props}/></LocaleProvider>;}
