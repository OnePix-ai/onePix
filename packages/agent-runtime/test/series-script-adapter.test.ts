import {expect,it} from "vitest";
import {BoundedSeriesScriptAdapter} from "../src/creation-adapter.js";
import {applyStoryState,compileEpisodeContext} from "@onepix/application";
import {seriesScriptProposalSchema} from "@onepix/domain";
import type {StrictJsonValue} from "@onepix/model-ports";
import {seriesContextFixture} from "../../application/test/series-context-fixture.js";
it.each([undefined,"auto","fast","deep"] as const)("sends the exact bounded prompt with explicit JSON reasoning (%s)",async reasoning_mode=>{
 const f=await seriesContextFixture(),context=await compileEpisodeContext(f.input),requests:any[]=[],adapter=new BoundedSeriesScriptAdapter({task_id:`task_${"a".repeat(26)}`,selection:{provider_id:"fixture",profile_id:`provider_profile_${"p".repeat(26)}`,model_id:"text"},max_output_tokens:4096,...(reasoning_mode?{reasoning_mode}:{}),text:{generate:async request=>{requests.push(request);return{adapter:{id:"fixture",version:"1.0.0"},response_format:"json",response:{screenplay:{schema_version:1,id:"script",revision:0,language:"zh",roles:[{role_id:"A",name:"甲"}],scenes:[{scene_id:"window",heading:"窗边",action:"坐着",utterances:[]}]},requires:[],changes:[]},diagnostics:[]};}}});
 expect(requests).toHaveLength(0);
 const input={schema_version:1 as const,series_id:"series_A",episode_id:"E2",body:context.body,body_digest:context.body_digest,max_input_bytes:context.max_input_bytes,provider_snapshot_digest:"b".repeat(64),input_digest:"c".repeat(64)};await adapter.prepare(input,new AbortController().signal);expect(requests[0].prompt).toBe(context.body);expect(requests[0].prompt).not.toContain("车站东门");expect(requests[0].prompt).not.toContain("ROOT_TRANSCRIPT_SENTINEL");await expect(adapter.prepare({...input,body:input.body+"tamper"},new AbortController().signal)).rejects.toThrow("series_script_body_digest");expect(requests).toHaveLength(1);
 expect(requests[0].reasoning).toEqual({schema_version:1,mode:reasoning_mode??"auto",effort:"high"});
});


const action = "树影🌿。木木走进花园。";
const dialogue = "木木🌿说道：九点见。";
const screenplay = {
  schema_version: 1,
  id: "script_E2",
  revision: 0,
  language: "zh",
  roles: [{ role_id: "A", name: "甲" }],
  scenes: [{
    scene_id: "garden",
    heading: "花园",
    action,
    utterances: [{ utterance_id: "line_A", role_id: "A", text: dialogue, emotion: "平静", locked: false }],
  }, {
    scene_id: "window",
    heading: "窗边",
    action: "甲望向窗外。",
    utterances: [],
  }],
};
const change = {
  kind: "fact",
  fact_id: "gate",
  before: { status: "unknown" },
  after: { status: "known", value: true },
};
const actionEvidence = { kind: "action", scene_id: "garden", quote: "木木走进花园。" };
const utteranceEvidence = { kind: "utterance", scene_id: "garden", utterance_id: "line_A", quote: "🌿说道" };

async function prepareProposal(response: Exclude<StrictJsonValue, string>) {
  const fixture = await seriesContextFixture();
  const context = await compileEpisodeContext(fixture.input);
  const requests: string[] = [];
  const adapter = new BoundedSeriesScriptAdapter({
    task_id: `task_${"a".repeat(26)}`,
    selection: { provider_id: "fixture", profile_id: `provider_profile_${"p".repeat(26)}`, model_id: "text" },
    max_output_tokens: 4096,
    text: { generate: async request => {
      requests.push(request.correlation_id);
      return { adapter: { id: "fixture", version: "1.0.0" }, response_format: "json", response, diagnostics: [] };
    } },
  });
  return {
    fixture,
    requests,
    prepare: () => adapter.prepare({
      schema_version: 1,
      series_id: context.series_id,
      episode_id: context.episode_id,
      body: context.body,
      body_digest: context.body_digest,
      max_input_bytes: context.max_input_bytes,
      provider_snapshot_digest: "b".repeat(64),
      input_digest: "c".repeat(64),
    }, new AbortController().signal),
  };
}

