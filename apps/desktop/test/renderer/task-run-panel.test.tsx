// @vitest-environment happy-dom

import { cloudFixture } from "../cloud-task-fixture.js";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {historyDetailSchema,projectTaskActivity,type HistoryDetailV1,type TaskSessionRunSummaryV1,type TaskSessionDetailViewV1} from "@onepix/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OnePixApi, TaskEvent } from "../../src/preload/api.js";
import {
  selectDefaultRun,
  TaskRunPanel,
} from "../../src/renderer/src/features/tasks/TaskRunPanel.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";
import {projectHistoryBundle} from "../../src/utility/history/project-history.js";
import {failedSeriesHistoryFixture} from "../history-series-recovery-fixture.js";

import { TaskActivity } from "../../src/renderer/src/features/tasks/TaskActivity.js";
import { HistoryDetail } from "../../src/renderer/src/features/history/HistoryDetail.js";
import { temporaryVideoUploadFailures } from "@onepix/model-ports/temporary-video-upload-failures";
import { providerFailureToTaskError } from "@onepix/model-ports/provider-failure";

const older: TaskSessionRunSummaryV1 = {
  artifact_available: true,
  ordinal: 1,
  selected: false,
  status: "completed",
  task_id: "task_older",
  updated_at: "2026-09-02T00:00:00.000Z",
};
const newer: TaskSessionRunSummaryV1 = {
  artifact_available: false,
  ordinal: 2,
  selected: true,
  status: "failed",
  task_id: "task_newer",
  updated_at: "2026-09-02T00:01:00.000Z",
};

