import {expect,it} from "vitest";
import {compileEpisodeContext,verifyEpisodeContext} from "../src/series/context-pack.js";
import {seriesContextFixture} from "./series-context-fixture.js";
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
