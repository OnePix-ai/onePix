import {assetPreparationPlanSchema} from "@onepix/domain";
import { parseAgentExecutionRequest, projectAgentExecutionCapabilities, projectEpisodePlans } from "@onepix/agent-planning";
import { describe, expect, test } from "vitest";

import {productionAuthoringFixture} from "../../application/test/production-authoring-fixture.js";
import {assetWorkFixture} from "../../domain/test/production-work-fixture.js";
import {digest} from "../../application/test/production-snapshot-fixture.js";
import { createAgentCreationReviewedDataset } from "./fixtures/agent-creation-cases.js";

test("projects original sound and independent assembly plans for UI and CLI without dispatch",()=>{
 const raw=productionAuthoringFixture();
 Object.assign(raw.video,{audio_mode:"native"});
 raw.shots.forEach(shot=>Object.assign(shot,{duration_frames:90}));
 const request=parseAgentExecutionRequest({kind:"short-drama",input:raw});
 expect(projectAgentExecutionCapabilities(request).some(item=>item.purpose==="speech")).toBe(false);
 expect(projectEpisodePlans(request)).toMatchObject([{frames:270,sources:3,audio_inputs:3,speech_calls:0,
   video:[{start_frame:0,end_frame:270}],seams:[{frame:90},{frame:180}]}]);
 if(request.kind!=="short-drama")throw Error("expected drama");
 const recipe=request.input;
 const plans=projectEpisodePlans({kind:"series-production",input:{episodes:[
   {episode_id:"A",recipe:{...recipe,shots:recipe.shots.map(shot=>({...shot,duration_frames:2500}))}},
   {episode_id:"B",recipe}
 ]}} as unknown as typeof request);
 expect(plans.map(p=>[p.episode_id,p.video.length])).toEqual([["A",2],["B",1]]);
});

const exactSelection = {
  model_id: "fixture-model",
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "fixture-provider",
} as const;

const fixedExpectations = {
  "asset-preparation":[["visual","image"]],
  "short-drama":[["visual","image"],["visual","image"],["video","video"],["speech","speech"],["speech","speech"]],
  "action-transfer": [["video", "video"]],
  "asset-based": [["analysis", "vision"], ["text", "text"], ["speech", "speech"]],
  batch: [["text", "text"], ["speech", "speech"], ["visual", "image"]],
  "digital-human": [["text", "text"], ["speech", "speech"], ["video", "video"]],
  "image-to-video": [["video", "video"]],
  standard: [["text", "text"], ["speech", "speech"], ["visual", "image"]],
} as const;

describe("Agent execution capability projection", () => {
  test("projects purpose, exact selection, and candidate capabilities for all nine kinds", async () => {
    const dataset = await createAgentCreationReviewedDataset();
    const drama=productionAuthoringFixture();drama.asset_preparation.image.selection={...exactSelection};drama.storyboard.selection={...exactSelection};drama.video.selection={...exactSelection};drama.characters.forEach(character=>{character.voice!.selection={...exactSelection};});
    const asset=assetWorkFixture(),assetPlan=assetPreparationPlanSchema.parse(asset.preparation);assetPlan.assets[0]!.nodes=assetPlan.assets[0]!.recipe.required_views.map(angle=>({id:`view_${angle}`,kind:"generate",angle,depends_on:[]}));
    const executions = [
      parseAgentExecutionRequest({kind:"short-drama",input:drama}),
      parseAgentExecutionRequest({kind:"asset-preparation",input:{schema_version:1,work:{id:asset.id,revision:0,digest:digest(asset)},plan:assetPlan,width:1024,height:1024,projection:"orthographic",framing:"full-subject",image:{selection:exactSelection,route_id:"fixture"}}}),
      ...dataset.valid_cases.map(({ expected_execution_request: execution }) => execution),
      parseAgentExecutionRequest({
        input: {
          audio: {
            digest: "9".repeat(64),
            id: "res_00000000000000000000000009",
            schema_version: 1,
            task_id: "task_agent_plan",
          },
          language_hints: ["en"],
          schema_version: 1,
          selection: exactSelection,
        },
        kind: "audio-transcription",
      }),
    ];
    const expected = {
      ...fixedExpectations,
      "audio-transcription": [["transcription", "transcription"]],
    } as const;

    expect(executions.map((execution) => [
      execution.kind,
      projectAgentExecutionCapabilities(execution),
    ])).toEqual(executions.map((execution) => [
      execution.kind,
      expected[execution.kind as keyof typeof expected].map(([purpose, ...candidateCapabilities]) => ({
        candidate_capabilities: candidateCapabilities,
        purpose,
        selection: exactSelection,
      })),
    ]));
  });

  test("includes provider animation and product presenter selections", async () => {
    const dataset = await createAgentCreationReviewedDataset();
    const asset = dataset.valid_cases.find(({ expected_execution_request }) =>
      expected_execution_request.kind === "asset-based"
    )?.expected_execution_request;
    const digitalHuman = dataset.valid_cases.find(({ expected_execution_request }) =>
      expected_execution_request.kind === "digital-human"
    )?.expected_execution_request;
    if (asset?.kind !== "asset-based" || digitalHuman?.kind !== "digital-human") {
      throw new Error("Missing reviewed specialized execution fixtures");
    }

    const providerAsset = parseAgentExecutionRequest({
      ...asset,
      input: {
        ...asset.input,
        animation: { mode: "provider", parameters: {}, selection: exactSelection },
      },
    });
    const productPresenter = parseAgentExecutionRequest({
      ...digitalHuman,
      input: {
        ...digitalHuman.input,
        mode: "product",
        presenter: { parameters: {}, selection: exactSelection },
        product: {
          ...digitalHuman.input.character,
          digest: "8".repeat(64),
          id: "res_00000000000000000000000008",
        },
        product_name: "Reviewed product",
      },
    });

    expect(projectAgentExecutionCapabilities(providerAsset).at(-1)).toEqual({
      candidate_capabilities: ["video"],
      purpose: "animation",
      selection: exactSelection,
    });
    expect(projectAgentExecutionCapabilities(productPresenter).at(-1)).toEqual({
      candidate_capabilities: ["image"],
      purpose: "presenter",
      selection: exactSelection,
    });
  });
});

