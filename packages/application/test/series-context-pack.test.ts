import {expect,it} from "vitest";
import {compileEpisodeContext,verifyEpisodeContext} from "../src/series/context-pack.js";
import {seriesContextFixture} from "./series-context-fixture.js";
import {createStoryStateSnapshot} from "../src/series/story-state.js";
import {productionValueDigest} from "../src/creation/production-references.js";
it("keeps the actual E2 model body bounded to selected sources and its own predecessor state",async()=>{
 const f=await seriesContextFixture(),pack=await compileEpisodeContext(f.input);expect(pack.max_input_bytes).toBe(32768);expect(new TextEncoder().encode(pack.body).length).toBeLessThanOrEqual(32768);expect(pack.body).toContain("明天");expect(pack.body).not.toContain("车站东门");expect(pack.body).not.toContain("ROOT_TRANSCRIPT_SENTINEL");expect(pack.input_state_digest).toBe(f.state.digest);expect(pack.dependencies.some(row=>row.id==="promise")).toBe(true);await verifyEpisodeContext(pack);
 await expect(verifyEpisodeContext({...pack,body:pack.body+"tampered"})).rejects.toThrow("series_context_digest");
 await expect(compileEpisodeContext({...f.input,selected_source_span_ids:["future_gate"]})).rejects.toThrow("series_context_source_not_allowed");
 await expect(compileEpisodeContext({...f.input,outline:{...f.input.outline,input_state_digest:"f".repeat(64)}})).rejects.toThrow("series_context_state_checkpoint");
});
it("rejects required content that exceeds the real body byte budget instead of trimming it",async()=>{
 const f=await seriesContextFixture();await expect(compileEpisodeContext({...f.input,max_input_bytes:1024,outline:{...f.input.outline,objective:"中文".repeat(1000)}})).rejects.toThrow("series_context_required_bytes");
 for(const max_input_bytes of [1023,65537])await expect(compileEpisodeContext({...f.input,max_input_bytes})).rejects.toThrow();
});
it("does not append unselected global premise text to the actual episode body",async()=>{
 const f=await seriesContextFixture(),pack=await compileEpisodeContext({...f.input,bible:{...f.input.bible,premise:"ROOT_TRANSCRIPT_SENTINEL：未来终点是车站东门。"}});expect(pack.body).not.toContain("ROOT_TRANSCRIPT_SENTINEL");expect(pack.body).not.toContain("车站东门");
});

it("advertises strict authored evidence and asks the model to dramatize expected changes", async () => {
  const fixture = await seriesContextFixture();
  const pack = await compileEpisodeContext(fixture.input);
  const { output_schema, request } = JSON.parse(pack.body);
  const advertisedSchema = JSON.stringify(output_schema);
  expect(output_schema.additionalProperties).toBe(false);
  expect(output_schema.properties.screenplay.additionalProperties).toBe(false);
  for (const field of ["source_map", "start", "end"]) {
    expect(advertisedSchema).not.toContain(`"${field}":`);
  }
  expect(advertisedSchema).toContain('"quote":');
  expect(advertisedSchema).toContain('"utterance_id":');
  expect(request).toContain("Write the screenplay first");
  expect(request).toContain("Dramatize each expected state change explicitly");
  expect(request).toContain("verbatim quote that occurs exactly once");
});

it("guides the screenplay model with admitted cast and dialogue slots", async () => {
  const { input } = await seriesContextFixture();
  const script_slots = {
    role_ids: ["A", "B"],
    utterances: [{ utterance_id: "line_B", role_id: "B" }, { utterance_id: "line_A" }],
  };
  const expected_changes = [{ kind: "fact" as const, fact_id: "day", value: { status: "known" as const, value: "九点" } }];
  const pack = await compileEpisodeContext({ ...input, script_slots, outline: { ...input.outline, expected_changes } });
  const body = JSON.parse(pack.body);
  const { roles, scenes } = body.output_schema.properties.screenplay.properties;
  expect(roles).toMatchObject({ minItems: 2, maxItems: 2, items: { properties: { role_id: { enum: ["A", "B"] } } } });
  expect(scenes).toMatchObject({ minItems: 1, maxItems: 128 });
  const utterances = scenes.items.properties.utterances;
  expect(utterances.minItems).toBeUndefined();
  expect(utterances).toMatchObject({ maxItems: 2, items: { properties: {
    role_id: { enum: ["A", "B"] },
    utterance_id: { enum: ["line_B", "line_A"] },
  } } });
  expect(body.script_slots).toEqual(script_slots);
  expect(body.request).toContain("exactly one role row per allowed role ID");
  expect(body.request).toContain("exactly one utterance for each listed slot");
  expect(body.request).toContain("listed order across scenes");
  expect(body.request).toContain("assigned role_id");
  expect(body.request).toContain("exactly the transitions listed in expected_changes");
  expect(body.request).toContain("before values from input_state");
  expect(body.request).toContain("verbatim quote that occurs exactly once");
  await verifyEpisodeContext(pack);
});

