// @vitest-environment happy-dom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OnePixApi } from "../../src/preload/api.js";
import { NewAgentTaskComposer } from
  "../../src/renderer/src/features/tasks/NewAgentTaskComposer.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";

const profileId = `provider_profile_${"a".repeat(26)}`;

afterEach(() => cleanup());

describe("NewAgentTaskComposer", () => {
  it("restores the established controls and opens the draft before the first send resolves", async () => {
    const order: string[] = [];
    let resolveSend!: (value: ReturnType<typeof createdDetail>) => void;
    const pendingSend = new Promise<ReturnType<typeof createdDetail>>((resolve) => {
      resolveSend = resolve;
    });
    const createAgent = vi.fn(async (request) => {
      order.push("created");
      return createdDetail(request.task_session_id);
    });
    const send = vi.fn(async () => {
      order.push("sent");
      return pendingSend;
    });
    const onCreated = vi.fn(() => order.push("opened"));
    const api = composerApi({ createAgent, send });
    renderComposer(api, onCreated, <button type="button">Task settings</button>);

    expect(await screen.findByRole("button", { name: "Task settings" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Add context" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Add skill" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Model settings" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Generate plan" })).toBeNull();

    await userEvent.type(
      screen.getByRole("textbox", { name: "Describe what you want to create" }),
      "Create a rabbit video",
    );
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));

    expect(order).toEqual(["created", "opened", "sent"]);
    expect(onCreated).toHaveBeenCalledWith(createAgent.mock.calls[0]![0].task_session_id);
    expect(createAgent.mock.calls[0]![0]).not.toHaveProperty("initial_message");
    expect(createAgent.mock.calls[0]![0]).toMatchObject({
      agent_composition: { context_documents: [], selected_skills: [] },
    });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      message: "Create a rabbit video",
      task_session_id: createAgent.mock.calls[0]![0].task_session_id,
    }));
    expect(screen.getAllByRole("button", { name: "Cancel task" })).toHaveLength(1);
    resolveSend(createdDetail(createAgent.mock.calls[0]![0].task_session_id, 1));
  });

  it("uses the same run control to cancel an accepted first conversation", async () => {
    let resolveSend!: (value: ReturnType<typeof createdDetail>) => void;
    const pendingSend = new Promise<ReturnType<typeof createdDetail>>((resolve) => {
      resolveSend = resolve;
    });
    const createAgent = vi.fn(async (request) => createdDetail(request.task_session_id));
    const cancel = vi.fn(async (request) => ({
      ...createdDetail(request.task_session_id, 1),
      last_outcome: "cancelled" as const,
    }));
    const api = composerApi({
      cancel,
      createAgent,
      send: vi.fn(async () => pendingSend),
    });
    renderComposer(api, vi.fn());
    await userEvent.type(
      await screen.findByRole("textbox", { name: "Describe what you want to create" }),
      "Create a rabbit video",
    );
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await userEvent.click(await screen.findByRole("button", { name: "Cancel task" }));
    await waitFor(() => expect(cancel).toHaveBeenCalledWith(expect.objectContaining({
      expected_revision: 0,
      task_session_id: createAgent.mock.calls[0]![0].task_session_id,
    })));
    resolveSend(createdDetail(createAgent.mock.calls[0]![0].task_session_id, 1));
  });

  it("retries an uncertain draft create with the same durable identities", async () => {
    const createAgent = vi.fn(async (request) => {
      if (createAgent.mock.calls.length === 1) {
        throw Object.assign(new Error("unavailable"), { code: "unavailable" });
      }
      return createdDetail(request.task_session_id);
    });
    const get = vi.fn(async () => {
      throw Object.assign(new Error("unavailable"), { code: "unavailable" });
    });
    const send = vi.fn(async (request) => createdDetail(request.task_session_id, 1));
    const onCreated = vi.fn();
    renderComposer(composerApi({ createAgent, get, send }), onCreated);
    const textbox = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Describe what you want to create",
    });
    await userEvent.type(textbox, "Create a rabbit video");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await screen.findByRole("alert");
    expect(textbox.disabled).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));

    expect(createAgent).toHaveBeenCalledTimes(2);
    expect(createAgent.mock.calls[1]![0].task_session_id)
      .toBe(createAgent.mock.calls[0]![0].task_session_id);
    expect(createAgent.mock.calls[1]![0].idempotency_key)
      .toBe(createAgent.mock.calls[0]![0].idempotency_key);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("explains and disables Start when no Agent provider is available", async () => {
    renderComposer(composerApi({}, false), vi.fn());
    await userEvent.type(
      await screen.findByRole("textbox", { name: "Describe what you want to create" }),
      "Create a rabbit video",
    );
    expect(await screen.findByText("Agent planning unavailable")).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Start" }).disabled).toBe(true);
  });
});

function renderComposer(
  api: Pick<OnePixApi, "agent" | "library" | "taskSession">,
  onCreated: (id: Parameters<OnePixApi["taskSession"]["get"]>[0]["task_session_id"]) => void,
  contextControls?: React.ReactNode,
): void {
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
        {...(contextControls === undefined ? {} : { contextControls })}
        onCreated={onCreated}
        utilityReady
        workspace={{ display_title: "New task", output_policy: "global" }}
      />
    </LocaleProvider>,
  );
}

function composerApi(
  taskSession: Partial<OnePixApi["taskSession"]> = {},
  available = true,
): Pick<OnePixApi, "agent" | "library" | "taskSession"> {
  const availability = available ? {
    available: true as const,
    capability_catalog: [{
      alias: "Studio",
      capabilities: ["text" as const],
      model_display_name: "Planning model",
      model_id: "planning-model",
      profile_id: profileId,
      provider_display_name: "Studio",
      provider_id: "studio",
    }],
    capability_defaults: {},
    planning_default: {
      model_id: "planning-model",
      profile_id: profileId,
      provider_id: "studio",
    },
  } : { available: false as const, reason: "no_planning_provider" as const };
  return {
    agent: {
      current: vi.fn(async () => ({ availability, schema_version: 1 as const })),
      importDocument: vi.fn(),
      removeDocument: vi.fn(),
      subscribe: vi.fn(() => () => undefined),
    } as unknown as OnePixApi["agent"],
    library: {
      list: vi.fn(async () => ({ items: [], limit: 100, offset: 0, total: 0 })),
    } as unknown as OnePixApi["library"],
    taskSession: taskSession as OnePixApi["taskSession"],
  };
}

function createdDetail(taskSessionId: string, revision = 0) {
  return {
    agent_attempt_ids: [],
    agent_composition: { context_documents: [], selected_skills: [] },
    conversation: [],
    created_at: "2026-09-03T00:00:00.000Z",
    display_title: "New task",
    kind: "agent" as const,
    output_policy: "global" as const,
    phase: "draft" as const,
    revision,
    runs: [],
    schema_version: 1 as const,
    task_session_id: taskSessionId as ReturnType<typeof import("../../src/renderer/src/features/tasks/task-session-identities.js")["newTaskSessionId"]>,
    updated_at: "2026-09-03T00:00:00.000Z",
  };
}