test("projects independent animation pins without inventing a source for unresolved native shots", async () => {
  const dataset = await createAgentCreationReviewedDataset();
  const asset = dataset.valid_cases.find(value => value.expected_execution_request.kind === "asset-based")!.expected_execution_request;
  if (asset.kind !== "asset-based") throw Error("asset fixture missing");
  const selected = { ...exactSelection, model_id: "exact-shot-animation" };
  const execution = parseAgentExecutionRequest({ ...asset, input: { ...asset.input, animation: { mode: "none" }, authoring: { schema_version: 1, narration: true, visual_kind: "video", shots: [
    { id: "still", visual_kind: "image", source: asset.input.assets[0]!.resource },
    { id: "native", visual_kind: "video" },
    { id: "animated", visual_kind: "video", source: asset.input.assets[0]!.resource, animation: { mode: "provider", selection: selected } },
  ] } } });
  expect(projectAgentExecutionCapabilities(execution).filter(value => value.purpose === "animation")).toEqual([{ candidate_capabilities: ["video"], purpose: "animation", selection: selected }]);
});


test.each(["standard", "batch"] as const)("projects existing source_work without an unrelated provider for %s", async kind => {
  const dataset = await createAgentCreationReviewedDataset();
  const original = dataset.valid_cases.find(row => row.expected_execution_request.kind === kind)!.expected_execution_request;
  if (original.kind !== "standard" && original.kind !== "batch") throw Error("required reviewed execution missing");
  const configure = (visual: unknown, generated = false) => {
    const input = original.kind === "standard" ? original.input : original.input.configuration;
    const current = { ...input, speech: null, visual, authoring: { schema_version: 1, narration: false, visual_kind: "image", shots: [
      { id: "reused", visual_kind: "image", source_work: { id: "original_image", revision: 3 } },
      ...(generated ? [{ id: "generated", visual_kind: "image" }] : []),
    ] } };
    return parseAgentExecutionRequest(original.kind === "standard" ? { kind, input: current } : { ...original, input: { ...original.input, configuration: current } });
  };
  for (const visual of original.kind === "standard" ? [{ mode: "none" }, exactSelection] : [exactSelection]) {
    expect(projectAgentExecutionCapabilities(configure(visual)).map(row => row.purpose)).toEqual(["text"]);
  }
  expect(projectAgentExecutionCapabilities(configure(exactSelection, true)).map(row => row.purpose)).toEqual(["text", "visual"]);
  if (original.kind === "standard") expect(() => projectAgentExecutionCapabilities(configure({ mode: "none" }, true))).toThrow("Generated shot requires original capability selection");
  else expect(() => configure({ mode: "none" }, true)).toThrow();
});
