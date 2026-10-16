import {taskResourceApi,resourceDescriptor} from "../task-resource-fixtures.js";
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
  it.each(["failed","unknown"] as const)("keeps a %s first creation turn available without starting another model plan",async(status)=>{
    const send=vi.fn(async request=>({...createdDetail(request.task_session_id,7),conversation:[{
      schema_version:1 as const,task_session_id:request.task_session_id,event_id:`task_session_event_${"a".repeat(26)}`,
      sequence:0,timestamp:"2026-09-07T00:00:00Z",payload:{type:"creation.stage" as const,label:"Model result",status,review:false},
    }]}));
    const generate=vi.fn(),onCreated=vi.fn();
    renderComposer(composerApi({createAgent:vi.fn(async request=>createdDetail(request.task_session_id)),send,generate}),onCreated);
    await userEvent.type(await screen.findByRole("textbox",{name:"Describe what you want to create"}),"Create the requested video");
    await userEvent.click(screen.getByRole("button",{name:"Start"}));
    await waitFor(()=>expect(send).toHaveBeenCalledOnce());
    await waitFor(()=>expect((screen.getByRole("button",{name:"Start"}) as HTMLButtonElement).disabled).toBe(false));
    expect(onCreated).toHaveBeenCalledOnce();expect(generate).not.toHaveBeenCalled();
  });
  it("opens the original incomplete initialization without treating get as permission to send or generate",async()=>{
    const createAgent=vi.fn(async()=>{throw {code:"internal_error"};});
    const send=vi.fn(),generate=vi.fn(),onCreated=vi.fn();
    const api=composerApi({createAgent,send,generate,get:vi.fn(async request=>({...createdDetail(request.task_session_id),creation_readiness:{schema_version:1 as const,status:"resource_preparation_pending" as const,issues:["style:preparation_pending:original rendering readiness is unavailable; ordinary maintenance may continue" as const]}}))});
    renderComposer(api,onCreated);
    await userEvent.type(await screen.findByRole("textbox",{name:"Describe what you want to create"}),"Create the requested video");
    await userEvent.click(screen.getByRole("button",{name:"Start"}));
    await waitFor(()=>expect(onCreated).toHaveBeenCalledOnce());
    expect(send).not.toHaveBeenCalled();expect(generate).not.toHaveBeenCalled();
  });
  it.each(["plan_review","interactive","direct"] as const)("connects the selected %s entry after the original message settles",async(mode)=>{
    const createAgent=vi.fn(async request=>createdDetail(request.task_session_id));
    const send=vi.fn(async request=>createdDetail(request.task_session_id,7));
    const generate=vi.fn(async request=>createdDetail(request.task_session_id,8));
    renderComposer(composerApi({createAgent,send,generate}),vi.fn());
    await userEvent.selectOptions(await screen.findByRole("combobox",{name:"Creation mode"}),mode);
    await userEvent.type(screen.getByRole("textbox",{name:"Describe what you want to create"}),"Create the requested video");
    await userEvent.click(screen.getByRole("button",{name:"Start"}));
    await waitFor(()=>expect(send).toHaveBeenCalledOnce());
    expect(createAgent.mock.calls[0]![0].creation_authorization.execution_policy).toEqual({mode});
    if(mode==="plan_review"){
      await waitFor(()=>expect(generate).toHaveBeenCalledOnce());
      expect(generate).toHaveBeenCalledWith({schema_version:1,task_session_id:send.mock.calls[0]![0].task_session_id,expected_revision:7,idempotency_key:expect.any(String)});
      expect(generate.mock.calls[0]![0].idempotency_key).not.toBe(send.mock.calls[0]![0].idempotency_key);
    }else expect(generate).not.toHaveBeenCalled();
  });
  it("submits only the visible original material understanding choice and shared ceiling", async () => {
    const createAgent=vi.fn(async request=>createdDetail(request.task_session_id));
    renderComposer(composerApi({createAgent,send:vi.fn(async request=>createdDetail(request.task_session_id,1))}),vi.fn());
    await userEvent.click(await screen.findByRole("checkbox",{name:"Understand selected materials"}));
    await userEvent.type(screen.getByRole("textbox",{name:"Describe what you want to create"}),"Use my local material");
    await userEvent.click(screen.getByRole("button",{name:"Start"}));
    await waitFor(()=>expect(createAgent).toHaveBeenCalledOnce());
    expect(createAgent.mock.calls[0]![0].creation_authorization).toMatchObject({capabilities:expect.arrayContaining(["asset.analysis"]),analysis:{schema_version:1,modes:["vision","transcription","document","video"],limits:{max_source_bytes:20971520,max_provider_calls:12}},budget:{max_calls:8,cost_policy:{kind:"unknown_allowed"}}});
  });

  it("defaults money to unlimited and only enables amount fields when the user selects a ceiling", async () => {
    const createAgent=vi.fn(async request=>createdDetail(request.task_session_id));
    renderComposer(composerApi({createAgent,send:vi.fn(async request=>createdDetail(request.task_session_id,1))}),vi.fn());
    const user=userEvent.setup();
    const limit=await screen.findByRole("checkbox",{name:"Limit generation cost"});
    expect((limit as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByLabelText("Maximum cost (accounting units)")).toBeNull();
    await user.click(limit);
    await user.clear(screen.getByLabelText("Maximum cost (accounting units)"));
    await user.type(screen.getByLabelText("Maximum cost (accounting units)"),"1.25");
    await user.click(screen.getByLabelText("Allow research for this task"));
    const researchLimit=screen.getByLabelText("Limit research cost");
    expect((researchLimit as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByLabelText("Research cost limit (accounting units)")).toBeNull();
    await user.click(researchLimit);
    await user.clear(screen.getByLabelText("Research cost limit (accounting units)"));
    await user.type(screen.getByLabelText("Research cost limit (accounting units)"),"2.5");
    await user.type(screen.getByRole("textbox",{name:"Describe what you want to create"}),"Create within these limits");
    await user.click(screen.getByRole("button",{name:"Start"}));
    await waitFor(()=>expect(createAgent).toHaveBeenCalledOnce());
    expect(createAgent.mock.calls[0]![0]).toMatchObject({
      creation_authorization:{budget:{max_calls:8,cost_policy:{kind:"bounded",max_cost_microunits:1250000}}},
      research_authorization:{budget:{max_operations:32,max_time_ms:300000,cost_policy:{kind:"bounded",max_cost_microunits:2500000}}},
    });
  });

  it("persists the exact StyleProfile revision passed from Style Use before the first conversation", async () => {
    const style = resourceDescriptor("style.documentary", "style", "Documentary", 4);
    const exactRef = { ...style.ref, kind: "style" as const };
    const createAgent = vi.fn(async request => createdDetail(request.task_session_id));
    const send = vi.fn(async request => createdDetail(request.task_session_id, 1));
    const api = composerApi({ createAgent, send });
    api.taskResources = taskResourceApi([style]);
    renderComposer(api, vi.fn(), undefined, exactRef);
    await screen.findByText(/Documentary/);
    await userEvent.type(screen.getByRole("textbox", { name: "Describe what you want to create" }), "Use the documentary style");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(createAgent.mock.calls[0]![0].agent_composition).toMatchObject({
      schema_version: 2,
      source_selections: { knowledge: [], skills: [], styles: [exactRef] },
    });
  });

  it("sends only the explicit research choice through the existing create action", async () => {
    const createAgent=vi.fn(async request=>createdDetail(request.task_session_id));
    const api=composerApi({createAgent,send:vi.fn(async request=>createdDetail(request.task_session_id,1))});
    renderComposer(api,vi.fn());const user=userEvent.setup();
    await user.click(await screen.findByLabelText("Allow research for this task"));
    await user.clear(screen.getByLabelText("Research operation limit"));
    await user.type(screen.getByLabelText("Research operation limit"),"64");
    await user.click(screen.getByLabelText("Search with Exa"));
    await user.type(screen.getByRole("textbox",{name:"Describe what you want to create"}),"Find references");
    await user.click(screen.getByRole("button",{name:"Start"}));
    await waitFor(()=>expect(createAgent).toHaveBeenCalledOnce());
    expect(createAgent.mock.calls[0]![0].research_authorization).toMatchObject({schema_version:1,connectors:["exa"],network_policy:"public_only",budget:{max_operations:64,max_network_requests:128,max_bytes:16777216,max_time_ms:300000,cost_policy:{kind:"unknown_allowed"}}});
    expect(createAgent.mock.calls[0]![0].research_authorization.allowed_actions).toContain("web.search");
  });

  it("imports and selects real refs in the selected workspace, persists them before first send and treats cancellation as unchanged",async()=>{
    const createAgent=vi.fn(async request=>createdDetail(request.task_session_id));const send=vi.fn(async request=>createdDetail(request.task_session_id,1));
    const api=composerApi({createAgent,send}),resource=resourceDescriptor("brief","knowledge","brief.md",0);
    api.taskResources=taskResourceApi([resource,resourceDescriptor()]);
    api.taskResources.importKnowledge=vi.fn().mockResolvedValueOnce({kind:"import",descriptor:null}).mockResolvedValueOnce({kind:"import",descriptor:resource});
    renderComposer(api,vi.fn());const user=userEvent.setup();await user.click(await screen.findByRole("button",{name:"Add context"}));expect(screen.queryByText("brief.md · 0")).toBeNull();
    await user.click(screen.getByRole("button",{name:"Add context"}));await screen.findByText("brief.md · 0");
    await user.click(screen.getByRole("button",{name:"Add skill"}));await user.click(await screen.findByRole("checkbox",{name:/Brand tone/}));await user.keyboard("{Escape}");
    await user.type(screen.getByRole("textbox"),"Use these sources");await user.click(screen.getByRole("button",{name:"Start"}));
    await waitFor(()=>expect(send).toHaveBeenCalledTimes(1));
    expect(createAgent.mock.calls[0]![0].agent_composition).toEqual({schema_version:2,source_selections:{knowledge:[resource.ref],skills:[resourceDescriptor().ref]}});
    expect(api.taskResources.importKnowledge).toHaveBeenCalledWith({target:{kind:"workspace"}});
  });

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
      agent_composition: { schema_version:2 as const,source_selections:{knowledge:[],skills:[]} },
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
  api: Pick<OnePixApi, "agent" | "taskResources" | "taskSession">,
  onCreated: (id: Parameters<OnePixApi["taskSession"]["get"]>[0]["task_session_id"]) => void,
  contextControls?: React.ReactNode,
  initialStyleRef?: NonNullable<import("@onepix/domain").TaskSourceSelections["styles"]>[number],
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
        {...(initialStyleRef === undefined ? {} : { initialStyleRef })}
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
): Pick<OnePixApi, "agent" | "taskResources" | "taskSession"> {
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
    taskResources:taskResourceApi(),
    taskSession: taskSession as OnePixApi["taskSession"],
  };
}

function createdDetail(taskSessionId: string, revision = 0) {
  return {
    agent_attempt_ids: [],
    agent_composition: { schema_version:2 as const,source_selections:{knowledge:[],skills:[]} },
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
