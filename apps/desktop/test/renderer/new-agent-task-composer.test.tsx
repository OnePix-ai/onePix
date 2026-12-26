import {taskResourceApi,resourceDescriptor} from "../task-resource-fixtures.js";
// @vitest-environment happy-dom
import { pasteDraft } from "./composer-input.js";

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { taskSessionCreateAgentRequestSchema, type TaskSessionDetailViewV1 } from "@onepix/contracts";
import type { OnePixApi } from "../../src/preload/api.js";
import { NewAgentTaskComposer } from
  "../../src/renderer/src/features/tasks/NewAgentTaskComposer.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";
import { creationFixture } from "../../../../packages/domain/test/creation-fixture.js";

const profileId = `provider_profile_${"a".repeat(26)}`;

afterEach(() => cleanup());

describe("NewAgentTaskComposer", () => {
  it("keeps a collaboration address in the original task instead of creating a fresh one",async()=>{
    const createAgent=vi.fn();
    renderComposer(composerApi({createAgent}),vi.fn());
    const input=await screen.findByRole("textbox",{name:"Describe what you want to create"});
    await pasteDraft(input,"@director#panel.1 Why use this angle?");
    expect(screen.getByText(/Open the original task/)).toBeTruthy();
    await pasteDraft(input,"{Enter}");
    expect(createAgent).not.toHaveBeenCalled();
  });
  it("keeps a single add menu and a compact model picker without losing the draft", async () => {
    const user = userEvent.setup();
    renderComposer(composerApi({ createAgent: vi.fn() }, true), vi.fn());
    const input = await screen.findByRole("textbox", { name: "Describe what you want to create" });
    await pasteDraft(input, "Keep this draft");
    const plus = screen.getByRole("button", {name:"Add attachments"});
    const models = screen.getByRole("button", {name:"Model settings"});
    expect(plus.closest(".agent-planning-actions")).toBe(models.closest(".agent-planning-actions"));
    expect(screen.queryByRole("combobox", {name:"Creation mode"})).toBeNull();
    expect(screen.queryByRole("button", {name:"Add skill"})).toBeNull();
    await user.click(plus);
    const chooser = screen.getByRole("dialog", {name:"Add attachments"});
    expect(within(chooser).getAllByRole("button").map(button => button.textContent)).toEqual([
      "Reference materials", "Reference shot", "Add context", "Add knowledge", "Add skill", "Render styles",
    ]);
    await user.click(within(chooser).getByRole("button", {name:"Add skill"}));
    expect(screen.queryByRole("dialog", {name:"Add attachments"})).toBeNull();
    expect(screen.getByRole("dialog", {name:"Skill picker"})).toBeDefined();
    await user.keyboard("{Escape}");
    expect(document.activeElement).toBe(plus);
    await user.click(models);
    const sheet = screen.getByRole("dialog", {name:"Model settings"});
    expect(within(sheet).getAllByRole("combobox").length).toBeGreaterThan(5);
    expect(sheet.closest(".agent-composer__body")).toBeNull();
    await user.keyboard("{Escape}");
    expect(document.activeElement).toBe(models);
    expect(input.textContent).toBe("Keep this draft");
  });
  it("inserts only the selected shot into the first draft and stays within the chosen workspace",async()=>{
    const id = `task_session_${"s".repeat(26)}`;
    const list = vi.fn().mockResolvedValue({items:[{task_session_id:id,display_title:"Window scene"},
      {task_session_id:"other",display_title:"Other project",project_id:"foreign"}]});
    const work = creationFixture();
    work.revision = 3;
    work.shots[0]!.intent = "Open the window";
    work.shots[1]!.intent = "Exit the room";
    const get = vi.fn().mockResolvedValue({...createdDetail(id), creation_shots:{
      document_revision:work.revision, items:work.shots.map(({id:shot_id,intent})=>({shot_id,intent})),
    }});
    const createAgent = vi.fn();
    renderComposer(composerApi({list, get, createAgent}),vi.fn());
    const input = await screen.findByRole("textbox",{name:"Describe what you want to create"});
    await pasteDraft(input,"Continue");
    await userEvent.click(screen.getByRole("button",{name:"Add attachments"}));
    await userEvent.click(screen.getByRole("button",{name:"Reference shot"}));
    expect(list).toHaveBeenCalledWith({schema_version:1,project_id:null,page_size:50});
    expect(screen.queryByText("Other project")).toBeNull();
    await userEvent.click(await screen.findByRole("button",{name:"Window scene"}));
    expect(get).toHaveBeenCalledWith({schema_version:1,task_session_id:id,creation_shots:{project_id:null}});
    expect(input.textContent).toBe("Continue");
    await userEvent.click(await screen.findByRole("button",{name:/Open the window/u}));
    await waitFor(()=>expect(input.textContent).toContain("Open the window"));
    expect(input.textContent).toContain(id);
    expect(input.textContent).toContain("shot_1");
    expect(input.textContent).toContain("3");
    expect(input.textContent).not.toContain("Exit the room");
    expect(createAgent).not.toHaveBeenCalled();
  });
  it.each([["/", "Add skill", "Skill picker"], ["@", "Reference materials", "Reference materials"]])(
    "opens the existing picker for %s %s without silently selecting a resource", async (token, action, title) => {
      const createAgent = vi.fn();
      renderComposer(composerApi({createAgent}),vi.fn());
      const input = await screen.findByRole("textbox",{name:"Describe what you want to create"});
      await pasteDraft(input,"Continue " + token);
      fireEvent.click(screen.getByRole("button",{name:action}));
      expect(await screen.findByRole("dialog",{name:title})).toBeDefined();
      expect(input.textContent?.trim()).toBe("Continue");
      expect(createAgent).not.toHaveBeenCalled();
    });
  it("passes a first-turn history selection only with the authorized message and preserves its source offset", async () => {
    const ref = {task_session_id:`task_session_${"e".repeat(26)}`,sequence:12,offset:270,sha256:"d".repeat(64)};
    const item = {...ref, display_title:"Episode one",role:"user",archived:false,turn:2,excerpt:"Keep the window open"};
    const list = vi.fn().mockResolvedValue({history:{items:[item]}});
    const createAgent = vi.fn(async request => createdDetail(request.task_session_id));
    const send = vi.fn(async request => createdDetail(request.task_session_id,1));
    renderComposer(composerApi({list,createAgent,send}),vi.fn());
    const input = await screen.findByRole("textbox",{name:"Describe what you want to create"});
    await pasteDraft(input,"Continue @window");
    fireEvent.click(screen.getByRole("button",{name:"Search project conversations"}));
    fireEvent.click(await screen.findByText(item.excerpt));
    expect(list).toHaveBeenCalledWith(expect.objectContaining({project_id:null, history:expect.objectContaining({scope:"project",query:"window"})}));
    expect(createAgent).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button",{name:"Quote message"}));
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(createAgent.mock.calls[0]![0]).not.toHaveProperty("history_references");
    expect(send.mock.calls[0]![0]).toMatchObject({history_references:[ref],message:expect.stringContaining("Continue")});
    expect(send.mock.calls[0]![0].message).not.toContain(item.excerpt);
  });
  it("keeps a rejected first quote editable and lets the user resend in the same created task", async () => {
    const ref = {task_session_id:`task_session_${"e".repeat(26)}`,sequence:12,sha256:"d".repeat(64)};
    const item = {...ref, display_title:"Episode one",role:"user",archived:false,turn:2,excerpt:"Keep the window open"};
    const list = vi.fn().mockResolvedValue({history:{items:[item]}});
    const createAgent = vi.fn(async request => createdDetail(request.task_session_id));
    const get = vi.fn(async request => createdDetail(request.task_session_id));
    const send = vi.fn(async request => createdDetail(request.task_session_id,1)).mockRejectedValueOnce({code:"not_found"});
    const onCreated = vi.fn();
    renderComposer(composerApi({list,createAgent,send,get}),onCreated);
    const input = await screen.findByRole("textbox",{name:"Describe what you want to create"});
    await pasteDraft(input,"Continue @window");
    fireEvent.click(screen.getByRole("button",{name:"Search project conversations"}));
    fireEvent.click(await screen.findByText(item.excerpt));
    fireEvent.click(await screen.findByRole("button",{name:"Quote message"}));
    await userEvent.click(screen.getByRole("button", {name:"Start"}));
    expect((await screen.findByRole("alert")).textContent).toMatch(/quote/i);
    expect(input.textContent).toContain("Continue");
    expect(send).toHaveBeenCalledOnce();
    expect(onCreated).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button",{name:/Remove quote from Episode one/}));
    await pasteDraft(input," with a new scene");
    await userEvent.click(screen.getByRole("button",{name:"Start"}));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(createAgent).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]![0]).toMatchObject({task_session_id:createAgent.mock.calls[0]![0].task_session_id,
      message:expect.stringContaining("with a new scene")});
    expect(send.mock.calls[1]![0]).not.toHaveProperty("history_references");
  });
  it("opens the committed first quote after a lost response without repeating the send", async () => {
    const item = {task_session_id:`task_session_${"e".repeat(26)}`,sequence:12,sha256:"d".repeat(64),
      display_title:"Episode one",role:"user",archived:false,turn:2,excerpt:"Keep the window open"};
    const list = vi.fn().mockResolvedValue({history:{items:[item]}});
    const createAgent = vi.fn(async request => createdDetail(request.task_session_id));
    const send = vi.fn(async (_request:Parameters<OnePixApi["taskSession"]["send"]>[0]) => {throw Error("response lost");});
    const get = vi.fn(async request => {
      const detail = readyDetail(request.task_session_id,1,"continue");
      detail.conversation[0]!.creation = {event_id:send.mock.calls[0]![0].idempotency_key,document_revision:0,stage:"brief"};
      return detail;
    });
    const onCreated = vi.fn();
    renderComposer(composerApi({list,createAgent,send,get}),onCreated);
    await pasteDraft(await screen.findByRole("textbox",{name:"Describe what you want to create"}),"Continue @window");
    fireEvent.click(screen.getByRole("button",{name:"Search project conversations"}));
    fireEvent.click(await screen.findByText(item.excerpt));
    fireEvent.click(await screen.findByRole("button",{name:"Quote message"}));
    await userEvent.click(screen.getByRole("button", {name:"Start"}));
    await waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
    expect(get).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("keeps the first authorized send and plan on the original task after navigation without reopening it", async () => {
    const pending = Promise.withResolvers<void>();
    const createAgent = vi.fn(async request => {
      await pending.promise;
      return createdDetail(request.task_session_id);
    });
    const send = vi.fn(async request => readyDetail(request.task_session_id, 7));
    const generate = vi.fn(async request => createdDetail(request.task_session_id, 8));
    const onCreated = vi.fn();
    renderComposer(composerApi({ createAgent, send, generate }), onCreated);
    await pasteDraft(await screen.findByRole("textbox", { name: "Describe what you want to create" }), "Create the requested video");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(createAgent).toHaveBeenCalledOnce());
    const { task_session_id } = createAgent.mock.calls[0]![0];
    cleanup();
    await act(async () => pending.resolve());
    await waitFor(() => expect(generate).toHaveBeenCalledOnce());
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ task_session_id, message: "Create the requested video" }));
    expect(generate).toHaveBeenCalledWith(expect.objectContaining({ task_session_id, expected_revision: 7 }));
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("does not reopen an incomplete recovered task after navigation or dispatch its original message", async () => {
    const pending = Promise.withResolvers<void>();
    const createAgent = vi.fn(async () => { throw Error("create reply lost"); });
    const get = vi.fn(async request => {
      await pending.promise;
      return createdDetail(request.task_session_id);
    });
    const send = vi.fn(), generate = vi.fn(), onCreated = vi.fn();
    renderComposer(composerApi({ createAgent, get, send, generate }), onCreated);
    await pasteDraft(await screen.findByRole("textbox", { name: "Describe what you want to create" }), "Create the requested video");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(get).toHaveBeenCalledOnce());
    cleanup();
    await act(async () => pending.resolve());
    expect(onCreated).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });

  it("pastes mixed files, holds sending until retry, and sends each reference once",async()=>{
    const image=new File(["pic"],"shot.png",{type:"image/png"});
    const notes=new File(["draft"],"notes.md",{type:"text/markdown"});
    const voice=new File(["audio"],"lines.wav",{type:"audio/wav"});
    const scope={kind:"global" as const};
    const ref=(name:string,key:string,kind:string)=>({schema_version:1,id:"agent_file_"+key.repeat(32),digest:key.repeat(64),display_name:name,kind,scope});
    const captureAttachment=vi.fn()
      .mockResolvedValueOnce({status:"ready",reference:ref(notes.name,"b","text")})
      .mockResolvedValueOnce({status:"rejected",reason:"attachment_unreadable"})
      .mockResolvedValueOnce({status:"ready",reference:ref(voice.name,"c","audio")});
    const createAgent=vi.fn(async req=>createdDetail(req.task_session_id));
    const api={...composerApi({createAgent,send:vi.fn(async req=>createdDetail(req.task_session_id,1))}),
      project:{captureAttachment,importMessageImage:vi.fn(async()=>ref(image.name,"a","image"))} as unknown as OnePixApi["project"]};
    renderComposer(api,vi.fn());
    const input=await screen.findByRole("textbox",{name:"Describe what you want to create"});
    await pasteDraft(input,"Use these files");
    const files=[image,notes,voice];
    fireEvent.paste(input,{clipboardData:{items:files.map(f=>({kind:"file",getAsFile:()=>f})),files}});
    const retry=await screen.findByRole("button",{name:"Retry lines.wav"});
    expect(screen.getByRole("button",{name:"Start"})).toHaveProperty("disabled",true);
    expect(screen.getByRole("button",{name:"Preview shot.png"})).toBeDefined();
    expect(screen.getByText("notes.md")).toBeDefined();
    await userEvent.click(retry);
    await waitFor(()=>expect(screen.getByRole("button",{name:"Start"})).toHaveProperty("disabled",false));
    await userEvent.click(screen.getByRole("button",{name:"Start"}));
    await waitFor(()=>expect(createAgent).toHaveBeenCalledOnce());
    expect(createAgent.mock.calls[0]![0].agent_composition.file_references.map((r:{display_name:string})=>r.display_name)).toEqual(["notes.md","lines.wav"]);
    expect(captureAttachment).toHaveBeenCalledTimes(3);
  });

  it("pastes an image as a first-message attachment and keeps ordinary text paste native",async()=>{
    const reference={schema_version:1,id:`agent_file_${"d".repeat(32)}`,digest:"d".repeat(64),display_name:"image.png",kind:"image",scope:{kind:"global"}};
    const send=vi.fn(async request=>createdDetail(request.task_session_id,1));
    const importMessageImage=vi.fn(async()=>reference);
    const api={...composerApi({createAgent:vi.fn(async request=>createdDetail(request.task_session_id)),send}),project:{importMessageImage} as unknown as OnePixApi["project"]};
    renderComposer(api,vi.fn(),<div><input aria-label="Name" /><select aria-label="Project" /></div>);
    const input=await screen.findByRole("textbox",{name:"Describe what you want to create"});
    expect(screen.queryByText("Describe what you want to create")).toBeNull();
    expect(input.getAttribute("aria-placeholder")).toBeTruthy();
    expect(fireEvent.paste(input,{clipboardData:{items:[],files:[]}})).toBe(true);
    const file=new File(["clipboard bytes"],"image.png",{type:"image/png"});
    expect(fireEvent.paste(input,{clipboardData:{items:[{kind:"file",type:file.type,getAsFile:()=>file}],files:[file]}})).toBe(false);
    const images=await screen.findByRole("group",{name:"Message images"});
    expect(within(images).getByRole("button",{name:"Preview image.png"})).toBeDefined();
    expect(screen.getByRole("textbox",{name:"Name"}).compareDocumentPosition(images)&Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(screen.getByRole("combobox",{name:"Project"}).compareDocumentPosition(images)&Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(images.compareDocumentPosition(input)&Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    await pasteDraft(input,"Use this image");
    await userEvent.click(screen.getByRole("button",{name:"Start"}));
    await waitFor(()=>expect(send).toHaveBeenCalledOnce());
    expect(send.mock.calls[0]![0].images).toEqual([{reference,media_type:"image/png"}]);
  });
  it("keeps a selected workspace directory between the task input and model settings",async()=>{
    const reference={schema_version:1 as const,id:`agent_file_${"c".repeat(32)}`,digest:"c".repeat(64),display_name:"Sources",kind:"directory" as const,scope:{kind:"global" as const}};
    const node={schema_version:1 as const,node_id:`project_node_${"c".repeat(26)}`,relative_path:"Sources",label:"Sources",kind:"directory" as const,expandable:true};
    const createAgent=vi.fn(async request=>createdDetail(request.task_session_id)),captureFileForCreation=vi.fn(async()=>reference);
    const api={...composerApi({createAgent,send:vi.fn(async request=>createdDetail(request.task_session_id,1))}),project:{captureFileForCreation,listFiles:vi.fn(async(_scope,parent)=>({schema_version:1,scope:{kind:"global"},scope_revision:0,cursor:null,items:parent?[]:[node]}))} as unknown as OnePixApi["project"]};
    api.taskResources.importKnowledge=vi.fn(api.taskResources.importKnowledge);
    renderComposer(api,vi.fn());const user=userEvent.setup();
    await user.click(await screen.findByRole("button",{name:"Add attachments"}));
    await user.click(await screen.findByRole("button",{name:"Add context"}));
    await user.click(await screen.findByRole("button",{name:"Sources"}));
    await user.click(screen.getByRole("button",{name:"Reference in current task"}));
    await waitFor(()=>expect(captureFileForCreation).toHaveBeenCalledWith({kind:"global"},node.node_id,undefined));
    await user.keyboard("{Escape}");
    const input=await screen.findByRole("textbox",{name:"Describe what you want to create"});
    const attachments=await screen.findByRole("group",{name:"Added context"});
    expect(within(attachments).getByText("Sources")).toBeDefined();
    expect(input.compareDocumentPosition(attachments)&Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(attachments.compareDocumentPosition(screen.getByRole("button",{name:"Model settings"}))&Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(attachments.closest(".agent-composer-toolbar")).toBeNull();
    expect(input.textContent).toBe("");
    await pasteDraft(input,"Read selected directory");await user.click(screen.getByRole("button",{name:"Start"}));
    await waitFor(()=>expect(createAgent).toHaveBeenCalledOnce());
    expect(createAgent.mock.calls[0]![0].agent_composition.file_references).toEqual([reference]);
    expect(api.taskResources.importKnowledge).not.toHaveBeenCalled();
  });
  it("keeps a native captured file in the first task composition and exposes removable references", async () => {
    const reference={schema_version:1 as const,id:`agent_file_${"a".repeat(32)}`,digest:"a".repeat(64),display_name:"剧本.md",kind:"text" as const,scope:{kind:"global" as const}};
    let target:import("../../src/renderer/src/features/tasks/task-file-reference.js").TaskFileReferenceTarget|undefined;
    const createAgent=vi.fn(async request=>createdDetail(request.task_session_id));
    const api={...composerApi({createAgent,send:vi.fn(async request=>createdDetail(request.task_session_id,1))}),project:{captureFileForCreation:vi.fn()} as unknown as OnePixApi["project"]};
    renderComposer(api,vi.fn(),undefined,undefined,undefined,undefined,next=>{target=next;});
    await waitFor(()=>expect(target?.kind).toBe("creation"));
    if(target?.kind!=="creation")throw Error("Missing live reference receiver");
    const receiver=target;
    await import("@testing-library/react").then(({act})=>act(async()=>{await receiver.receive(reference);}));
    expect(await screen.findByText("剧本.md")).toBeDefined();
    await pasteDraft(screen.getByRole("textbox",{name:"Describe what you want to create"}),"Make this screenplay into a video");
    await userEvent.click(screen.getByRole("button",{name:"Start"}));
    await waitFor(()=>expect(createAgent).toHaveBeenCalledOnce());
    expect(createAgent.mock.calls[0]![0].agent_composition.file_references).toEqual([reference]);
  });
  it("applies captured draft root permissions before the first Agent send and recovers an uncertain grant once", async () => {
    const rules: import("@onepix/agent-contracts").WorkspacePathPermissionV1[]=[{schema_version:1,path:"",write:true},{schema_version:1,path:"private",read:false}];
    let view: import("@onepix/contracts").WorkspaceGrantViewV1={schema_version:1,root_id:"root_global",task_id:"task_root",output_prefix:"onepix-output/task_root",writable_prefixes:[],revoked:false,revision:0};
    const updateWorkspaceGrant=vi.fn(async (_id,revision,_prefixes,_revoked,_source,path_permissions)=>{view={...view,revision:revision+1,path_permissions};throw Error("response lost after commit");});
    const send=vi.fn(async request=>{expect(view.path_permissions).toEqual(rules);return createdDetail(request.task_session_id,1);});
    const api={...composerApi({createAgent:vi.fn(async request=>createdDetail(request.task_session_id)),send}),project:{getWorkspaceGrant:async()=>view,updateWorkspaceGrant} as unknown as OnePixApi["project"]};
    renderComposer(api,vi.fn(),undefined,undefined,undefined,rules);
    await pasteDraft(await screen.findByRole("textbox",{name:"Describe what you want to create"}),"Save screenplay at root then make a video");
    await userEvent.click(screen.getByRole("button",{name:"Start"}));
    await screen.findByRole("alert");
    expect(send).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button",{name:"Start"}));
    await waitFor(()=>expect(send).toHaveBeenCalledOnce());
    expect(updateWorkspaceGrant).toHaveBeenCalledOnce();
    expect(updateWorkspaceGrant).toHaveBeenCalledWith(expect.any(String),0,[],false,undefined,rules);
  });
  it("sends the initial task with Enter without an inline selector", async () => {
    const send = vi.fn(async request => createdDetail(request.task_session_id, 1));
    const api = composerApi({ createAgent: vi.fn(async request => createdDetail(request.task_session_id)), send });
    const settings = { get: async () => ({ ui_language: "en-US" }), update: async (value: Record<string, unknown>) => value };
    render(<LocaleProvider settings={settings}>
      <NewAgentTaskComposer api={api} onCreated={vi.fn()} utilityReady workspace={{ display_title: "New task", output_policy: "global" }} />
    </LocaleProvider>);
    const user = userEvent.setup();
    const input = await screen.findByRole("textbox", { name: "Describe what you want to create" });
    expect(screen.queryByRole("combobox", { name: "Send shortcut" })).toBeNull();
    await pasteDraft(input, "Create a rabbit video");
    fireEvent.keyDown(input, {key:"Enter",shiftKey:true});
    await pasteDraft(input,"In a meadow");
    expect(send).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({ message: "Create a rabbit video\nIn a meadow" })));
  });

  it.each(["fast", "deep"] as const)("creates a task after selecting %s thinking using the actual request contract", async reasoning_mode => {
    const createAgent = vi.fn(async request => {
      taskSessionCreateAgentRequestSchema.parse(request);
      return createdDetail(request.task_session_id);
    });
    const send = vi.fn(async request => createdDetail(request.task_session_id, 1));
    renderComposer(composerApi({ createAgent, send }), vi.fn());
    await userEvent.click(await screen.findByRole("button", { name: "Model settings" }));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Thinking" }), reasoning_mode);
    await pasteDraft(screen.getByRole("textbox", { name: "Describe what you want to create" }), "Create a rabbit video");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(createAgent.mock.calls[0]![0].agent_composition.model_overrides).toEqual({ schema_version: 2, reasoning_mode });
  });
  it.each(["failed","unknown"] as const)("keeps a %s first creation turn available without starting another model plan",async(status)=>{
    const send=vi.fn(async request=>({...createdDetail(request.task_session_id,7),conversation:[{
      schema_version:1 as const,task_session_id:request.task_session_id,event_id:`task_session_event_${"a".repeat(26)}`,
      sequence:0,timestamp:"2026-09-07T00:00:00Z",payload:{type:"creation.stage" as const,label:"Model result",status,review:false},
    }]}));
    const generate=vi.fn(),onCreated=vi.fn();
    renderComposer(composerApi({createAgent:vi.fn(async request=>createdDetail(request.task_session_id)),send,generate}),onCreated);
    await pasteDraft(await screen.findByRole("textbox",{name:"Describe what you want to create"}),"Create the requested video");
    await userEvent.click(screen.getByRole("button",{name:"Start"}));
    await waitFor(()=>expect(send).toHaveBeenCalledOnce());
    await waitFor(()=>expect((screen.getByRole("button",{name:"Start"}) as HTMLButtonElement).disabled).toBe(false));
    expect(onCreated).toHaveBeenCalledOnce();expect(generate).not.toHaveBeenCalled();
  });
  it("keeps an unverified planning configuration selectable and permits a runtime attempt", async () => {
    const createAgent = vi.fn();
    renderComposer(composerApi({ createAgent }, true, "unknown"), vi.fn());
    await pasteDraft(await screen.findByRole("textbox", { name: "Describe what you want to create" }), "Create a video");
    expect(screen.getByRole("button", { name: "Start" })).toHaveProperty("disabled", false);
    expect(screen.getByRole("button", { name: "Model settings" }).textContent).toBe("Planning model");
    expect(createAgent).not.toHaveBeenCalled();
  });
  it("creates an Automatic task after inconclusive verification without exposing a collapsed error or retry", async () => {
    const createAgent = vi.fn(async request => createdDetail(request.task_session_id));
    const send = vi.fn(async request => createdDetail(request.task_session_id, 1));
    const api = composerApi({ createAgent, send }, true, "unknown");
    const initial = await api.agent.current();
    if (!initial.availability.available) throw Error("Expected available fixture");
    const { planning_default: _default, ...availability } = initial.availability;
    api.agent.current = vi.fn(async () => ({ ...initial, availability }));
    const probe = vi.fn(async () => ({
      schema_version: 1 as const, model_id: "planning-model", profile_id: profileId,
      snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
      observation: {
        schema_version: 1 as const, feature: "json_object" as const, state: "unknown" as const,
        source: "probe" as const, execution_fingerprint: "a".repeat(64),
        observed_at: "2026-10-23T00:00:00.000Z", reason: "request-failed" as const,
      },
    }));
    renderComposer({ ...api, providers: { probeModelCapabilities: probe } as unknown as OnePixApi["providers"] }, vi.fn());
    await pasteDraft(await screen.findByRole("textbox", { name: "Describe what you want to create" }), "Create a video");
    expect(screen.getByRole("button", { name: "Model settings" }).textContent).toBe("Automatic");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry verification" })).toBeNull();
    expect(probe).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Model settings" }));
    expect((await screen.findByRole("alert")).textContent).toContain("inconclusive");
    expect(screen.getByRole("button", { name: "Start" })).toHaveProperty("disabled", false);
    await userEvent.click(screen.getByRole("button", { name: "Model settings" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry verification" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(createAgent.mock.calls[0]![0].agent_composition).not.toHaveProperty("model_overrides");
  });
  it("checks an inherited planning model when its settings are expanded and refreshes native proof",async()=>{
    const api=composerApi({},true,"unknown"),initial=await api.agent.current();
    if(!initial.availability.available)throw Error("Expected available fixture");
    let verified=false;
    const ready={...initial,availability:{...initial.availability,capability_catalog:initial.availability.capability_catalog.map(entry=>({...entry,planning_capability:"supported" as const,supports_structured_json:true}))}};
    api.agent.current=vi.fn(async()=>verified?ready:initial);
    const probe=vi.fn(async()=>{verified=true;return {schema_version:1,model_id:"planning-model",profile_id:profileId,snapshot_id:`provider_snapshot_${"a".repeat(64)}`,observation:{schema_version:1,feature:"json_object",state:"supported",source:"probe",execution_fingerprint:"a".repeat(64),observed_at:"2026-10-23T00:00:00.000Z",reason:"verified-json-object"}};});
    renderComposer({...api,providers:{probeModelCapabilities:probe} as unknown as OnePixApi["providers"]},vi.fn());
    await userEvent.click(await screen.findByRole("button",{name:"Model settings"}));
    await pasteDraft(await screen.findByRole("textbox",{name:"Describe what you want to create"}),"Create a video");
    await waitFor(()=>expect(probe).toHaveBeenCalledOnce());
    await waitFor(()=>expect(screen.getByRole("button",{name:"Start"})).toHaveProperty("disabled",false));
    expect(api.agent.current).toHaveBeenCalledTimes(2);
  });
  it("opens the original incomplete initialization without treating get as permission to send or generate",async()=>{
    const createAgent=vi.fn(async()=>{throw {code:"internal_error"};});
    const send=vi.fn(),generate=vi.fn(),onCreated=vi.fn();
    const api=composerApi({createAgent,send,generate,get:vi.fn(async request=>({...createdDetail(request.task_session_id),creation_readiness:{schema_version:1 as const,status:"resource_preparation_pending" as const,issues:["style:preparation_pending:original rendering readiness is unavailable; ordinary maintenance may continue" as const]}}))});
    renderComposer(api,onCreated);
    await pasteDraft(await screen.findByRole("textbox",{name:"Describe what you want to create"}),"Create the requested video");
    await userEvent.click(screen.getByRole("button",{name:"Start"}));
    await waitFor(()=>expect(onCreated).toHaveBeenCalledOnce());
    expect(send).not.toHaveBeenCalled();expect(generate).not.toHaveBeenCalled();
  });
  it.each(["plan_review","interactive","direct"] as const)("connects the selected %s entry after the original message settles",async(mode)=>{
    const createAgent=vi.fn(async request=>createdDetail(request.task_session_id));
    const send=vi.fn(async request=>readyDetail(request.task_session_id,7));
    const generate=vi.fn(async request=>createdDetail(request.task_session_id,8));
    renderComposer(composerApi({createAgent,send,generate}),vi.fn());
    const message={plan_review:"Show me a plan first",interactive:"Review each stage",direct:"Generate directly"}[mode];
    await pasteDraft(await screen.findByRole("textbox",{name:"Describe what you want to create"}),message);
    await userEvent.click(screen.getByRole("button",{name:"Start"}));
    await waitFor(()=>expect(send).toHaveBeenCalledOnce());
    expect(createAgent.mock.calls[0]![0].creation_authorization.execution_policy).toEqual({mode});
    if(mode==="plan_review"){
      await waitFor(()=>expect(generate).toHaveBeenCalledOnce());
      expect(generate).toHaveBeenCalledWith({schema_version:1,task_session_id:send.mock.calls[0]![0].task_session_id,expected_revision:7,idempotency_key:expect.any(String)});
      expect(generate.mock.calls[0]![0].idempotency_key).not.toBe(send.mock.calls[0]![0].idempotency_key);
    }else expect(generate).not.toHaveBeenCalled();
  });
  it.each([
    {message:"Which video formats are available?",decision:"continue" as const},
    {message:"Make a video",decision:"continue" as const},
    {message:"Save this as a global asset",decision:"plan" as const},
  ])("opens the initial conversation without planning a question, ambiguity or maintenance: $message",async({message,decision})=>{
    const send=vi.fn(async request=>readyDetail(request.task_session_id,7,decision));
    const generate=vi.fn(),onCreated=vi.fn();
    renderComposer(composerApi({createAgent:vi.fn(async request=>createdDetail(request.task_session_id)),send,generate}),onCreated);
    await pasteDraft(await screen.findByRole("textbox",{name:"Describe what you want to create"}),message);
    await userEvent.click(screen.getByRole("button",{name:"Start"}));
    await waitFor(()=>expect(send).toHaveBeenCalledOnce());
    await waitFor(()=>expect(screen.queryByRole("button",{name:"Cancel task"})).toBeNull());
    expect(onCreated).toHaveBeenCalledOnce();expect(generate).not.toHaveBeenCalled();
  });
  it.each(["pending-context","unresolved-operation","unknown-model","unknown-execution","unknown-action-before-ready","failed-action","unprepared-resource","pending-review","failed-turn","unavailable-turn","stale-reply"] as const)("keeps initial planning behind the returned %s boundary",async kind=>{
    const createAgent=vi.fn(async request=>kind==="stale-reply"?readyDetail(request.task_session_id):createdDetail(request.task_session_id));
    const send=vi.fn(async request=>{
      const result=readyDetail(request.task_session_id,7);
      if(kind==="pending-context")result.creation_intent_required=true;
      if(kind==="unresolved-operation")result.creation_intent_blocked="reconciliation_required";
      if(kind==="unknown-model")result.creation!.recoverable_status={code:"model_result_unknown",label:"Model result unknown"};
      if(kind==="unknown-execution")result.creation!.recoverable_status={code:"execution_result_unknown",label:"Execution result unknown"};
      if(kind==="unprepared-resource")result.creation_readiness={schema_version:1,status:"resource_preparation_pending",issues:[]};
      if(kind==="pending-review")result.creation!.pending_review={id:"review",stage:"brief",document_revision:0,artifacts:{items:[],offset:0,total_count:0}};
      if(kind==="unknown-action-before-ready")result.conversation.splice(1,0,{...result.conversation[0]!,event_id:`task_session_event_${"c".repeat(26)}`,sequence:1,payload:{type:"creation.stage",label:"Asset publication result unknown",status:"unknown",review:false}});
      if(kind==="failed-action")result.conversation.push({...result.conversation[0]!,event_id:`task_session_event_${"c".repeat(26)}`,sequence:3,payload:{type:"creation.stage",label:"Browser operation failed",status:"failed",review:false}});
      if(kind==="failed-turn"||kind==="unavailable-turn")result.conversation.push({...result.conversation[0]!,event_id:`task_session_event_${"c".repeat(26)}`,sequence:3,payload:kind==="failed-turn"?{type:"assistant.failure",code:"WORKFLOW_FAILED",stage:"conversation",retryable:false}:{type:"system.notice",notice:"process_unavailable"}});
      return result;
    });
    const generate=vi.fn();renderComposer(composerApi({createAgent,send,generate}),vi.fn());
    await pasteDraft(await screen.findByRole("textbox",{name:"Describe what you want to create"}),"Create a five-second rabbit video");
    await userEvent.click(screen.getByRole("button",{name:"Start"}));
    await waitFor(()=>expect(send).toHaveBeenCalledOnce());
    await waitFor(()=>expect(screen.queryByRole("button",{name:"Cancel task"})).toBeNull());
    expect(generate).not.toHaveBeenCalled();
  });
  it.each(["creation.stage","assistant.failure","process_unavailable"] as const)("plans initial creation when an explicit ready reply supersedes handled %s",async kind=>{
    const send=vi.fn(async request=>{
      const result=readyDetail(request.task_session_id,7);
      result.conversation.splice(1,0,{...result.conversation[0]!,event_id:`task_session_event_${"c".repeat(26)}`,sequence:1,payload:kind==="creation.stage"?{type:"creation.stage",label:"Browser open failed; search fallback succeeded",status:"failed",review:false}:kind==="assistant.failure"?{type:"assistant.failure",code:"WORKFLOW_FAILED",stage:"conversation",retryable:true}:{type:"system.notice",notice:"process_unavailable"}});
      return result;
    });
    const generate=vi.fn();renderComposer(composerApi({createAgent:vi.fn(async request=>createdDetail(request.task_session_id)),send,generate}),vi.fn());
    await pasteDraft(await screen.findByRole("textbox",{name:"Describe what you want to create"}),"Create a five-second rabbit video using the researched characters");
    await userEvent.click(screen.getByRole("button",{name:"Start"}));
    await waitFor(()=>expect(generate).toHaveBeenCalledOnce());
  });
  it.each(["ready","failed","unknown"] as const)("reads all initial conversation pages before the %s planning handoff",async outcome=>{
    let latest:TaskSessionDetailViewV1;
    const send=vi.fn(async request=>{
      latest=readyDetail(request.task_session_id,7);
      const user=latest.conversation[0]!,reply=latest.conversation[1]!;
      latest.conversation=[user,...Array.from({length:59},(_,index)=>({...user,event_id:`task_session_event_${(index+1).toString(36).padStart(26,"0")}`,sequence:index+1,payload:{type:"creation.stage" as const,label:"Research progress",status:"completed" as const,review:false}})),{...reply,sequence:60}];
      if(outcome!=="ready")latest.conversation.push({...user,event_id:`task_session_event_${"f".repeat(26)}`,sequence:61,payload:{type:"creation.stage",label:"Later operation",status:outcome,review:false}});
      return {...latest,conversation:latest.conversation.slice(0,50),conversation_next_cursor:49};
    });
    const get=vi.fn<OnePixApi["taskSession"]["get"]>(async request=>request.conversation_after_sequence===undefined?{...latest,conversation:latest.conversation.slice(0,50),conversation_next_cursor:49}:{...latest,conversation:latest.conversation.slice(50)});
    const generate=vi.fn();renderComposer(composerApi({createAgent:vi.fn(async request=>createdDetail(request.task_session_id)),send,get,generate}),vi.fn());
    await pasteDraft(await screen.findByRole("textbox",{name:"Describe what you want to create"}),"Create a five-second rabbit video");await userEvent.click(screen.getByRole("button",{name:"Start"}));
    if(outcome==="ready")await waitFor(()=>expect(generate).toHaveBeenCalledOnce());else{await waitFor(()=>expect(get).toHaveBeenCalledTimes(2));await waitFor(()=>expect(screen.queryByRole("button",{name:"Cancel task"})).toBeNull());expect(generate).not.toHaveBeenCalled();}
    expect(send).toHaveBeenCalledOnce();expect(get).toHaveBeenCalledWith(expect.objectContaining({task_session_id:send.mock.calls[0]![0].task_session_id,conversation_after_sequence:49,conversation_page_size:100}));
  });
  it("delegates the execution decision and research without losing authorized analysis or publication", async () => {
    const createAgent=vi.fn(async request=>createdDetail(request.task_session_id));
    renderComposer(composerApi({createAgent,send:vi.fn(async request=>createdDetail(request.task_session_id,1))}),vi.fn());
    await screen.findByRole("textbox",{name:"Describe what you want to create"});
    expect(screen.queryByRole("combobox",{name:"Creation mode"})).toBeNull();
    expect(screen.queryByRole("checkbox",{name:"Explore"})).toBeNull();
    expect(screen.queryByRole("checkbox",{name:"Understand"})).toBeNull();
    expect(screen.queryByRole("checkbox",{name:"Allow saving global assets"})).toBeNull();
    expect(screen.queryByRole("spinbutton")).toBeNull();
    expect(screen.queryByLabelText("Limit generation cost")).toBeNull();
    await pasteDraft(screen.getByRole("textbox",{name:"Describe what you want to create"}),"Use my local material");
    await userEvent.click(screen.getByRole("button",{name:"Start"}));
    await waitFor(()=>expect(createAgent).toHaveBeenCalledOnce());
    const request=createAgent.mock.calls[0]![0];
    expect(request.agent_composition.execution_selection).toBe("agent");
    expect(request.creation_authorization.execution_policy).toEqual({mode:"direct"});
    expect(request).toMatchObject({creation_authorization:{assets:{publish_global:true},analysis:expect.objectContaining({modes:["vision","transcription","document","video"]}),capabilities:expect.arrayContaining(["asset.analysis","asset-preparation","short-drama"]),budget:{max_calls:null,max_tool_calls:null,max_no_progress_retries:2}},research_authorization:{connectors:[],budget:{max_operations:null,max_network_requests:null,max_bytes:null,max_time_ms:null}}});
    expect(request).not.toHaveProperty("creation_authorization.budget.cost_policy");
    expect(request).not.toHaveProperty("research_authorization.budget.cost_policy");
  });

  it("does not grant research or new production for a local-only edit",async()=>{
    const createAgent=vi.fn(async request=>createdDetail(request.task_session_id));
    renderComposer(composerApi({createAgent,send:vi.fn(async request=>createdDetail(request.task_session_id,1))}),vi.fn());
    await pasteDraft(await screen.findByRole("textbox",{name:"Describe what you want to create"}),"只用现有素材重新剪辑，不要联网");
    await userEvent.click(screen.getByRole("button",{name:"Start"}));
    await waitFor(()=>expect(createAgent).toHaveBeenCalledOnce());
    const request=taskSessionCreateAgentRequestSchema.parse(createAgent.mock.calls[0]![0]);
    expect(request.research_authorization).toBeUndefined();
    expect(request.creation_authorization?.capabilities).toEqual(["creation.compose"]);
  });

  it.each([false,true])("adds exact selected materials without granting another project, local edit %s", async (local) => {
    const createAgent = vi.fn(async request => createdDetail(request.task_session_id));
    const id = `project_${"a".repeat(26)}`;
    const api = {...composerApi({createAgent,send:vi.fn(async request=>createdDetail(request.task_session_id,1))}),
      project:{list:vi.fn(async()=>[{project_id:id,display_name:"Project A",availability:"available"}])} as unknown as OnePixApi["project"]};
    const rows = [{name:"Sky",scope:{kind:"global"}},{name:"Bunny",scope:{kind:"project",project_id:id}}]
      .map(({name,scope})=>({version:{scope,asset_id:"shared",revision:1,digest:"a".repeat(64)},name,
        kind:"image",description:"",source:"manual",reference_count:0,updated_at:null}));
    api.taskResources.settings = vi.fn(async ({target}: {target:{project_id?:string}}) => {
      const row = rows[target.project_id?1:0]!;
      return {kind:"settings",value:{kind:"material",value:{kind:"page",scope:row.version.scope,catalog_revision:2,
        offset:0,items:[row],total_count:1}}};
    }) as unknown as OnePixApi["taskResources"]["settings"];
    renderComposer(api,vi.fn());
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button",{name:"Add attachments"}));
    const trigger = await screen.findByRole("button",{name:"Reference materials"});
    await user.click(trigger);
    await user.click(await screen.findByRole("checkbox",{name:/Sky/}));
    await user.click(await screen.findByRole("checkbox",{name:/Bunny/}));
    expect(screen.queryByRole("group",{name:"Added context"})).toBeNull();
    await user.keyboard("{Escape}");
    const attachments = await screen.findByRole("group",{name:"Added context"});
    const sky = (await within(attachments).findByText("Sky")).closest('[data-kind="material"]')!;
    expect(within(attachments).getByText("Bunny")).toBeDefined();
    expect(attachments.compareDocumentPosition(screen.getByRole("button",{name:"Model settings"})) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(sky.querySelector("button")!);
    expect(within(attachments).queryByText("Sky")).toBeNull();
    await pasteDraft(screen.getByRole("textbox",{name:"Describe what you want to create"}),local?"Only use existing assets to edit my bunny":"Use my bunny");
    await user.click(screen.getByRole("button",{name:"Start"}));
    await waitFor(()=>expect(createAgent).toHaveBeenCalledOnce());
    expect(createAgent.mock.calls[0]![0].creation_authorization.assets)
      .toEqual({publish_global:!local,read_project_ids:[],references:[rows[1]!.version]});
  });

  it("preserves persisted counts and enabled search connectors when loading legacy amount settings",async()=>{
    const createAgent=vi.fn(async request=>createdDetail(request.task_session_id));
    const api={...composerApi({createAgent,send:vi.fn(async request=>createdDetail(request.task_session_id,1))}),searchConnectors:{get:vi.fn(async()=>({schema_version:1,connectors:[{id:"exa",enabled:true,configured:true,primary:true},{id:"tavily",enabled:false,configured:true,primary:false}]}))}};
    renderComposer(api as Parameters<typeof renderComposer>[0],vi.fn(),undefined,undefined,{schema_version:2,max_calls:17,max_tool_calls:null,max_no_progress_retries:2,cost_policy:{kind:"bounded",max_cost_microunits:1250000}});
    await pasteDraft(await screen.findByRole("textbox",{name:"Describe what you want to create"}),"Create within the configured limits");
    await userEvent.click(screen.getByRole("button",{name:"Start"}));
    await waitFor(()=>expect(createAgent).toHaveBeenCalledOnce());
    const request=createAgent.mock.calls[0]![0];
    expect(request).toMatchObject({creation_authorization:{budget:{max_calls:17}},research_authorization:{connectors:["exa"],allowed_actions:expect.arrayContaining(["web.search"])}});
    expect(request).not.toHaveProperty("creation_authorization.budget.cost_policy");
    expect(request).not.toHaveProperty("research_authorization.budget.cost_policy");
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
    await pasteDraft(screen.getByRole("textbox", { name: "Describe what you want to create" }), "Use the documentary style");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(createAgent.mock.calls[0]![0].agent_composition).toMatchObject({
      schema_version:3,
      source_selections: { knowledge: [], skills: [], style: {schema_version:1,preset:exactRef} },
    });
  });

  it("allows research opt-out while analysis and global asset publication remain enabled",async()=>{
    const createAgent=vi.fn(async request=>createdDetail(request.task_session_id));
    renderComposer(composerApi({createAgent,send:vi.fn(async request=>createdDetail(request.task_session_id,1))}),vi.fn());
    await pasteDraft(await screen.findByRole("textbox",{name:"Describe what you want to create"}),"Do not browse the web. Use only my instructions");
    await userEvent.click(screen.getByRole("button",{name:"Start"}));
    await waitFor(()=>expect(createAgent).toHaveBeenCalledOnce());
    const request=createAgent.mock.calls[0]![0];
    expect(request).not.toHaveProperty("research_authorization");
    expect(request.creation_authorization).toMatchObject({assets:{publish_global:true},analysis:{modes:["vision","transcription","document","video"]}});
    expect(request.creation_authorization.capabilities).toContain("asset.analysis");
  });

  it("imports and selects real refs in the selected workspace, persists them before first send and treats cancellation as unchanged",async()=>{
    const createAgent=vi.fn(async request=>createdDetail(request.task_session_id));const send=vi.fn(async request=>createdDetail(request.task_session_id,1));
    const api=composerApi({createAgent,send}),resource=resourceDescriptor("brief","knowledge","brief.md",0);
    api.taskResources=taskResourceApi([resource,resourceDescriptor()]);
    api.taskResources.importKnowledge=vi.fn().mockResolvedValueOnce({kind:"import",descriptor:null}).mockResolvedValueOnce({kind:"import",descriptor:resource});
    renderComposer(api,vi.fn());const user=userEvent.setup();
    const add = await screen.findByRole("button", { name:"Add attachments" });
    await user.click(add);
    await user.click(await screen.findByRole("button",{name:"Add context"}));expect(screen.queryByText("brief.md")).toBeNull();
    await user.click(add);
    await user.click(screen.getByRole("button",{name:"Add context"}));await screen.findByText("brief.md");
    await user.click(add);
    await user.click(screen.getByRole("button",{name:"Add skill"}));await user.click(await screen.findByRole("checkbox",{name:/Brand tone/}));await user.keyboard("{Escape}");
    await pasteDraft(screen.getByRole("textbox"),"Use these sources");await user.click(screen.getByRole("button",{name:"Start"}));
    await waitFor(()=>expect(send).toHaveBeenCalledTimes(1));
    expect(createAgent.mock.calls[0]![0].agent_composition).toEqual({schema_version:3,execution_selection:"agent",source_selections:{knowledge:[resource.ref],context_attachments:[resource.ref],skills:[resourceDescriptor().ref]}});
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
    await userEvent.click(screen.getByRole("button", { name:"Add attachments" }));
    expect(screen.getByRole("button", { name: "Add context" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Add skill" })).toBeDefined();
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "Model settings" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Generate plan" })).toBeNull();

    await pasteDraft(
      screen.getByRole("textbox", { name: "Describe what you want to create" }),
      "Create a rabbit video",
    );
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));

    expect(order).toEqual(["created", "opened", "sent"]);
    expect(onCreated).toHaveBeenCalledWith(createAgent.mock.calls[0]![0].task_session_id);
    expect(createAgent.mock.calls[0]![0]).not.toHaveProperty("initial_message");
    expect(createAgent.mock.calls[0]![0]).toMatchObject({
      agent_composition: { schema_version:3 as const,source_selections:{knowledge:[],skills:[]} },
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
    await pasteDraft(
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
    const textbox = await screen.findByRole("textbox", {
      name: "Describe what you want to create",
    });
    await pasteDraft(textbox, "Create a rabbit video");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await screen.findByRole("alert");
    expect(textbox.getAttribute("aria-readonly")).toBe("true");
    expect(textbox.getAttribute("contenteditable")).toBe("false");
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
    await pasteDraft(
      await screen.findByRole("textbox", { name: "Describe what you want to create" }),
      "Create a rabbit video",
    );
    expect(await screen.findByText("Agent planning unavailable")).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Start" }).disabled).toBe(true);
  });

  it("explains why Start is disabled when the configured model catalog is invalid", async () => {
    const api = composerApi();
    vi.mocked(api.agent.current).mockResolvedValue({
      availability: {available: false, reason: "registry_invalid"}, session: null,
    });
    renderComposer(api, vi.fn());
    expect(await screen.findByText("The configured model catalog failed validation. Check the enabled models in Settings.")).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", {name: "Start"}).disabled).toBe(true);
  });
});

function renderComposer(
  api: Pick<OnePixApi, "agent" | "taskResources" | "taskSession"> & Partial<Pick<OnePixApi,"providers"|"project">>,
  onCreated: (id: Parameters<OnePixApi["taskSession"]["get"]>[0]["task_session_id"]) => void,
  contextControls?: React.ReactNode,
  initialStyleRef?: import("@onepix/domain").StyleRevisionRef,
  taskConfiguration?: unknown,
  workspacePermissions?: readonly import("@onepix/agent-contracts").WorkspacePathPermissionV1[],
  onFileReferenceTargetChange?: (target:import("../../src/renderer/src/features/tasks/task-file-reference.js").TaskFileReferenceTarget|undefined)=>void,
): void {
  render(
    <LocaleProvider
      settings={{
        get: async () => ({ ui_language: "en-US",...(taskConfiguration?{task_configuration:taskConfiguration}:{}) }),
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
        workspacePermissions={workspacePermissions}
        onFileReferenceTargetChange={onFileReferenceTargetChange}
        workspace={{ display_title: "New task", output_policy: "global" }}
      />
    </LocaleProvider>,
  );
}

function composerApi(
  taskSession: Partial<OnePixApi["taskSession"]> = {},
  available = true,
  planningCapability: "unknown" | "supported" | "unsupported" = "supported",
): Pick<OnePixApi, "agent" | "taskResources" | "taskSession"> {
  const availability = available ? {
    available: true as const,
    capability_catalog: [{
      alias: "Studio",
      capabilities: ["text" as const],
      planning_capability: planningCapability,
      supports_structured_json: planningCapability === "supported",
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
  } : { available: false as const, reason: "provider_unavailable" as const };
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
    agent_composition: { schema_version:3 as const,source_selections:{knowledge:[],skills:[]} },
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

function readyDetail(taskSessionId:string,revision=0,decision:"continue"|"plan"="plan"):TaskSessionDetailViewV1 {
 const current=createdDetail(taskSessionId,revision);
 return {...current,phase:"conversing",creation_intent_required:false,creation_readiness:{schema_version:1,status:"ready",issues:[]},
  creation:{schema_version:2,task_session_id:current.task_session_id,creation_id:"work_initial",aggregate_revision:2,document_revision:0,current_stage:"brief",current_mode:"plan_review",phase:"working",recoverable_status:{code:"awaiting_plan_approval",label:"Plan approval required"},artifact_previews:{items:[],offset:0,total_count:0},confirmations:{items:[],offset:0,total_count:0}},
  conversation:[{schema_version:1,task_session_id:current.task_session_id,event_id:`task_session_event_${"a".repeat(26)}`,sequence:0,timestamp:current.created_at,payload:{type:"user.message",message:"Create a five-second rabbit video"}},
   {schema_version:1,task_session_id:current.task_session_id,event_id:`task_session_event_${"b".repeat(26)}`,sequence:2,timestamp:current.created_at,payload:{type:"assistant.reply",decision,message:"Ready for the next step",rolling_summary:"Rabbit video",rolling_summary_revision:1}}]};
}

it("selects access for this conversation and shows dictation next to send", async () => {
  const createAgent = vi.fn(async request => createdDetail(request.task_session_id));
  renderComposer(composerApi({ createAgent }), vi.fn());
  const permission = await screen.findByRole("combobox", {name:"Session permission"});
  expect((permission as HTMLSelectElement).value).toBe("workspace-write");
  await userEvent.selectOptions(permission, "read-only");
  const start = screen.getByRole("button",{name:"Start"});
  expect(screen.getByRole("button",{name:"Voice input"}).nextElementSibling).toBe(start);
  await pasteDraft(screen.getByRole("textbox", { name: "Describe what you want to create" }), "Review this script");
  await userEvent.click(start);
  await waitFor(()=>expect(createAgent).toHaveBeenCalledOnce());
  expect(taskSessionCreateAgentRequestSchema.parse(createAgent.mock.calls[0]![0]).agent_composition).toMatchObject({permission_mode:"read-only"});
});