it("keeps action scenes available when no utterance or change is requested", async () => {
  const { input } = await seriesContextFixture();
  const pack = await compileEpisodeContext({ ...input, script_slots: { role_ids: ["A"], utterances: [] } });
  const body = JSON.parse(pack.body);
  const { roles, scenes } = body.output_schema.properties.screenplay.properties;
  expect(roles).toMatchObject({ minItems: 1, maxItems: 1 });
  expect(scenes.items.properties.utterances.maxItems).toBe(0);
  expect(scenes.items.properties.utterances.items.properties.utterance_id.enum).toBeUndefined();
  expect(body.request).toContain("empty utterance arrays");
  expect(body.request).toContain("If expected_changes is empty, return changes as []");
});

it("retains the generic proposal when script slots are absent", async () => {
  const { input } = await seriesContextFixture();
  const body = JSON.parse((await compileEpisodeContext(input)).body);
  const { roles, scenes } = body.output_schema.properties.screenplay.properties;
  expect(body.script_slots).toBeUndefined();
  expect(roles.minItems).toBeUndefined();
  expect(roles.maxItems).toBe(64);
  expect(roles.items.properties.role_id.enum).toBeUndefined();
  expect(scenes.items.properties.utterances.maxItems).toBe(256);
  expect(body.request).not.toContain("script_slots");
});


it("projects only expected prior values from the original state for bound scripts", async () => {
  const { input } = await seriesContextFixture();
  const unknown = { status: "unknown" as const };
  const known = (value: string | boolean) => ({ status: "known" as const, value });
  const input_state = await createStoryStateSnapshot({
    ...input.input_state.content,
    facts: [
      { fact_id: "day", value: known("明天") },
      { fact_id: "entry", value: unknown },
      { fact_id: "gate", value: known("PRIVATE_HIDDEN_TARGET") },
    ],
  });
  const pack = await compileEpisodeContext({
    ...input,
    script_slots: { role_ids: ["A", "B"], utterances: [] },
    input_state,
    outline: {
      ...input.outline,
      input_state_digest: input_state.digest,
      expected_changes: [
        { kind: "fact", fact_id: "entry", value: known(true) },
        { kind: "fact", fact_id: "absent", value: known(true) },
        { kind: "knowledge", entity_id: "A", fact_id: "day", value: known("明天") },
        { kind: "knowledge", entity_id: "B", fact_id: "day", value: known("明天") },
        { kind: "audience", fact_id: "day", revealed: true },
      ],
    },
  });
  const body = JSON.parse(pack.body);
  expect(body.input_state.expected_change_before).toEqual([
    { kind: "fact", fact_id: "entry", before: unknown },
    { kind: "fact", fact_id: "absent", before: null },
    { kind: "knowledge", entity_id: "A", fact_id: "day", before: known("明天") },
    { kind: "knowledge", entity_id: "B", fact_id: "day", before: unknown },
    { kind: "audience", fact_id: "day", before: false },
  ]);
  expect(pack.body).not.toContain("PRIVATE_HIDDEN_TARGET");
  expect(pack.dependencies.find(row => row.kind === "state")?.digest).toBe(await productionValueDigest(body.input_state));
});

it("keeps all ordered slots when duplicating their enum would exceed the input budget", async () => {
  const { input } = await seriesContextFixture();
  const script_slots = {
    role_ids: ["A"],
    utterances: Array.from({ length: 256 }, (_, index) => ({
      utterance_id: `line_${String(index).padStart(3, "0")}_${"x".repeat(119)}`,
      role_id: "A",
    })),
  };
  const pack = await compileEpisodeContext({ ...input, script_slots, max_input_bytes: 65_536 });
  const body = JSON.parse(pack.body);
  const { roles, scenes } = body.output_schema.properties.screenplay.properties;
  expect(body.script_slots).toEqual(script_slots);
  expect(roles).toMatchObject({ minItems: 1, maxItems: 1 });
  expect(scenes.items.properties.utterances.items.properties.utterance_id.enum).toBeUndefined();
  expect(body.request).toContain("listed order across scenes");
  expect(body.request).toContain("assigned role_id");
  expect(new TextEncoder().encode(pack.body).byteLength).toBeLessThanOrEqual(65_536);
  await verifyEpisodeContext(pack);
});
