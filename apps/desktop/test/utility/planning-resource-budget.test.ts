import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import type { CreationAppliedResourceV1 } from "@onepix/agent-contracts";
import * as guidance from "../../src/utility/resources/planning-guidance.js";
function page(text: string): CreationAppliedResourceV1 {
  return { schema_version: 1, ref: { kind: "memory", id: "captions", scope: { kind: "global" }, revision: 0, digest: "a".repeat(64) }, source: { kind: "body" }, text, format: "json", offset: 0, total_bytes: Buffer.byteLength(text), page_digest: createHash("sha256").update(text).digest("hex"), completeness: "whole" };
}
test("deduplicates identical exact resource pages before charging the shared planning context budget", () => {
  expect(guidance.mergePlanningResourceContext).toBeTypeOf("function");
  const source = page("x".repeat(500));
  const result = guidance.mergePlanningResourceContext({ pageGroups: [[source], [source]], citations: [], max_context_bytes: 1200 });
  expect(result.pages).toHaveLength(1);
  expect(Buffer.byteLength(JSON.stringify({ pages: result.pages, citations: result.citations }))).toBeLessThanOrEqual(1200);
});
test("rejects changed bytes at an identical exact source range and never drops required guidance to fit", () => {
  expect(guidance.mergePlanningResourceContext).toBeTypeOf("function");
  const source = page("x".repeat(500));
  expect(() => guidance.mergePlanningResourceContext({ pageGroups: [[source], [page("y".repeat(500))]], citations: [] })).toThrow("planning_resource_source_changed");
  expect(() => guidance.mergePlanningResourceContext({ pageGroups: [[source]], citations: [], max_context_bytes: 128 })).toThrow("context_limit");
  const many=Array.from({length:33},(_,index)=>({...source,ref:{...source.ref,id:`required-${index}`}}));
  expect(()=>guidance.mergePlanningResourceContext({pageGroups:[many],citations:[]})).toThrow("context_limit");
});

test("supplies a nonprimary method body once with an exact source pointer and charges primary policy metadata", () => {
 const text="Keep every exact method rule. ".repeat(180),base=page(text);
 const source={...base,format:"text" as const,ref:{...base.ref,kind:"skill" as const},source:{kind:"skill_file" as const,path:"SKILL.md"}};
 const metadata={id:"captions",version:"1.0.0",instructions:text,allowed_tools:[],retrieval_scopes:[],input_schema_digest:"b".repeat(64),output_schema_digest:"c".repeat(64)};
 const result=guidance.mergePlanningResourceContext({pageGroups:[[source]],citations:[],method_metadata:[metadata],planning_methods:[{ref:source.ref,role:"method"}],max_context_bytes:8500});
 expect(result.method_metadata?.[0]?.instructions).toContain("source_guidance");
 expect(result.method_metadata?.[0]?.instructions).toContain(source.ref.digest);
 expect(result.method_metadata?.[0]?.instructions).not.toContain("Keep every exact method rule.");
 expect(result.pages[0]?.text).toBe(text);
 const before=Buffer.byteLength(JSON.stringify({pages:[source],citations:[],method_metadata:[metadata]}));
 const after=Buffer.byteLength(JSON.stringify({pages:result.pages,citations:result.citations,method_metadata:result.method_metadata}));
 expect(after).toBeLessThan(before*0.65);
 console.info("planning_resource_bytes",{before,after});

 const primary={...metadata,id:"primary",instructions:"Required primary policy. ".repeat(200)};
 expect(()=>guidance.mergePlanningResourceContext({pageGroups:[[source]],citations:[],method_metadata:[primary],planning_methods:[],max_context_bytes:8500})).toThrow("context_limit");
});
