import {expect,it} from "vitest";
import {parseAgentExecutionRequest,agentExecutionRequestInputJsonSchema} from "../src/execution-request.js";
import {projectAgentExecutionCapabilities} from "../src/execution-capability-projection.js";
import {seriesProductionFixture} from "../../application/test/series-production-fixture.js";
it("exposes the strict original series pipeline with all consumed shared and episode model selections",async()=>{
 const f=await seriesProductionFixture(),request=parseAgentExecutionRequest({kind:"series-production",input:f.input});expect(request.kind).toBe("series-production");const capabilities=projectAgentExecutionCapabilities(request);expect(capabilities.some(row=>row.purpose==="text")).toBe(true);expect(capabilities.some(row=>row.purpose==="visual")).toBe(true);expect(capabilities.some(row=>row.purpose==="speech")).toBe(true);expect(capabilities.some(row=>row.purpose==="video")).toBe(true);expect(JSON.stringify(agentExecutionRequestInputJsonSchema)).toContain('"series-production"');
 expect(()=>parseAgentExecutionRequest({kind:"series-production",input:{...f.input,requested_episode_ids:["E4"]}})).toThrow();expect(()=>parseAgentExecutionRequest({kind:"series-production",input:{...f.input,grant:{unlimited:true}}})).toThrow();expect(()=>parseAgentExecutionRequest({kind:"series-production",input:{...f.input,requested_episode_ids:[]}})).toThrow();
});
it("keeps original selected episode dependencies and rejects reverse, duplicate or unselected edges",async()=>{
 const {seriesProductionInputSchema}=await import("@onepix/application"),f=await seriesProductionFixture(),dependency={from:"E1",to:"E2",kind:"quality"};
 expect(seriesProductionInputSchema.parse({...f.input,dependencies:[dependency]}).dependencies).toEqual([dependency]);
 for(const dependencies of [[dependency,dependency],[{...dependency,from:"E2",to:"E1"}],[{...dependency,to:"E4"}]])expect(seriesProductionInputSchema.safeParse({...f.input,dependencies}).success).toBe(false);
});
it("rejects unrequested future script preparation before any model call",async()=>{const {seriesProductionInputSchema}=await import("@onepix/application"),f=await seriesProductionFixture();expect(seriesProductionInputSchema.safeParse({...f.input,requested_episode_ids:["E2"],episodes:f.input.episodes.filter(row=>row.episode_id==="E2")}).success).toBe(false);const selected={...f.input,requested_episode_ids:["E2"],episodes:f.input.episodes.filter(row=>row.episode_id==="E2"),scripts:f.input.scripts.filter(row=>row.context.outline.episode_id==="E2")};expect(seriesProductionInputSchema.safeParse(selected).success).toBe(true);});

it("preserves requested audio cues in an executable plan even when a cue still needs a source", async () => {
 const {input} = await seriesProductionFixture();
 const episode = input.episodes[0]!;
 const music = {id:"race_theme",role:"music",description:"Tense, playful theme",start_frame:0,duration_frames:60,gain:0.35,fade_out_frames:10,source:{id:"selected_wav",revision:2}};
 const effect = {id:"start_signal",role:"effect",description:"Off-screen starting signal",start_frame:12,duration_frames:8};
 const request = parseAgentExecutionRequest({kind:"series-production",input:{...input,episodes:[{...episode,audio_cues:[music,effect]},...input.episodes.slice(1)]}});
 expect(request.kind === "series-production" && request.input.episodes[0]?.audio_cues).toEqual([music,effect]);
 expect(JSON.stringify(agentExecutionRequestInputJsonSchema)).toContain('"audio_cues"');
});

it("reports malformed audio timing on the specific series cue without weakening the rest of the plan schema", async () => {
 const {seriesProductionInputSchema} = await import("@onepix/application");
 const {input} = await seriesProductionFixture();
 const episode = input.episodes[0]!;
 const cue = {id:"theme",role:"music",description:"Theme",start_frame:0,duration_frames:14};
 const parse = (audio_cues:unknown[]) => seriesProductionInputSchema.safeParse({...input,episodes:[{...episode,audio_cues},...input.episodes.slice(1)]});
 for (const [audio_cues, field] of [
  [[{...cue,start_frame:episode.recipe.output.duration_frames}],"duration_frames"],
  [[{...cue,fade_in_frames:10,fade_out_frames:5}],"fade_out_frames"],
  [[{...cue,id:"a".repeat(116)}],"id"],
  [[cue,cue],"id"],
  [[{...cue,source:{id:"asset",revision:0,path:"/outside/audio.wav"}}],"source"],
 ] as const) {
  const result = parse([...audio_cues]);
  expect(result.success).toBe(false);
  expect(!result.success && result.error.issues[0]?.path).toEqual(["episodes",0,"audio_cues",audio_cues.length-1,field]);
 }
});

it("validates export cadence against the composition limit without changing the series timebase", async () => {
 const {seriesProductionInputSchema} = await import("@onepix/application");
 const {input} = await seriesProductionFixture(["E1"]);
 const episode = input.episodes[0]!;
 episode.delivery_fps = {numerator:60000,denominator:1001};
 const request = parseAgentExecutionRequest({kind:"series-production",input});
 expect(request.kind === "series-production" && request.input.episodes[0]).toMatchObject({
  delivery_fps:episode.delivery_fps,recipe:{output:{fps:episode.recipe.output.fps}},
 });
 episode.recipe.output = {...episode.recipe.output,fps:{numerator:30,denominator:1},duration_frames:3600};
 for(const shot of episode.recipe.shots.slice(0,2)){
  shot.duration_policy="locked";
  shot.duration_frames=2000;
 }
 // The 4,001-frame minimum now fits a multi-pass episode.
 expect(seriesProductionInputSchema.safeParse(input).success).toBe(true);
 for (const [delivery_fps, durations] of [
  // Rounding 9,000 authored frames up to a complete delivery frame exceeds 300 s.
  [{ numerator: 60000, denominator: 1001 }, [3000, 3000, 2999]],
  // 4,500 authored frames deliver exactly 18,000 frames at 120 fps.
  [{ numerator: 120, denominator: 1 }, [1500, 1500, 1500]],
 ] as const) {
  episode.delivery_fps = delivery_fps;
  episode.recipe.output.duration_frames = durations[0] + durations[1] + durations[2];
  for (const [i, shot] of episode.recipe.shots.entries()) {
   shot.duration_policy = "locked";
   shot.duration_frames = durations[i]!;
  }
  const accepted = seriesProductionInputSchema.parse(input);
  expect(accepted.episodes[0]?.recipe.output.fps).toEqual({ numerator: 30, denominator: 1 });
  expect(accepted.episodes[0]?.delivery_fps).toEqual(delivery_fps);
  episode.recipe.shots[2]!.duration_frames = durations[2] + 1;
  episode.recipe.output.duration_frames++;
  const invalid = seriesProductionInputSchema.safeParse(input);
  expect(invalid.success).toBe(false);
  expect(!invalid.success && invalid.error.issues).toEqual([
   expect.objectContaining({ path: ["episodes", 0, "delivery_fps"], message: "series_episode_delivery_clock_capacity" }),
  ]);
 }
});
