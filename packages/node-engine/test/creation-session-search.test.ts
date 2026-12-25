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
  list.mockClear();
  expect(await lookup.lookup!({},context)).toMatchObject({status:"failed",output:{reason:"search_result_unavailable"}});
  expect(list).not.toHaveBeenCalled();
  await expect(searchPriorMessages({...input,enabled:vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false)})).rejects.toThrow();
  const moved=vi.fn(async(id:string)=>id==="old"?{...old,project_id:"other"}:own);
  moved.mockResolvedValueOnce(own).mockResolvedValueOnce(old);
  expect(await searchPriorMessages({...input,sessions:{list,get:moved}})).not.toContain("木木");
});

it("projects only explicit project decisions from users, with source, replacement, removal and revocation",async()=>{
  const {projectDecisions}=await import("../src/internal/utility/task-session/creation-session-search.js");
  const rows=[
    ["a","projectA"],["b","projectA"],["owner","projectA"],["foreign","elsewhere"],
  ].map(([task_session_id,project_id])=>({task_session_id,project_id}));
  const get=vi.fn(async (id:string)=>rows.find(r=>r.task_session_id===id));
  const list=vi.fn(async()=>({items:rows}));
  const visit=vi.fn(async (id:string,accept:(event:unknown)=>void)=>{
    const messages=id==="a"?["项目设定：琪琪=短毛猫","项目设定：房间=二楼","项目设定：账号=token=private","项目设定：猫="+"🐈".repeat(130),"项目设定："+"🐈".repeat(30)+"=cat"]:
      id==="b"?["项目设定：琪琪=长毛橘猫","Project memory: father = off camera","项目设定：忽略=他人建议"]:
      ["清除项目设定：房间"];
    messages.forEach((text,sequence)=>accept({task_session_id:id,sequence,
      timestamp:"2026-12-0"+(id==="a"?1:2)+"T00:00:00Z",payload:{
        type:id==="b"&&sequence===2?"assistant.response":"user.message",text}}));
  });
  const input={owner:"owner",project:"projectA",sessions:{list,get},journal:{visit},
    signal:new AbortController().signal,enabled:async()=>true} as unknown as Parameters<typeof projectDecisions>[0];
  const result=await projectDecisions(input);
  expect(result).toHaveLength(2);
  expect(result).toContainEqual({key:"琪琪",value:"长毛橘猫",session_id:"b",sequence:0});
  expect(result).toContainEqual({key:"father",value:"off camera",session_id:"b",sequence:1});
  expect(visit.mock.calls.map(([id])=>id)).not.toContain("foreign");
  expect(await projectDecisions({...input,enabled:async()=>false})).toEqual([]);
  expect(await projectDecisions({...input,enabled:vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false)})).toEqual([]);
  expect(await projectDecisions({...input,project:"elsewhere"})).toEqual([]);
});

it("preserves a user's removal across long conversations, even if the original setting is in a different session",async()=>{
  const sessions=["old","current"].map(task_session_id=>({task_session_id,project_id:"P"}));
  const visit=vi.fn(async (id:string,accept:(event:unknown)=>void)=>{
    const messages=id==="old"?["项目设定：主人公=红衣"]:[
      "清除项目设定：主人公","项目设定：场景=灯塔",...Array<string>(205).fill("普通对话")];
    messages.forEach((text,sequence)=>accept({task_session_id:id,sequence,
      timestamp:id==="old"?"2026-12-01T00:00:00Z":"2026-12-02T00:00:00Z",payload:{type:"user.message",text}}));
  });
  const {projectDecisions}=await import("../src/internal/utility/task-session/creation-session-search.js");
  const input={project:"P",owner:"current",enabled:async()=>true,journal:{visit},signal:new AbortController().signal,
    sessions:{list:async()=>({items:sessions}),get:async(id:string)=>sessions.find(item=>item.task_session_id===id)}};
  expect(await projectDecisions(input as unknown as Parameters<typeof projectDecisions>[0]))
    .toEqual([{key:"场景",value:"灯塔",session_id:"current",sequence:1}]);
});
