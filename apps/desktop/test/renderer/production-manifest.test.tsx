// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { TaskFileReferenceTarget } from "../../src/renderer/src/features/tasks/task-file-reference.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resourceRefSchema } from "@onepix/domain";
import { ProductionManifestForm } from "../../src/renderer/src/features/tasks/ProductionManifestForm.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";

afterEach(cleanup);
const project_id = "project_" + "a".repeat(26);
const workspace = { project_id, output_policy: "project" as const, display_title: "Episode" };
const resource = resourceRefSchema.parse({
  schema_version: 1, task_id: "task_" + "a".repeat(26), id: "res_" + "a".repeat(26), digest: "a".repeat(64),
});

describe("production manifest form", () => {
  it("keeps the prepared lease separate from the original batch across preflight and resume",async()=>{
    const prepare=vi.fn(async()=>({task_id:"task_prepared"}));
    const input={schema_version:1,series_id:"M",requested_episode_ids:["E01"],max_new_video_calls:0,
      episodes:[{episode_id:"E01",shots:[{shot_id:"S14",take_id:"A",source:{kind:"locked",resource}}]}],
      replay_batch_id:"task_original",preflight_digest:"b".repeat(64),follow_dependencies_ms:5000};
    const submit=vi.fn().mockResolvedValueOnce({
      status:"ready",ready:true,task_id:"task_original",preflight_digest:input.preflight_digest,
    }).mockResolvedValueOnce({status:"completed",task_id:"task_original"});
    render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async v=>v}} systemLanguages={["zh-CN"]}>
      <ProductionManifestForm workspace={workspace} prepare={prepare} submit={submit}
        onReferenceTargetChange={vi.fn()} disabled={false} />
    </LocaleProvider>);
    fireEvent.change(await screen.findByRole("combobox"),{target:{value:"short-drama"}});
    fireEvent.change(screen.getByRole("textbox",{name:"制作清单 JSON"}),{target:{value:JSON.stringify(input)}});
    fireEvent.click(screen.getByRole("button",{name:"预检清单"}));
    await screen.findByText("ready task_original");
    fireEvent.click(screen.getByRole("button",{name:"开始制作"}));
    await screen.findByText("completed task_original");
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[1]?.[0]).toMatchObject({action:"start",task_id:"task_prepared",input});
  });
  it("shows the original batch target for an unsent shot without submitting a generation",async()=>{
    const prepare=vi.fn(async()=>({task_id:"task_new"}));
    const submit=vi.fn().mockResolvedValue({status:"ready",shots:[{
      task_id:"task_child",next_action:"replay_batch",lookup:{schema_version:1,task_id:"task_original"},
      batch_id:"task_original",preflight_digest:"d".repeat(64),
      reason:"original_request_required",dispatch_state:"not_dispatched",
    }]});
    render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async v=>v}} systemLanguages={["zh-CN"]}>
      <ProductionManifestForm workspace={workspace} prepare={prepare} submit={submit}
        onReferenceTargetChange={vi.fn()} disabled={false} />
    </LocaleProvider>);
    fireEvent.change(await screen.findByRole("combobox"),{target:{value:"episode-status"}});
    prepare.mockClear();
    fireEvent.click(await screen.findByRole("button",{name:"查询进度"}));
    await screen.findByText(/请用原清单和批次号 task_original/);
    expect(screen.getByText("d".repeat(64))).toBeTruthy();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(prepare).not.toHaveBeenCalled();
  });
  it("builds exact cuts from a selected project clip and invalidates stale preflight after an edit", async () => {
    const prepare = vi.fn(async () => ({ task_id: "task_" + "b".repeat(26) }));
    const submit = vi.fn().mockResolvedValue({ status: "ready", ready: true, render_frames: 24 });
    let target: TaskFileReferenceTarget | undefined;
    render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async v=>v}} systemLanguages={["zh-CN"]}>
      <ProductionManifestForm workspace={workspace} prepare={prepare} submit={submit}
        onReferenceTargetChange={value => { target = value; }} disabled={false} />
    </LocaleProvider>);
    const text = await screen.findByRole("textbox", { name: "制作清单 JSON" }) as HTMLTextAreaElement;
    await act(async () => {
      if (target?.kind !== "direct") throw Error("Missing manifest receiver");
      target.receive({ resource, mediaType: "video/mp4", displayName: "14B.mp4" });
    });
    await waitFor(() => expect(JSON.parse(text.value).clips[0]?.video).toEqual(resource));
    fireEvent.click(screen.getByRole("button", { name: "预检清单" }));
    await waitFor(() => expect(submit).toHaveBeenCalledWith(expect.objectContaining({
      action: "preflight", pipeline_id: "creation.compose", workspace,
    })));
    await screen.findByText("预计输出 24 帧");
    fireEvent.change(text, { target: { value: "{invalid" } });
    fireEvent.click(screen.getByRole("button", { name: "开始制作" }));
    await screen.findByRole("alert");
    expect(submit).toHaveBeenCalledTimes(1);
  });
});