it.each([
  [actionEvidence, 5, 12],
  [utteranceEvidence, 2, 6],
] as const)("binds the unique literal $kind quote to canonical UTF-16 offsets", async (evidence, start, end) => {
  const { fixture, prepare, requests } = await prepareProposal({ screenplay, requires: [], changes: [{ ...change, evidence }] });
  const result = await prepare();
  expect(requests).toHaveLength(1);
  expect(seriesScriptProposalSchema.parse(result).changes[0]?.evidence).toEqual({ ...evidence, start, end });
  const commit = await applyStoryState({ ...result, schema_version: 1, episode_id: "E2", input_state: fixture.state });
  expect(commit.output_state.content.facts.find(row => row.fact_id === "gate")?.value).toEqual({ status: "known", value: true });
  await expect(applyStoryState({
    ...result,
    schema_version: 1,
    episode_id: "E2",
    input_state: fixture.state,
    changes: result.changes.map(row => ({ ...row, evidence: { ...row.evidence, start: start + 1 } })),
  })).rejects.toThrow("series_story_evidence");
});

it.each([
  ["absent quote", { ...actionEvidence, quote: "甲把门关上。" }],
  ["wrong scene", { ...actionEvidence, scene_id: "window" }],
  ["wrong utterance", { ...utteranceEvidence, utterance_id: "other_line" }],
  ["wrong field", { ...utteranceEvidence, quote: actionEvidence.quote }],
  ["split surrogate at start", { ...utteranceEvidence, quote: "\uDF3F说道" }],
  ["split surrogate at end", { ...utteranceEvidence, quote: "木木\uD83C" }],
] as const)("rejects authored evidence with %s", async (_label, evidence) => {
  const { prepare, requests } = await prepareProposal({ screenplay, requires: [], changes: [{ ...change, evidence }] });
  await expect(prepare()).rejects.toThrow("series_script_evidence_quote");
  expect(requests).toHaveLength(1);
});

it("rejects overlapping repeated quotes in the same declared field", async () => {
  const { prepare } = await prepareProposal({
    screenplay: { ...screenplay, scenes: [{ ...screenplay.scenes[0]!, action: "木木木走进花园。" }] },
    requires: [],
    changes: [{ ...change, evidence: { ...actionEvidence, quote: "木木" } }],
  });
  await expect(prepare()).rejects.toThrow("series_script_evidence_quote");
});

it.each([
  ["screenplay source map", { screenplay: { ...screenplay, source_map: { schema_version: 1, task_id: `task_${"s".repeat(26)}`, id: `res_${"r".repeat(26)}`, digest: "a".repeat(64) } }, requires: [], changes: [] }],
  ["raw canonical offsets", { screenplay, requires: [], changes: [{ ...change, evidence: { ...actionEvidence, start: 5, end: 12 } }] }],
  ["unknown evidence fields", { screenplay, requires: [], changes: [{ ...change, evidence: { ...actionEvidence, extra: true } }] }],
] as const)("rejects %s supplied in the generated proposal", async (_label, response) => {
  const { prepare } = await prepareProposal(response);
  await expect(prepare()).rejects.toMatchObject({ issues: [expect.objectContaining({ code: "unrecognized_keys" })] });
});

it("still enforces canonical screenplay identity when lowering the generated proposal", async () => {
  const { prepare } = await prepareProposal({
    screenplay: { ...screenplay, scenes: [screenplay.scenes[0]!, screenplay.scenes[0]!] },
    requires: [],
    changes: [{ ...change, evidence: actionEvidence }],
  });
  await expect(prepare()).rejects.toThrow("screenplay_identity_conflict");
});
