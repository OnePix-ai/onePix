import {expect,it,vi} from "vitest";
import {mkdtemp,realpath,writeFile,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import type {TaskSessionV1} from "@onepix/domain";
import {AgentCommandRegistry,type AgentCommandExecutionContext} from "@onepix/agent-execution";
import {readConversationPreferences} from "../src/internal/main/conversation-preferences.js";
import {createSessionSearchCommand,searchPriorMessages} from "../src/internal/utility/task-session/creation-session-search.js";

it("uses DSH search by default and respects an explicit opt-out",async()=>{
  const root = await mkdtemp(join(await realpath(tmpdir()),"onepix-query-"));
  try {
    expect((await readConversationPreferences(root)).sessionSearch).toBe(true);
    await writeFile(join(root,"settings.json"),JSON.stringify({conversation:{sessionSearch:false}}));
    expect((await readConversationPreferences(root)).sessionSearch).toBe(false);
  } finally { await rm(root,{recursive:true,force:true}); }
});

it("checks ownership twice and excludes private tool output, credentials, the current task and other projects",async()=>{
  const make=(task_session_id:string,project_id="projectA")=>({task_session_id,project_id,
    created_at:"2026-01-01T00:00:00Z",display_title:task_session_id} as TaskSessionV1);
  const own=make("current"),old=make("old"),foreign=make("foreign","elsewhere");
  const list=vi.fn(async()=>({items:[own,foreign,old]}));
  const get=vi.fn(async(id:string)=>[own,old,foreign].find(item=>item.task_session_id===id));
  const visit=vi.fn(async (id:string,callback:(event:unknown)=>void)=>{
    [{type:"user.message",text:"小小王国的主角是木木"},
      {type:"assistant.response",text:"小小王国 token=private"},
      {type:"action.observation",output:"小小王国 secret-tool"}].forEach((payload,sequence)=>
        callback({task_session_id:id,sequence,timestamp:own.created_at,payload}));
  });
  const input={owner:own.task_session_id,sessions:{list,get},journal:{visit},enabled:async()=>true,query:"小小王国",
    signal:new AbortController().signal,limit:4} as unknown as Parameters<typeof searchPriorMessages>[0];
  const result=await searchPriorMessages(input);
  expect(list).toHaveBeenCalledWith(expect.objectContaining({project_id:"projectA"}));
  expect(result).toContain("木木");
  expect(result).not.toMatch(/elsewhere|secret-tool|foreign|token=private/u);
  expect(visit).toHaveBeenCalledTimes(1);
  expect(get.mock.calls.filter(([id])=>id==="old").length).toBeGreaterThanOrEqual(2);
  await expect(searchPriorMessages({...input,enabled:async()=>false})).rejects.toThrow();
  expect(list).toHaveBeenCalledTimes(1);
  const command={id:"creation.sessions.search",version:"1.0.0"};
  const revalidate=vi.fn(async()=>{});
  const resolve=vi.fn(async()=>({request:{command,input:{query:"小小王国"}},original:{project_id:"projectA"},
    task_session_id:own.task_session_id,revalidate}));
  const lookup=createSessionSearchCommand(input,{resolve} as unknown as Parameters<typeof createSessionSearchCommand>[1]);
  const registry=new AgentCommandRegistry([lookup]);
  expect(registry.creationDescriptors([command])).toMatchObject([{tool:command,side_effect:"local-read"}]);
  expect(lookup.inputSchema.safeParse({query:"小小王国",project_id:"elsewhere"}).success).toBe(false);
  const context={signal:input.signal} as AgentCommandExecutionContext;
  expect(await lookup.execute({},context)).toMatchObject({history:expect.stringContaining("木木")});
  expect(revalidate).toHaveBeenCalledTimes(2);
  await expect(searchPriorMessages({...input,enabled:vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false)})).rejects.toThrow();
  const moved=vi.fn(async(id:string)=>id==="old"?{...old,project_id:"other"}:own);
  moved.mockResolvedValueOnce(own).mockResolvedValueOnce(old);
  expect(await searchPriorMessages({...input,sessions:{list,get:moved}})).not.toContain("木木");
});