afterEach(() => cleanup());

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe("TaskRunPanel", () => {
  it("offers a stopped edit only for the current proof and distinguishes a completed output from its preview",async()=>{
    const api={history:{get:async(id:string)=>({summary:id===newer.task_id?newer:older})}} as unknown as OnePixApi;
    const task_session_id="task_session_"+"a".repeat(26);
    const creation={task_session_id,phase:"working",document_revision:3};
    const current={task_session_id,creation,creation_composition_resume_available:true,creation_document:{revision:3}};
    const mount=(session:object,run:TaskSessionRunSummaryV1=newer)=><TaskRunPanel api={api} runs={[run]}
      creation={{...session,runs:[run]} as TaskSessionDetailViewV1}/>;
    const view=render(mount(current));
    expect((await screen.findByRole("status",{name:"Work status"})).textContent).toContain("Ready to resume editing");
    view.rerender(mount({...current,creation_document:{revision:4}}));
    expect(screen.queryByText("Ready to resume editing")).toBeNull();
    const final={...older,selected:true};
    view.rerender(mount({...current,creation:{...creation,phase:"completed"}},final));
    await waitFor(()=>expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe(final.task_id));
    expect(screen.queryByRole("status",{name:"Work status"})).toBeNull();
    view.rerender(mount({...current,creation:{...creation,phase:"completed"},creation_production:{final_video:{task_id:final.task_id}}},final));
    expect((await screen.findByRole("status",{name:"Work status"})).textContent).toContain("Delivered");
  });

  it("reopens a pending version alongside earlier playback and checks only its original receipt on request",async()=>{
    const {failed}=cloudFixture(newer.task_id);
    const row={...failed,status:"accepted",remote_status:"running",next_action:"wait"};
    const recoverDownload=vi.fn(async()=>({task_id:newer.task_id,cloud_task_key:failed.cloud_task_key,cloud_task:row}));
    const resume=vi.fn();
    const api={history:{get:async(id:string)=>id===newer.task_id?{summary:newer,cloud_tasks:[row]}:{summary:older},recoverDownload},task:{resume}} as unknown as OnePixApi;
    const mount=()=>render(<TaskRunPanel api={api} runs={[older,newer]}/>);
    const first=mount();
    await screen.findByRole("button",{name:/Waiting for cloud result/});
    first.unmount();
    mount();
    const pending=await screen.findByRole("button",{name:/Waiting for cloud result/});
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe(older.task_id);
    expect(recoverDownload).not.toHaveBeenCalled();
    fireEvent.click(pending);
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe(newer.task_id);
    expect(screen.getByRole("status",{name:"Work status"}).textContent).toContain("Waiting for cloud result");
    fireEvent.click(screen.getByRole("button",{name:"Check cloud status"}));
    await waitFor(()=>expect(recoverDownload).toHaveBeenCalledExactlyOnceWith({task_id:newer.task_id,cloud_task_key:failed.cloud_task_key,refresh_only:true}));
    expect(resume).not.toHaveBeenCalled();
  });

  it("keeps reconciliation distinct from downloading an original result", async () => {
    const { failed, result } = cloudFixture(newer.task_id);
    const row = { ...failed, can_recover: false, next_action: "reconcile", issue: "reconciliation_pending" };
    const pending = deferred<typeof result>();
    const api = { history: { get: async () => ({ summary: newer, cloud_tasks: [row] }),
      recoverDownload: () => pending.promise } } as unknown as OnePixApi;
    render(<TaskRunPanel api={api} runs={[newer]} />);
    fireEvent.click(await screen.findByRole("button", { name: "Link saved result" }));
    expect(screen.getByRole("status", { name: "Work status" }).textContent).toBe("Check original receipt");
    await act(async () => pending.resolve(result));
  });

  it("rejects wrong-task history and mismatched download results even when the UI is still showing the same version",async()=>{
    const {failed,result}=cloudFixture(newer.task_id);
    const recoverDownload=vi.fn(async()=>({...result,cloud_task_key:"d".repeat(64)}));
    const api={history:{get:async()=>({summary:newer,cloud_tasks:[failed]}),recoverDownload}} as unknown as OnePixApi;
    const stale=render(<TaskRunPanel api={api} runs={[older]}/>);
    await waitFor(()=>expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.queryByText(failed.cloud_task_id)).toBeNull();
    stale.unmount();
    render(<TaskRunPanel api={api} runs={[newer]}/>);
    fireEvent.click(await screen.findByRole("button",{name:"Recover download only"}));
    await screen.findByRole("alert");
    expect(screen.queryByText(/Saved to this task/)).toBeNull();
  });

  it("shows an accepted cloud number without waiting for the running stage to finish", async () => {
    const run = { ...newer, status:"running" as const };
    const { failed } = cloudFixture(run.task_id);
    const get = vi.fn(async () => ({
      summary: run, export_eligible:false,
      ...(get.mock.calls.length > 1 ? {cloud_tasks:[{...failed,status:"accepted",can_recover:false}]} : {}),
    } as unknown as HistoryDetailV1));
    const api = {history:{get}} as unknown as OnePixApi;
    vi.useFakeTimers();
    try {
      const view = render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async value=>value}} systemLanguages={["zh-CN"]}>
        <TaskRunPanel api={api} runs={[run]} />
      </LocaleProvider>);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(get).toHaveBeenCalledOnce();
      await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
      expect(screen.getByText(failed.cloud_task_id)).toBeTruthy();
      expect(screen.queryByRole("button", {name:"恢复下载"})).toBeNull();
      view.unmount();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(get).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it.each([false, true])("explains a cloud task download failure without inventing missing IDs (retained %s)", async retained => {
    const stored = await failedSeriesHistoryFixture();
    const { failed } = cloudFixture(stored.run.task_id);
    const error = {
      code: "PROVIDER_TRANSIENT", message: "Video result download or validation failed", retryable: false,
    } as const;
    const detail = historyDetailSchema.parse({
      ...projectHistoryBundle({ ...stored, run: { ...stored.run, error } }),
      ...(retained && { cloud_tasks: [failed] }),
    });
    const api = { history: { get: async () => detail, recoverDownload: vi.fn() } } as unknown as OnePixApi;
    const noop = () => {};
    render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async value=>value}} systemLanguages={["zh-CN"]}>
      <TaskRunPanel api={api} runs={[{ ...newer, task_id: stored.run.task_id }]} />
      <HistoryDetail detail={detail} compact={false} loading={false} error={undefined} mutation={undefined} onBack={noop}
        onDelete={noop} onExport={noop} onMediaFailure={noop} onRetry={noop} onSaveVideo={noop} />
    </LocaleProvider>);
    await waitFor(() => expect(screen.getAllByText("视频结果下载或校验失败。")).toHaveLength(2));
    expect(screen.getAllByText("DOWNLOAD_FAILED")).toHaveLength(2);
    expect(screen.queryAllByText(/未保留云端任务号/)).toHaveLength(retained ? 0 : 2);
    expect(screen.queryByRole("textbox", { name: "填入云端任务号" })).toBeNull();
    expect(screen.queryAllByRole("button", { name: "仅恢复下载" })).toHaveLength(retained ? 1 : 0);
  });

  it("allows a manual cloud task lookup only for a verified legacy failure", async () => {
    const { failed, downloaded, result } = cloudFixture(newer.task_id);
    const recoverDownload = vi.fn().mockRejectedValueOnce(Error("mismatch")).mockResolvedValueOnce(result);
    const recoverable = {
      summary: newer, allow_cloud_task_lookup: true,
      terminal_diagnostic: { code: "PROVIDER_TRANSIENT", message: "Video result download or validation failed", retryable: false },
    };
    const get = async () => recoverDownload.mock.calls.length < 2 ? recoverable : {
      summary: newer, cloud_tasks: [downloaded],
    };
    const api = { history: { get, recoverDownload } } as unknown as OnePixApi;
    render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async value=>value}} systemLanguages={["zh-CN"]}>
      <TaskRunPanel api={api} runs={[newer]} />
    </LocaleProvider>);
    const field = await screen.findByRole("textbox", { name: "填入云端任务号" });
    const button = screen.getByRole("button", { name: "恢复下载" });
    fireEvent.change(field, { target: { value: "https://example.invalid" } });
    fireEvent.click(button);
    expect(recoverDownload).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "other-id" } });
    fireEvent.click(button);
    await screen.findByText(/请核对云端任务号/);
    fireEvent.change(field, { target: { value: `  ${failed.cloud_task_id}  ` } });
    fireEvent.click(button);
    await screen.findByText(failed.cloud_task_id);
    expect(recoverDownload).toHaveBeenLastCalledWith({ task_id: newer.task_id, cloud_task_id: failed.cloud_task_id });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByText(/未保留云端任务号/)).toBeNull();
  });

  it("recovers one cloud task, locks repeat clicks and never resumes generation", async () => {
    const { input, result, failed, downloaded } = cloudFixture(newer.task_id);
    const url = `onepix-media://history_media_${"a".repeat(26)}/${result.artifact.digest}.mp4`;
    const pending = deferred<typeof result>();
    let done = false;
    const recoverDownload = vi.fn(() => pending.promise);
    const resume = vi.fn();
    const api = { history: { recoverDownload, get: async () => ({
      summary: newer, cloud_tasks: [done ? { ...downloaded, media: { url } } : failed],
    }) }, task: { resume } } as unknown as OnePixApi;
    render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async value=>value}} systemLanguages={["zh-CN"]}>
      <TaskRunPanel api={api} runs={[newer]} />
    </LocaleProvider>);
    await screen.findByText(failed.cloud_task_id);
    const button = screen.getByRole("button", { name: "仅恢复下载" });
    expect(screen.getByRole("status",{name:"工作进度"}).textContent).toContain("可取回");
    fireEvent.click(button);
    fireEvent.click(button);
    expect(screen.getByRole("status",{name:"工作进度"}).textContent).toContain("下载中");
    expect(recoverDownload).toHaveBeenCalledExactlyOnceWith(input);
    done = true;
    await act(async () => pending.resolve(result));
    await screen.findByText(/已保存为本任务素材，未继续生成/);
    expect(screen.getByRole("status",{name:"工作进度"}).textContent).toContain("已取回");
    expect(document.querySelector("video")?.getAttribute("src")).toBe(url);
    expect(resume).not.toHaveBeenCalled();
  });

  it("keeps a cloud task download failure on its own version and allows a retry", async () => {
    const { failed } = cloudFixture(newer.task_id);
    const pending = deferred<void>();
    const recoverDownload = vi.fn(async () => {
      await pending.promise;
      throw Error("https://example.invalid/private");
    });
    const api = { history: { recoverDownload, get: async (id: string) => id === newer.task_id ?
      { summary: newer, cloud_tasks: [failed] } : { summary: { ...older, status: "failed" } },
    } } as unknown as OnePixApi;
    render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async value=>value}} systemLanguages={["zh-CN"]}>
      <TaskRunPanel api={api} runs={[{ ...older, artifact_available: false }, newer]} />
    </LocaleProvider>);
    await userEvent.click(await screen.findByRole("button", { name: "仅恢复下载" }));
    await userEvent.selectOptions(screen.getByRole("combobox"), older.task_id);
    await act(async () => pending.resolve());
    expect(screen.queryByText(/下载未完成/)).toBeNull();
    await userEvent.selectOptions(screen.getByRole("combobox"), newer.task_id);
    await screen.findByText(/下载未完成/);
    expect(screen.queryByText(/example.invalid/)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "仅恢复下载" }));
    expect(recoverDownload).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["disabled","要上传这段本地视频，请在「设置 → 任务配置」中启用 beacon.host。"],
    ["rate-limited","beacon.host 当前限制上传频率，请稍后再试。"],
    ["capacity","beacon.host 当前存储空间不足，请稍后再试或使用已有的视频链接。"],
    ["unavailable","视频上传到 beacon.host 失败，请检查网络连接后重试。"],
  ] as const)("shows the localized beacon.host %s diagnosis in both task and history details", async (reason, message) => {
    const stored = await failedSeriesHistoryFixture();
    const error = providerFailureToTaskError({...temporaryVideoUploadFailures[reason],adapter:{id:"dashscope-media",version:"1.0.0"},
      correlation_id:`correlation_${"b".repeat(26)}`,provider_id:"dashscope",retryable:false});
    const detail = historyDetailSchema.parse(projectHistoryBundle({...stored,run:{...stored.run,error}}));
    const terminal = stored.events.find(row => row.kind === "pipeline" && row.event.type === "pipeline.failed");
    if (terminal?.kind !== "pipeline") throw Error("Expected failed pipeline");
    const activity = projectTaskActivity({...terminal.event, error});
    if (activity?.event_type !== "failed") throw Error("Expected failed activity");
    const run = {...newer,task_id:stored.run.task_id};
    const api = { history:{get:async () => detail} } as unknown as OnePixApi;
    const noop = () => {};
    render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async value=>value}} systemLanguages={["zh-CN"]}>
      <TaskActivity activity={{phase:"failed",action:activity.action,error:activity.error,progress:activity.progress,warnings:[]}} onCancel={noop} onResume={noop}/>
      <TaskRunPanel api={api} runs={[run]}/>
      <HistoryDetail detail={detail} compact={false} loading={false} error={undefined} mutation={undefined} onBack={noop}
        onDelete={noop} onExport={noop} onMediaFailure={noop} onRetry={noop} onSaveVideo={noop}/>
    </LocaleProvider>);
    await waitFor(() => expect(screen.getAllByText(message)).toHaveLength(3));
  });

  it("previews the last frame of the selected run from its local media grant", async () => {
    const url = `onepix-media://history_media_${"a".repeat(26)}/${"a".repeat(64)}.jpg`;
    const api = { history: { get: vi.fn(async (id: string) => ({
      export_eligible: true, summary: { task_id: id, status: "completed" },
      ...(id === older.task_id && { last_frame: { url } }),
    })) } } as unknown as OnePixApi;
    render(<LocaleProvider settings={{ get: async () => ({ ui_language: "en-US" }), update: async value => value }} systemLanguages={["en-US"]}>
      <TaskRunPanel api={api} runs={[older, newer]} />
    </LocaleProvider>);
    const frame = await screen.findByRole("img", { name: "Last frame" });
    expect(frame.getAttribute("src")).toBe(url);
    await userEvent.selectOptions(screen.getByRole("combobox"), newer.task_id);
    await waitFor(() => expect(screen.queryByRole("img", { name: "Last frame" })).toBeNull());
  });

  it.each([
    ["provider_endpoint_rejected", "服务地址或代理未通过本地连接策略校验。", "核对服务地址、代理和网络设置，再继续任务。"],
    ["provider_target_dns_rejected", "服务地址的 DNS 解析结果未通过本地连接策略校验。", "检查 DNS 和代理设置，确认服务地址解析正常后再继续任务。"],
    [undefined, "连接服务商时配置校验失败。", "核对服务地址、代理和网络设置，再继续任务。"],
  ] as const)("shows the actionable cause of a failed provider endpoint check (%s)", async (issue, reason, action) => {
    const stored = await failedSeriesHistoryFixture();
    const error = {
      code: "CONFIG_MISSING", message: "Provider operation failed (CONFIG_INVALID)", retryable: false,
      diagnostic: { stage: "prepare_scripts", provider: {
        code: "CONFIG_INVALID", correlation_id: `correlation_${"d".repeat(26)}`, phase: "connect",
        provider_id: "openai", ...(issue === undefined ? {} : { configuration_issue: issue }),
      } },
    } as const;
    const detail = historyDetailSchema.parse(projectHistoryBundle({
      ...stored,
      run: { ...stored.run, error },
      events: stored.events.map(row => row.kind === "pipeline" && row.event.type === "pipeline.failed"
        ? { ...row, event: { ...row.event, error } } : row),
    }));
    const run = { ...newer, task_id: stored.run.task_id, updated_at: stored.run.updated_at };
    const api = { history: { get: vi.fn(async () => detail) } } as unknown as OnePixApi;
    const noop = () => {};
    render(<LocaleProvider settings={{get: async () => ({ui_language: "zh-CN"}), update: async settings => settings}} systemLanguages={["zh-CN"]}>
      <TaskActivity activity={{phase:"failed",action:"Pipeline failed",error,progress:0,warnings:[]}} onCancel={noop} onResume={noop}/>
      <TaskRunPanel api={api} runs={[run]} />
      <HistoryDetail detail={detail} compact={false} loading={false} error={undefined} mutation={undefined} onBack={noop}
        onDelete={noop} onExport={noop} onMediaFailure={noop} onRetry={noop} onSaveVideo={noop}/>
    </LocaleProvider>);

    await waitFor(() => expect(screen.getAllByText(reason)).toHaveLength(3));
    expect(screen.getAllByText(action)).toHaveLength(3);
    expect(screen.getAllByText("CONFIG_INVALID")).toHaveLength(2);
    expect(screen.queryByText("CONFIG_MISSING")).toBeNull();
  });

  it("labels the adopted prefix as a stage preview and offers to save that preview",async()=>{
    const detail={export_eligible:true,summary:{task_id:older.task_id,status:"completed",stage_preview:true,has_final_video:false},final_media:{url:"onepix-media://preview/prefix"}};
    const api={history:{get:vi.fn(async()=>detail),saveVideo:vi.fn()}} as unknown as OnePixApi;
    render(<LocaleProvider settings={{get:async()=>({ui_language:"en-US"}),update:async settings=>settings}} systemLanguages={["en-US"]}><TaskRunPanel api={api} runs={[older]}/></LocaleProvider>);
    expect(await screen.findByLabelText("Stage preview")).toBeTruthy();
    expect(screen.queryByLabelText("Final video")).toBeNull();
    expect((screen.getByRole("button",{name:"Save preview"}) as HTMLButtonElement).disabled).toBe(false);
  });
  it("offers manual recovery of the exact failed series checkpoint from the real history projection",async()=>{
    const stored=await failedSeriesHistoryFixture(),detail=historyDetailSchema.parse(projectHistoryBundle(stored));
    const run:TaskSessionRunSummaryV1={...newer,task_id:stored.run.task_id,updated_at:stored.run.updated_at};
    const resume=vi.fn(async()=>undefined),get=vi.fn(async()=>detail);
    const api={history:{get},task:{resume}} as unknown as OnePixApi;
    render(<LocaleProvider settings={{get:async()=>({ui_language:"en-US"}),update:async settings=>settings}} systemLanguages={["en-US"]}><TaskRunPanel api={api} runs={[run]}/></LocaleProvider>);
    const control=await screen.findByRole("button",{name:"Resume task"});
    expect(resume).not.toHaveBeenCalled();expect(detail.terminal_diagnostic?.retryable).toBe(false);
    await userEvent.click(control);
    await waitFor(()=>expect(resume).toHaveBeenCalledExactlyOnceWith(stored.run.task_id));
    expect((screen.getByRole("combobox",{name:"Select generated version"}) as HTMLSelectElement).value).toBe(stored.run.task_id);
  });
  it("projects a live worker interruption and waits for actual recovery without changing the selected version", async () => {
    const run = { ...newer, status: "running" as const };
    const get = vi.fn(async () => ({
      export_eligible: false,
      summary: { task_id: run.task_id, status: "running", resumable: false, updated_at: run.updated_at },
    } as unknown as HistoryDetailV1));
    const resume = vi.fn();
    let listener: ((event: TaskEvent) => void) | undefined;
    const dispose = vi.fn();
    const subscribe = vi.fn((_taskId: string, callback: (event: TaskEvent) => void) => {
      listener = callback;
      return dispose;
    });
    const api = { history: { get }, task: { resume, subscribe } } as unknown as OnePixApi;
    const settings = { get: async () => ({ ui_language: "en-US" as const }), update: async (value: { readonly ui_language: "en-US" | "zh-CN" | "system" }) => value };
    const panel = (
      <LocaleProvider settings={settings} systemLanguages={["en-US"]}>
        <TaskRunPanel api={api} runs={[run]} />
      </LocaleProvider>
    );
    const view = render(panel);
    await screen.findByText("Running");
    expect(subscribe).toHaveBeenCalledExactlyOnceWith(run.task_id, expect.any(Function));
    act(() => listener?.({ event_type: "interrupted", action: "Worker interrupted", progress: 0 }));

    await screen.findByText("Interrupted");
    expect(get).toHaveBeenCalledOnce();
    expect((screen.getByRole("combobox", { name: "Select generated version" }) as HTMLSelectElement).value)
      .toBe(run.task_id);
    expect(resume).not.toHaveBeenCalled();
    act(() => listener?.({ event_type: "running", action: "Pipeline resumed", progress: 0 }));
    await screen.findByText("Running");
    expect(get).toHaveBeenCalledTimes(2);
    expect(resume).not.toHaveBeenCalled();
    view.unmount();
    expect(dispose).toHaveBeenCalledOnce();
    act(() => listener?.({ event_type: "running", action: "Late event", progress: 0 }));
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("keeps an interruption when a batch adopts a newer pre-crash running response after another version finishes reading", async () => {
    const run = { ...newer, status: "running" as const };
    const stored = { export_eligible: false, summary: {
      task_id: run.task_id, status: "running", resumable: false, updated_at: run.updated_at,
    } } as unknown as HistoryDetailV1;
    const oldDetail = { export_eligible: false, summary: {
      task_id: older.task_id, status: "completed", updated_at: older.updated_at,
    } } as unknown as HistoryDetailV1;
    const pending = deferred<HistoryDetailV1>();
    const beforeCrash = { ...stored, summary: { ...stored.summary, updated_at: "2026-09-02T00:01:01.000Z" } };
    const get = vi.fn().mockResolvedValueOnce(oldDetail).mockResolvedValueOnce(stored)
      .mockImplementationOnce(() => pending.promise).mockResolvedValueOnce(beforeCrash);
    let listener: ((event: TaskEvent) => void) | undefined;
    const api = { history: { get }, task: { subscribe: (_: string, callback: (event: TaskEvent) => void) => {
      if (_ === run.task_id) listener = callback;
      return () => undefined;
    } } } as unknown as OnePixApi;
    const panel = (runs: readonly TaskSessionRunSummaryV1[]) => (
      <LocaleProvider settings={{ get: async () => ({ ui_language: "en-US" }), update: async value => value }} systemLanguages={["en-US"]}>
        <TaskRunPanel api={api} runs={runs} />
      </LocaleProvider>
    );
    const view = render(panel([older, run]));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Select generated version" }), run.task_id);
    await screen.findByText("Running");
    view.rerender(panel([older, { ...run, artifact_available: true }]));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(4));
    act(() => listener?.({ event_type: "interrupted", action: "Worker interrupted", progress: 0 }));
    await act(async () => pending.resolve(oldDetail));
    await screen.findByText("Interrupted");
    expect(get).toHaveBeenCalledTimes(4);
    expect(stored.summary.status).toBe("running");
  });
  it("offers an explicit original recovery check for a persisted running version without resuming on read",async()=>{
    const run={...newer,status:"running" as const},resume=vi.fn(async()=>{});
    const get=vi.fn(async()=>({export_eligible:false,summary:{status:"running",resumable:false,task_id:run.task_id}} as unknown as HistoryDetailV1));
    const api={history:{get},task:{resume}} as unknown as OnePixApi;
    render(<LocaleProvider settings={{get:async()=>({ui_language:"en-US"}),update:async settings=>settings}} systemLanguages={["en-US"]}><TaskRunPanel api={api} runs={[run]}/></LocaleProvider>);
    const control=await screen.findByRole("button",{name:"Check task recovery"});expect(resume).not.toHaveBeenCalled();
    await userEvent.click(control);await waitFor(()=>expect(resume).toHaveBeenCalledExactlyOnceWith(run.task_id));
  });
  it.each(["30 fps", "59.94 fps", "stale output"] as const)("captures the version currently playing only with a verified frame clock (%s)", async mode => {
    const {artifactRefSchema}=await import("@onepix/domain");
    const {creationFixture}=await import("../../../../packages/domain/test/creation-fixture.js");
    const doc=creationFixture();
    doc.revision=11;
    doc.brief.output.fps={numerator:30,denominator:1};
    if (mode !== "30 fps") doc.delivery_fps={numerator:60000,denominator:1001};
    const artifact=artifactRefSchema.parse({schema_version:1,task_id:older.task_id,id:`art_${"a".repeat(26)}`,kind:"video",digest:"a".repeat(64)});
    const onVideoFeedback=vi.fn();
    const api={history:{get:async()=>({summary:{task_id:older.task_id,status:"completed"},final_media:{...artifact,url:"onepix-media://example/video.mp4"}})},task:{}} as unknown as OnePixApi;
    const creation={creation_document:doc,creation_production:{final_video:artifact},creation:{phase:mode==="stale output"?"working":"completed"}} as TaskSessionDetailViewV1;
    let present:VideoFrameRequestCallback|undefined;
    const oldFrame=Object.getOwnPropertyDescriptor(HTMLVideoElement.prototype,"requestVideoFrameCallback");
    const oldCancel=Object.getOwnPropertyDescriptor(HTMLVideoElement.prototype,"cancelVideoFrameCallback");
    Object.defineProperty(HTMLVideoElement.prototype,"requestVideoFrameCallback",{configurable:true,value:(callback:VideoFrameRequestCallback)=>{present=callback;return 1;}});
    Object.defineProperty(HTMLVideoElement.prototype,"cancelVideoFrameCallback",{configurable:true,value:()=>{}});
    const canvas=vi.spyOn(HTMLCanvasElement.prototype,"getContext").mockReturnValue({drawImage:vi.fn(),fillRect:vi.fn(),fillText:vi.fn()} as unknown as CanvasRenderingContext2D);
    const png=vi.spyOn(HTMLCanvasElement.prototype,"toBlob").mockImplementation(callback=>callback(new Blob(["pixels"],{type:"image/png"})));
    try {
      const settings={get:async()=>({ui_language:"en-US"}),update:async (value:unknown)=>value as never};
      const view=render(<LocaleProvider settings={settings}><TaskRunPanel api={api} runs={[older]} creation={creation} onVideoFeedback={onVideoFeedback}/></LocaleProvider>);
      const video=await screen.findByLabelText("Final video") as HTMLVideoElement;
      for(const [key,value] of Object.entries({videoWidth:1920,videoHeight:1080,duration:75,readyState:2}))Object.defineProperty(video,key,{configurable:true,value});
      fireEvent.loadedData(video);
      act(()=>present?.(0,{mediaTime:57} as VideoFrameCallbackMetadata));
      fireEvent.click(screen.getByRole("button",{name:"Capture frame for feedback"}));
      await waitFor(()=>expect(onVideoFeedback).toHaveBeenCalledOnce());
      const captured=onVideoFeedback.mock.calls[0]![0];
      expect(captured).toMatchObject({file:{name:"Frame 57.000s.png"},frame:{timestamp_ms:57000,width:1920,height:1080}});
      if(mode==="stale output") {
        for(const field of ["artifact","document_revision","frame_index","fps"])expect(captured.frame).not.toHaveProperty(field);
      } else {
        expect(captured.frame).toMatchObject({artifact,document_revision:11,frame_index:mode==="30 fps"?1710:3417,fps:mode==="30 fps"?30:60000/1001});
      }
      view.unmount();
    } finally {
      canvas.mockRestore();png.mockRestore();
      if(oldFrame)Object.defineProperty(HTMLVideoElement.prototype,"requestVideoFrameCallback",oldFrame);
      else Reflect.deleteProperty(HTMLVideoElement.prototype,"requestVideoFrameCallback");
      if(oldCancel)Object.defineProperty(HTMLVideoElement.prototype,"cancelVideoFrameCallback",oldCancel);
      else Reflect.deleteProperty(HTMLVideoElement.prototype,"cancelVideoFrameCallback");
    }
  });
  it("keeps the latest successful artifact selected and exposes save/export parity", async () => {
    expect(selectDefaultRun([older, newer])).toBe("task_older");
    const get = vi.fn(async (taskId: string) => ({
      export_eligible: taskId === "task_older",
      final_media: taskId === "task_older" ? {
        url: "onepix-media://history_media_aaaaaaaaaaaaaaaaaaaaaaaaaa/" +
          `${"a".repeat(64)}.mp4`,
      } : undefined,
      summary: { status: taskId === "task_older" ? "completed" : "failed", task_id: taskId },
    } as unknown as HistoryDetailV1));
    const saveVideo = vi.fn(async () => ({ schema_version: 1, status: "saved" as const }));
    const exportTask = vi.fn(async () => ({ schema_version: 1, status: "exported" as const }));
    const api = { history: { exportTask, get, saveVideo } } as unknown as OnePixApi;
    render(
      <LocaleProvider
        settings={{
          get: async () => ({ ui_language: "zh-CN" }),
          update: async (settings) => settings,
        }}
        systemLanguages={["zh-CN"]}
      >
        <TaskRunPanel api={api} runs={[older, newer]} />
      </LocaleProvider>,
    );
    await waitFor(() => expect((screen.getByRole("combobox", {
      name: "选择生成版本",
    }) as HTMLSelectElement).value).toBe("task_older"));
    await userEvent.click(screen.getByRole("button", { name: "保存最终视频" }));
    await waitFor(() => expect(saveVideo).toHaveBeenCalledWith("task_older"));
    await userEvent.click(screen.getByRole("button", { name: "导出归档" }));
    await waitFor(() => expect(exportTask).toHaveBeenCalledWith("task_older"));
  });

  it.each([false, true])("does not save an older run when the selected completed output is unavailable (missing detail: %s)", async (missing) => {
    const latest = { ...newer, status: "completed" as const, artifact_available: true };
    const get = vi.fn(async (taskId: string) => {
      if (missing && taskId === latest.task_id) throw Error("unavailable");
      return ({
      export_eligible: true,
      ...(taskId === older.task_id ? { final_media: { url: "onepix-media://old.mp4" } } : {}),
      summary: { status: "completed", task_id: taskId },
    } as unknown as HistoryDetailV1); });
    const saveVideo = vi.fn();
    const api = { history: { get, saveVideo } } as unknown as OnePixApi;
    render(<LocaleProvider settings={{ get: async () => ({ ui_language: "zh-CN" }),
      update: async settings => settings }} systemLanguages={["zh-CN"]}>
      <TaskRunPanel api={api} runs={[older, latest]} />
    </LocaleProvider>);
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText("正在加载详情…")).toBeNull());
    expect((screen.getByRole("combobox", { name: "选择生成版本" }) as HTMLSelectElement).value)
      .toBe(latest.task_id);
    const save = screen.queryByRole("button", { name: "保存最终视频" });
    if (save !== null) {
      expect(save).toHaveProperty("disabled", true);
      await userEvent.click(save);
    }
    expect(screen.getByRole("button", { name: "刷新媒体" })).toBeDefined();
    expect(saveVideo).not.toHaveBeenCalled();
  });

  it("reloads a linked run when its outcome changes without changing task identity", async () => {
    const get = vi.fn(async (taskId: string) => ({
      export_eligible: true,
      ...(get.mock.calls.length > 1 ? {
        final_media: {
          url: "onepix-media://history_media_aaaaaaaaaaaaaaaaaaaaaaaaaa/" +
            `${"b".repeat(64)}.mp4`,
        },
      } : {}),
      summary: { status: get.mock.calls.length > 1 ? "completed" : "running", task_id: taskId },
    } as unknown as HistoryDetailV1));
    const api = { history: { get } } as unknown as OnePixApi;
    const running = { ...newer, status: "running" as const };
    const localized = (runs: readonly TaskSessionRunSummaryV1[]) => (
      <LocaleProvider
        settings={{
          get: async () => ({ ui_language: "zh-CN" }),
          update: async (settings) => settings,
        }}
        systemLanguages={["zh-CN"]}
      >
        <TaskRunPanel api={api} runs={runs} />
      </LocaleProvider>
    );
    const rendered = render(localized([running]));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    rendered.rerender(localized([{
      ...running,
      artifact_available: true,
      status: "completed",
      updated_at: "2026-09-02T00:02:00.000Z",
    }]));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("button", { name: "保存最终视频" }))
      .not.toHaveProperty("disabled", true);
  });

  it("selects a newly linked run while preserving the selection for status-only refreshes", async () => {
    const latest: TaskSessionRunSummaryV1 = {
      artifact_available: false,
      ordinal: 3,
      selected: true,
      status: "running",
      task_id: "task_latest",
      updated_at: "2026-09-02T00:03:00.000Z",
    };
    const get = vi.fn(async (taskId: string) => ({
      export_eligible: false,
      summary: { status: taskId === "task_latest" ? "running" : "failed", task_id: taskId },
    } as unknown as HistoryDetailV1));
    const api = { history: { get } } as unknown as OnePixApi;
    const localized = (runs: readonly TaskSessionRunSummaryV1[]) => (
      <LocaleProvider
        settings={{
          get: async () => ({ ui_language: "zh-CN" }),
          update: async (settings) => settings,
        }}
        systemLanguages={["zh-CN"]}
      >
        <TaskRunPanel api={api} runs={runs} />
      </LocaleProvider>
    );
    const rendered = render(localized([older, newer]));
    const select = await screen.findByRole("combobox", { name: "选择生成版本" });
    await userEvent.selectOptions(select, "task_newer");
    expect((select as HTMLSelectElement).value).toBe("task_newer");

    rendered.rerender(localized([older, newer, latest]));
    await waitFor(() => expect((screen.getByRole("combobox", {
      name: "选择生成版本",
    }) as HTMLSelectElement).value).toBe("task_latest"));

    rendered.rerender(localized([older, newer, {
      ...latest,
      status: "failed",
      updated_at: "2026-09-02T00:04:00.000Z",
    }]));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(8));
    expect((screen.getByRole("combobox", {
      name: "选择生成版本",
    }) as HTMLSelectElement).value).toBe("task_latest");
  });

  it("keeps following a new version until its history detail becomes readable", async () => {
    const latest: TaskSessionRunSummaryV1 = {
      artifact_available: false,
      ordinal: 3,
      selected: true,
      status: "running",
      task_id: "task_eventually_available",
      updated_at: "2026-09-02T00:03:00.000Z",
    };
    let latestReads = 0;
    const get = vi.fn(async (taskId: string) => {
      if (taskId === latest.task_id && ++latestReads === 1) throw new Error("not ready");
      return {
        export_eligible: false,
        summary: { status: taskId === latest.task_id ? "running" : "completed", task_id: taskId },
      } as unknown as HistoryDetailV1;
    });
    const api = { history: { get } } as unknown as OnePixApi;
    const localized = (runs: readonly TaskSessionRunSummaryV1[]) => (
      <LocaleProvider
        settings={{
          get: async () => ({ ui_language: "zh-CN" }),
          update: async (settings) => settings,
        }}
        systemLanguages={["zh-CN"]}
      >
        <TaskRunPanel api={api} runs={runs} />
      </LocaleProvider>
    );
    const rendered = render(localized([older]));
    await waitFor(() => expect((screen.getByRole("combobox", {
      name: "选择生成版本",
    }) as HTMLSelectElement).value).toBe(older.task_id));

    rendered.rerender(localized([older, latest]));
    await waitFor(() => expect((screen.getByRole("combobox", {
      name: "选择生成版本",
    }) as HTMLSelectElement).value).toBe(latest.task_id));
    expect(latestReads).toBeGreaterThanOrEqual(2);
  });

  it("retries the first linked run when history is not yet readable on mount", async () => {
    const first: TaskSessionRunSummaryV1 = {
      artifact_available: false,
      ordinal: 1,
      selected: true,
      status: "running",
      task_id: "task_first_pending",
      updated_at: "2026-09-02T00:03:00.000Z",
    };
    let reads = 0;
    const get = vi.fn(async () => {
      if (++reads === 1) throw new Error("not ready");
      return {
        export_eligible: false,
        summary: { status: "running", task_id: first.task_id },
      } as unknown as HistoryDetailV1;
    });
    const api = { history: { get } } as unknown as OnePixApi;

    render(
      <LocaleProvider
        settings={{
          get: async () => ({ ui_language: "zh-CN" }),
          update: async (settings) => settings,
        }}
        systemLanguages={["zh-CN"]}
      >
        <TaskRunPanel api={api} runs={[first]} />
      </LocaleProvider>,
    );

    await waitFor(() => expect(reads).toBeGreaterThanOrEqual(2));
    expect((screen.getByRole("combobox", {
      name: "选择生成版本",
    }) as HTMLSelectElement).value).toBe(first.task_id);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not restore automatic latest selection after a user choice during loading", async () => {
    const completedNewer = { ...newer, status: "completed" as const, artifact_available: true };
    const latest: TaskSessionRunSummaryV1 = {
      artifact_available: false,
      ordinal: 3,
      selected: true,
      status: "running",
      task_id: "task_loading_latest",
      updated_at: "2026-09-02T00:03:00.000Z",
    };
    const latestDetail = deferred<HistoryDetailV1>();
    const get = vi.fn(async (taskId: string) => {
      if (taskId === latest.task_id) return latestDetail.promise;
      return {
        export_eligible: false,
        summary: { status: "completed", task_id: taskId },
      } as unknown as HistoryDetailV1;
    });
    const api = { history: { get } } as unknown as OnePixApi;
    const localized = (runs: readonly TaskSessionRunSummaryV1[]) => (
      <LocaleProvider
        settings={{
          get: async () => ({ ui_language: "zh-CN" }),
          update: async (settings) => settings,
        }}
        systemLanguages={["zh-CN"]}
      >
        <TaskRunPanel api={api} runs={runs} />
      </LocaleProvider>
    );
    const rendered = render(localized([older, completedNewer]));
    const select = await screen.findByRole("combobox", { name: "选择生成版本" });
    await waitFor(() => expect((select as HTMLSelectElement).value).toBe(newer.task_id));

    rendered.rerender(localized([older, completedNewer, latest]));
    await waitFor(() => expect(get.mock.calls.some(([id]) => id === latest.task_id)).toBe(true));
    await userEvent.selectOptions(select, older.task_id);
    rendered.rerender(localized([older, completedNewer, {
      ...latest,
      status: "failed",
      updated_at: "2026-09-02T00:04:00.000Z",
    }]));
    latestDetail.resolve({
      export_eligible: false,
      summary: { status: "failed", task_id: latest.task_id },
    } as unknown as HistoryDetailV1);

    await waitFor(() => expect(get.mock.calls.filter(([id]) => id === latest.task_id).length)
      .toBeGreaterThanOrEqual(2));
    expect((select as HTMLSelectElement).value).toBe(older.task_id);
  });

  it("keeps available versions usable when one linked history entry is missing", async () => {
    const get = vi.fn(async (taskId: string) => {
      if (taskId === "task_newer") throw new Error("missing");
      return {
        export_eligible: true,
        final_media: {
          url: "onepix-media://history_media_aaaaaaaaaaaaaaaaaaaaaaaaaa/" +
            `${"c".repeat(64)}.mp4`,
        },
        summary: { status: "completed", task_id: taskId },
      } as unknown as HistoryDetailV1;
    });
    const api = { history: { get } } as unknown as OnePixApi;
    render(
      <LocaleProvider
        settings={{
          get: async () => ({ ui_language: "zh-CN" }),
          update: async (settings) => settings,
        }}
        systemLanguages={["zh-CN"]}
      >
        <TaskRunPanel api={api} runs={[older, newer]} />
      </LocaleProvider>,
    );
    await waitFor(() => expect((screen.getByRole("combobox", {
      name: "选择生成版本",
    }) as HTMLSelectElement).value).toBe("task_older"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows safe run diagnostics and resumes an interrupted version", async () => {
    const interrupted = {
      ...newer,
      status: "failed" as const,
      task_id: "task_interrupted",
    };
    const get = vi.fn(async () => ({
      delete_eligible: false,
      export_eligible: true,
      facts: [],
      final_media: undefined,
      frames: [],
      summary: {
        resumable: false,
        status: "failed",
        task_id: interrupted.task_id,
      },
      terminal_diagnostic: {
        code: "TASK_INTERRUPTED",
        message: "The task stopped safely and can be resumed.",
        retryable: true,
      },
      warnings: ["Partial output was preserved."],
    } as unknown as HistoryDetailV1));
    const resume = vi.fn(async () => undefined);
    const api = {
      history: { get },
      task: { resume },
    } as unknown as OnePixApi;
    render(
      <LocaleProvider
        settings={{
          get: async () => ({ ui_language: "en-US" }),
          update: async (settings) => settings,
        }}
        systemLanguages={["en-US"]}
      >
        <TaskRunPanel api={api} runs={[interrupted]} />
      </LocaleProvider>,
    );

    expect(await screen.findByText("Partial output was preserved.")).toBeDefined();
    expect(screen.getByRole("alert").textContent).toContain("TASK_INTERRUPTED");
    await userEvent.click(screen.getByRole("button", { name: "Resume task" }));
    await waitFor(() => expect(resume).toHaveBeenCalledWith("task_interrupted"));
  });
});

it("shows mechanism execution and unassessed visual quality in the existing result status area",async()=>{
 const api={history:{get:async()=>({summary:{task_id:older.task_id,status:"completed",resumable:false,updated_at:older.updated_at},style_execution:{schema_version:1,root:{kind:"style",id:"preset",scope:{kind:"global"},revision:1,digest:"a".repeat(64)},layout_shots:3,prompt_guidance_shots:3,local_motion_shots:0,transition_boundaries:0,skipped_effects:1,pending_effects:0,visual_assessment:"not-assessed"}})},task:{}} as unknown as OnePixApi;
 render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async value=>value}} systemLanguages={["zh-CN"]}><TaskRunPanel api={api} runs={[older]}/></LocaleProvider>);
 expect(await screen.findByText("样式执行摘要")).toBeDefined();
 expect(screen.getByText("文字指导已提交 · 镜头 · 3")).toBeDefined();
 expect(screen.getByText("视觉风格达成度尚未评估。")).toBeDefined();
});
