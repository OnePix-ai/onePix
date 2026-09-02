// @vitest-environment happy-dom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OnePixApi } from "../../src/preload/api.js";
import { NewAgentTaskComposer } from "../../src/renderer/src/features/tasks/NewAgentTaskComposer.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";

afterEach(() => cleanup());

describe("NewAgentTaskComposer", () => {
  it("opens a persisted first message after its create response fails", async () => {
    const createAgent = vi.fn(async (
      _request: Parameters<OnePixApi["taskSession"]["createAgent"]>[0],
    ) => {
      throw Object.assign(new Error("unavailable"), {
        code: "unavailable",
        retryable: true,
      });
    });
    const get = vi.fn(async (
      request: Parameters<OnePixApi["taskSession"]["get"]>[0],
    ) => ({
      agent_attempt_ids: [],
      conversation: [],
      created_at: "2026-09-02T00:00:00.000Z",
      display_title: "New task",
      kind: "agent" as const,
      output_policy: "global" as const,
      phase: "conversing" as const,
      revision: 0,
      runs: [],
      schema_version: 1 as const,
      task_session_id: request.task_session_id,
      updated_at: "2026-09-02T00:00:00.000Z",
    }));
    const send = vi.fn();
    const onCreated = vi.fn();
    const api = composerApi({
      createAgent,
      generate: vi.fn(),
      get,
      send,
    });
    render(
      <LocaleProvider
        settings={{
          get: async () => ({ ui_language: "en-US" }),
          update: async (settings) => settings,
        }}
        systemLanguages={["en-US"]}
      >
        <NewAgentTaskComposer
          api={api}
          onCreated={onCreated}
          utilityReady
          workspace={{ display_title: "New task", output_policy: "global" }}
        />
      </LocaleProvider>,
    );

    await userEvent.type(
      await screen.findByRole("textbox", { name: "Describe what you want to create" }),
      "Create a rabbit video",
    );
    await userEvent.click(screen.getByRole("button", { name: "Generate plan" }));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    const createdTaskSessionId = createAgent.mock.calls[0]![0].task_session_id;
    expect(createAgent.mock.calls[0]![0].initial_message).toBe("Create a rabbit video");
    expect(onCreated).toHaveBeenCalledWith(createdTaskSessionId);
    expect(get.mock.calls[0]![0].task_session_id).toBe(createdTaskSessionId);
    expect(send).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("retries an uncertain create with the same durable identity", async () => {
    const detail = (
      request: Parameters<OnePixApi["taskSession"]["createAgent"]>[0],
    ) => ({
      agent_attempt_ids: [],
      conversation: [],
      created_at: "2026-09-02T00:00:00.000Z",
      display_title: "New task",
      kind: "agent" as const,
      output_policy: "global" as const,
      phase: "conversing" as const,
      revision: 1,
      runs: [],
      schema_version: 1 as const,
      task_session_id: request.task_session_id,
      updated_at: "2026-09-02T00:00:00.000Z",
    });
    const createAgent = vi.fn(async (
      request: Parameters<OnePixApi["taskSession"]["createAgent"]>[0],
    ) => {
      if (createAgent.mock.calls.length === 1) {
        throw Object.assign(new Error("unavailable"), { code: "unavailable" });
      }
      return detail(request);
    });
    const get = vi.fn(async () => {
      throw Object.assign(new Error("unavailable"), { code: "unavailable" });
    });
    const onCreated = vi.fn();
    const composer = (workspace: Parameters<typeof NewAgentTaskComposer>[0]["workspace"]) => (
      <LocaleProvider
        settings={{
          get: async () => ({ ui_language: "en-US" }),
          update: async (settings) => settings,
        }}
        systemLanguages={["en-US"]}
      >
        <NewAgentTaskComposer
          api={composerApi({ createAgent, generate: vi.fn(), get })}
          onCreated={onCreated}
          utilityReady
          workspace={workspace}
        />
      </LocaleProvider>
    );
    const rendered = render(composer({ display_title: "New task", output_policy: "global" }));

    const textbox = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Describe what you want to create",
    });
    await userEvent.type(textbox, "Create a rabbit video");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect((await screen.findByRole("alert")).textContent).toContain("unavailable");
    expect(textbox.disabled).toBe(true);
    rendered.rerender(composer({
      display_title: "Changed task",
      output_policy: "project",
      project_id: `project_${"a".repeat(26)}`,
    }));
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));

    expect(createAgent).toHaveBeenCalledTimes(2);
    expect(createAgent.mock.calls[1]![0].task_session_id)
      .toBe(createAgent.mock.calls[0]![0].task_session_id);
    expect(createAgent.mock.calls[1]![0].idempotency_key)
      .toBe(createAgent.mock.calls[0]![0].idempotency_key);
    expect(createAgent.mock.calls[1]![0]).toMatchObject({
      display_title: "New task",
      output_policy: "global",
    });
    expect(createAgent.mock.calls[1]![0]).not.toHaveProperty("project_id");
  });

  it("releases an uncertain identity after the public API confirms not_found", async () => {
    const createAgent = vi.fn(async () => {
      throw Object.assign(new Error("unavailable"), { code: "unavailable" });
    });
    const get = vi.fn(async () => {
      throw Object.assign(new Error("not_found"), { code: "not_found" });
    });
    render(
      <LocaleProvider
        settings={{
          get: async () => ({ ui_language: "en-US" }),
          update: async (settings) => settings,
        }}
        systemLanguages={["en-US"]}
      >
        <NewAgentTaskComposer
          api={composerApi({ createAgent, generate: vi.fn(), get })}
          onCreated={vi.fn()}
          utilityReady
          workspace={{ display_title: "New task", output_policy: "global" }}
        />
      </LocaleProvider>,
    );

    const textbox = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Describe what you want to create",
    });
    await userEvent.type(textbox, "Create a rabbit video");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByRole("alert");
    await waitFor(() => expect(textbox.disabled).toBe(false));
  });

  it("explains and disables planning when no Agent provider is available", async () => {
    render(
      <LocaleProvider
        settings={{
          get: async () => ({ ui_language: "en-US" }),
          update: async (settings) => settings,
        }}
        systemLanguages={["en-US"]}
      >
        <NewAgentTaskComposer
          api={composerApi(undefined, false)}
          onCreated={vi.fn()}
          utilityReady
          workspace={{ display_title: "New task", output_policy: "global" }}
        />
      </LocaleProvider>,
    );

    await userEvent.type(
      await screen.findByRole("textbox", { name: "Describe what you want to create" }),
      "Create a rabbit video",
    );
    expect(await screen.findByText("Agent planning unavailable")).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", {
      name: "Generate plan",
    }).disabled).toBe(true);
  });
});

function composerApi(
  taskSession: Partial<OnePixApi["taskSession"]> = {},
  available = true,
): Pick<OnePixApi, "agent" | "taskSession"> {
  return {
    agent: {
      current: vi.fn(async () => ({
        availability: { available, reason: available ? "ready" : "no_planning_provider" },
        schema_version: 1,
      })),
      subscribe: vi.fn(() => () => undefined),
    } as unknown as OnePixApi["agent"],
    taskSession: taskSession as OnePixApi["taskSession"],
  };
}
