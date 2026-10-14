import { describe, expect, it } from "vitest";
import { runAgentCli } from "../src/index.js";
const task=`task_session_${"a".repeat(26)}`;
const request={schema_version:1,task_session_id:task};
function harness(source=JSON.stringify(request)) {
 const stdout:string[]=[],stderr:string[]=[];
 return {stdout,stderr,io:{async readText(){return source;},stdout:(s:string)=>{stdout.push(s);},stderr:(s:string)=>{stderr.push(s);}}};
}
describe("delivered creation CLI boundary",()=>{
 it.each(["OPERATION_ID_REUSED", "REVIEW_CONFLICT"] as const)("reports typed creation %s as a safe conflict",async code=>{
  const {CreationSessionError}=await import("@onepix/application");const h=harness();
  expect(await runAgentCli(["inspect","request.json"],h.io,{execute:async()=>{throw new CreationSessionError(code);}})).toBe(3);
  expect(JSON.parse(h.stdout.join(""))).toEqual({schema_version:1,status:"conflict",command:"inspect",error:"REVISION_CONFLICT"});
 });
 it("never guesses conflict from arbitrary sensitive exception messages",async()=>{
  const h=harness();expect(await runAgentCli(["inspect","request.json"],h.io,{execute:async()=>{throw Error("OPERATION_ID_REUSED provider-secret /private/credentials");}})).toBe(5);
  expect(h.stdout.join("")).not.toMatch(/provider-secret|credentials|OPERATION_ID_REUSED/u);
 });
 it("does not enter a command whose observation was already aborted", async()=>{
  const h=harness(), control=new AbortController();control.abort();let entered=false;
  expect(await runAgentCli(["inspect","request.json"],h.io,{execute:async()=>{entered=true;return{status:"ready",value:null};}},control.signal)).toBe(13);
  expect(entered).toBe(false);
 });
 it("reports observation interruption after the original accepted work drains",async()=>{
  const h=harness(),control=new AbortController(),release=Promise.withResolvers<void>();let drained=false;
  const original=runAgentCli(["inspect","request.json"],h.io,{execute:async()=>{control.abort();await release.promise;drained=true;return{status:"completed",value:{durable:true}};}},control.signal);
  await Promise.resolve();expect(h.stdout).toEqual([]);release.resolve();expect(await original).toBe(13);expect(drained).toBe(true);
  expect(JSON.parse(h.stdout.join(""))).toMatchObject({status:"unknown",error:"OBSERVATION_INTERRUPTED"});
 });
 it("reports an absent host instead of advertising static executable capabilities",async()=>{
  const h=harness();expect(await runAgentCli(["capabilities"],h.io)).toBe(4);
  expect(JSON.parse(h.stdout.join(""))).toMatchObject({schema_version:1,status:"unavailable",error:"HOST_UNAVAILABLE"});
 });
 it("validates current requests offline without trusting old grant artifacts",async()=>{
  const h=harness();expect(await runAgentCli(["validate","inspect","request.json"],h.io)).toBe(0);
  expect(JSON.parse(h.stdout.join(""))).toMatchObject({status:"valid",command:"inspect"});
  const old=harness(JSON.stringify({...request,approval:{approved_commands:[]}}));
  expect(await runAgentCli(["validate","inspect","request.json"],old.io)).toBe(2);
 });
 it.each(['{"schema_version":1,"schema_version":1}',JSON.stringify({...request,operation_id:"edit"})," ".repeat(4*1024*1024+1)])("refuses malformed, foreign-field or oversized input without exposing it",async source=>{
  const h=harness(source);expect(await runAgentCli(["validate","inspect","request.json"],h.io)).toBe(2);
  expect(h.stdout.join("")).not.toContain(source);
 });
 it("requires original aggregate and work revisions for mutation",async()=>{
  const h=harness(JSON.stringify({...request,operation_id:`task_session_operation_${"b".repeat(26)}`,expected_revision:2}));
  expect(await runAgentCli(["validate","continue","request.json"],h.io)).toBe(2);
  const current=harness(JSON.stringify({...request,operation_id:`task_session_operation_${"b".repeat(26)}`,expected_revision:2,document_revision:1}));
  expect(await runAgentCli(["validate","continue","request.json"],current.io)).toBe(0);
 });
});
it("requires the exact reviewed plan identity and digest for approval",async()=>{
 const {creationCliSchemas}=await import("../src/cli.js");
 const request={schema_version:1,task_session_id:`task_session_${"a".repeat(26)}`,expected_revision:0,idempotency_key:`task_session_operation_${"b".repeat(26)}`};
 expect(creationCliSchemas.approve.safeParse(request).success).toBe(false);
});
