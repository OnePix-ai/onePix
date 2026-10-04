// @vitest-environment happy-dom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { TaskResourceUsageV1 } from "@onepix/contracts";
import type { TaskId } from "@onepix/domain";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OnePixApi } from "../../src/preload/api.js";
import { TaskResourceStatus } from
  "../../src/renderer/src/features/tasks/TaskResourceStatus.js";
import { LocaleProvider } from
  "../../src/renderer/src/localization/LocaleProvider.js";

const TASK_A = "task_resource_a" as TaskId;
const TASK_B = "task_resource_b" as TaskId;

function usage(overrides: Partial<TaskResourceUsageV1> = {}): TaskResourceUsageV1 {
  return {
    active_execution_ms: 65_432,
    cache_eligible_lookups: 8,
    cache_hits: 6,
    first_response_ms: 842,
    generation_requests: 12,
    input_tokens: 12_345,
    output_tokens: 6_789,
    schema_version: 1,
    token_reporting: "complete",
    ...overrides,
  };
}

function deferred<Value>() {
  let reject!: (reason: unknown) => void;
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((resolvePromise, rejectPromise) => {
    reject = rejectPromise;
    resolve = resolvePromise;
  });
  return { promise, reject, resolve };
}

function localized(element: React.ReactNode): React.JSX.Element {
  return (
    <LocaleProvider
      settings={{
        get: async () => ({ ui_language: "zh-CN" }),
        update: async (settings) => settings,
      }}
      systemLanguages={["zh-CN"]}
    >
      {element}
    </LocaleProvider>
  );
}

function renderStatus(
  resourceUsage: OnePixApi["history"]["resourceUsage"],
  overrides: Partial<React.ComponentProps<typeof TaskResourceStatus>> = {},
) {
  const props: React.ComponentProps<typeof TaskResourceStatus> = {
    api: { resourceUsage },
    projectName: "春季新品",
    refreshKey: "detail-1",
    taskId: TASK_A,
    taskTitle: "品牌短片 v2",
    ...overrides,
  };
  const rendered = render(localized(<TaskResourceStatus {...props} />));
  return {
    ...rendered,
    rerenderStatus: (next: Partial<typeof props>) => rendered.rerender(localized(
      <TaskResourceStatus {...props} {...next} />,
    )),
  };
}

afterEach(() => cleanup());

describe("TaskResourceStatus", () => {
  it("shows exact complete aggregate metrics and current task/project identity compactly", async () => {
    const resourceUsage = vi.fn<OnePixApi["history"]["resourceUsage"]>(
      async () => usage(),
    );
    renderStatus(resourceUsage);

    expect(await screen.findByText("品牌短片 v2")).toBeDefined();
    expect(screen.getByText("春季新品")).toBeDefined();
    expect(screen.getByLabelText("请求次数").textContent).toBe("12");
    expect(screen.getByLabelText("输入 token").textContent).toBe("12,345");
    expect(screen.getByLabelText("输出 token").textContent).toBe("6,789");
    expect(screen.getByLabelText("首响应时长").textContent).toBe("842 ms");
    expect(screen.getByLabelText("累计执行时长").textContent).toBe("1分 5秒");
    const cache = screen.getByLabelText("缓存命中率");
    expect(cache.textContent).toBe("75%");
    expect(cache.getAttribute("title")).toContain("6/8");
    expect(resourceUsage).toHaveBeenCalledWith(TASK_A);
  });

  it("marks partial known totals as lower bounds without fabricating missing values", async () => {
    const resourceUsage = vi.fn<OnePixApi["history"]["resourceUsage"]>(async () =>
      usage({
        cache_eligible_lookups: null,
        cache_hits: null,
        first_response_ms: null,
        input_tokens: 1_234,
        output_tokens: null,
        token_reporting: "partial",
      })
    );
    renderStatus(resourceUsage);

    expect((await screen.findByLabelText("输入 token")).textContent).toBe("≥ 1,234");
    const output = screen.getByLabelText("输出 token");
    expect(output.textContent).toBe("—");
    expect(output.getAttribute("title")).toContain("部分上报");
    expect(screen.getByLabelText("首响应时长").textContent).toBe("—");
    expect(screen.getByLabelText("缓存命中率").textContent).toBe("—");
  });

  it("renders not-applicable tokens and a zero cache denominator as unavailable", async () => {
    const resourceUsage = vi.fn<OnePixApi["history"]["resourceUsage"]>(async () =>
      usage({
        cache_eligible_lookups: 0,
        cache_hits: 0,
        generation_requests: 1,
        input_tokens: null,
        output_tokens: null,
        token_reporting: "not_applicable",
      })
    );
    renderStatus(resourceUsage, { projectName: undefined });

    await screen.findByText("其他");
    expect(screen.getByLabelText("输入 token").textContent).toBe("—");
    expect(screen.getByLabelText("输出 token").textContent).toBe("—");
    expect(screen.getByLabelText("缓存命中率").textContent).toBe("—");
  });

  it("discards stale completions/errors across task switches and refreshes on detail activity", async () => {
    const old = deferred<TaskResourceUsageV1>();
    const current = deferred<TaskResourceUsageV1>();
    const refreshed = deferred<TaskResourceUsageV1>();
    const resourceUsage = vi.fn<OnePixApi["history"]["resourceUsage"]>()
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(current.promise)
      .mockReturnValueOnce(refreshed.promise);
    const rendered = renderStatus(resourceUsage);
    rendered.rerenderStatus({
      projectName: undefined,
      refreshKey: "detail-b-1",
      taskId: TASK_B,
      taskTitle: "临时任务",
    });
    await act(async () => current.resolve(usage({ generation_requests: 3 })));
    expect((await screen.findByLabelText("请求次数")).textContent).toBe("3");
    expect(screen.getByText("其他")).toBeDefined();

    await act(async () => old.reject(new Error("late closed failure")));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByLabelText("请求次数").textContent).toBe("3");

    rendered.rerenderStatus({
      projectName: undefined,
      refreshKey: "detail-b-2",
      taskId: TASK_B,
      taskTitle: "临时任务",
    });
    await waitFor(() => expect(resourceUsage).toHaveBeenCalledTimes(3));
    await act(async () => refreshed.resolve(usage({ generation_requests: 4 })));
    expect(await screen.findByText("4", { selector: "[aria-label='请求次数']" }))
      .toBeDefined();
  });
});

it("shows missing planning coverage alongside retained measured counters",async()=>{
 renderStatus(async()=>usage({planning_measurements:"unavailable"}));
 await waitFor(()=>expect(screen.getByText("规划阶段的测量数据不可用；仅显示已记录的数据")).toBeTruthy());
 expect(screen.getByLabelText("请求次数").textContent).toContain("12");
});
