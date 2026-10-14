import {LocaleProvider} from "../../src/renderer/src/localization/LocaleProvider.js";
// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { TaskSessionDetailViewV1 } from "@onepix/contracts";
import { artifactRefSchema, previewRefSchema } from "@onepix/domain";
import type { TaskSessionApi } from "../../src/preload/task-session-api.js";
import { CreationPreview, CreationWork } from "../../src/renderer/src/features/tasks/CreationWork.js";
afterEach(cleanup);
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
  await screen.findByAltText("作品素材预览");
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

it("keeps the editing surface open when an edit invalidates the displayed review", () => {
  const detail = {
    task_session_id: `task_session_${"a".repeat(26)}`,
    creation: { aggregate_revision: 1, current_mode: "interactive", current_stage: "script", pending_review: {stage: "script", document_revision: 1} },
    creation_document: { revision: 1, shots: [], audio_tracks: [], artifacts: [{id:"script", revision:1, kind:"text", content:"Draft"}] },
  } as unknown as TaskSessionDetailViewV1;
  const props = { api: {} as TaskSessionApi, busy: false, apply: vi.fn(), onFeedback: vi.fn() };
  const view = render(<ChineseWork {...props} detail={detail} />);
  expect(view.container.querySelector(".creation-work")).toHaveProperty("open", true);
  const {pending_review: _review, ...withoutReview} = detail.creation!;
  const edited = {...detail, creation: withoutReview};
  view.rerender(<ChineseWork {...props} detail={edited} />);
  expect(view.container.querySelector(".creation-work")).toHaveProperty("open", true);
  const disclosure = view.container.querySelector<HTMLDetailsElement>(".creation-work")!;
  disclosure.open = false;
  fireEvent(disclosure, new Event("toggle"));
  view.rerender(<ChineseWork {...props} detail={{...edited, creation_document: {...edited.creation_document!, revision:2}}} />);
  expect(disclosure.open).toBe(false);
  disclosure.open = true;
  fireEvent(disclosure, new Event("toggle"));
  view.rerender(<ChineseWork {...props} detail={{...edited, task_session_id:`task_session_${"b".repeat(26)}`}} />);
  expect(disclosure.open).toBe(false);
});


it("offers a named drag handle and moves a shot before its target", async () => {
  const detail = {
    task_session_id: `task_session_${"a".repeat(26)}`,
    creation: { aggregate_revision: 1, current_mode: "interactive", current_stage: "script" },
    creation_document: { revision: 1, shots: ["first", "second"].map(id => ({
      id, intent: id, caption: "", duration_frames: 30, candidates: [],
      locked: { visual: false, caption: false, duration: false },
    })), audio_tracks: [], artifacts: [] },
  } as unknown as TaskSessionDetailViewV1;
  const creationEdit = vi.fn(async () => detail);
  const apply = vi.fn(async (action: () => Promise<unknown>) => action());
  const props = { api: { creationEdit } as unknown as TaskSessionApi, busy: false, apply, onFeedback: vi.fn() };
  const view = render(<ChineseWork {...props} detail={detail} />);
  const handle = screen.getByRole("button", { name: "拖动镜头 2 到目标镜头之前" });
  expect(handle.getAttribute("draggable")).toBe("true");
  fireEvent.dragStart(screen.getByLabelText("镜头 2 字幕"));
  fireEvent.drop(view.container.querySelector(".creation-shots > li")!);
  expect(creationEdit).not.toHaveBeenCalled();
  fireEvent.dragStart(handle);
  fireEvent.drop(view.container.querySelector(".creation-shots > li")!);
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
    creation_document: { revision: 4, shots: [{ id: "shot", intent: "First", caption: "", duration_frames: 30, locked: {}, candidates: [{id:"visual",revision:0}], selected_visual:{id:"visual",revision:0} }],
      audio_tracks: [{id:"voice",role:"narration",locked:true,clips:[{artifact:{id:"voice",revision:0}}]}],
      artifacts: [media("visual","image"),media("voice","audio"),media("visual","image",1),media("result","video")],
    },
  } as unknown as TaskSessionDetailViewV1;
  render(<ChineseWork api={{} as TaskSessionApi} detail={detail} busy={false} apply={vi.fn()} onFeedback={vi.fn()} />);
  expect(screen.getByText("镜头 1 图像候选（已选） · 版本 0")).toBeTruthy();
  expect(screen.getByText("旁白 · 版本 0")).toBeTruthy();
  expect(screen.getByText("图像素材 3 · 版本 1")).toBeTruthy();
  expect(screen.getByText("视频产物 4 · 版本 0")).toBeTruthy();
});

function ChineseWork(props:Parameters<typeof CreationWork>[0]){return <LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async next=>next}} systemLanguages={["zh-CN"]}><CreationWork {...props}/></LocaleProvider>;}
function ChinesePreview(props:Parameters<typeof CreationPreview>[0]){return <LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async next=>next}} systemLanguages={["zh-CN"]}><CreationPreview {...props}/></LocaleProvider>;}
