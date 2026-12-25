import { it,expect } from "vitest";
import { searchSessions } from "../src/index.js";

it("runs native session_search with a literal query and the caller's workspace only", async()=>{
  const result = await searchSessions({
    session:"now",workspace:"projectA",signal:new AbortController().signal,query:"mumu (1)",limit:2,
    async *history() {
      for (const [workspace,id,title] of [
        ["projectA","now","current"], ["projectB","foreign","forbidden"], ["projectA","old","Episode"],
      ] as const) yield { workspace,id,title,created:10,events:[
        {role:"user" as const,seq:1,time:100,text:"MuMu  (1) at the park"},
        {role:"assistant" as const,seq:2,time:105,text:"mumu 1 hidden"},
      ]};
    },
  });
  expect(result).toContain("MuMu  (1) at the park");
  expect(result).toContain("Episode");
  expect(result).not.toMatch(/forbidden|current —|Session now|hidden/);
});
