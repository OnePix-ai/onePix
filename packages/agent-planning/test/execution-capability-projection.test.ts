import { parseAgentExecutionRequest, projectAgentExecutionCapabilities } from "@onepix/agent-planning";
import { describe, expect, test } from "vitest";

import { createAgentCreationReviewedDataset } from "./fixtures/agent-creation-cases.js";

const exactSelection = {
  model_id: "fixture-model",
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "fixture-provider",
} as const;

const fixedExpectations = {
  "action-transfer": [["video", "video"]],
  "asset-based": [["analysis", "vision"], ["text", "text"], ["speech", "speech"]],
  batch: [["text", "text"], ["speech", "speech"], ["visual", "image", "video"]],
  "digital-human": [["text", "text"], ["speech", "speech"], ["video", "video"]],
  "image-to-video": [["video", "video"]],
  standard: [["text", "text"], ["speech", "speech"], ["visual", "image", "video"]],
} as const;

describe("Agent execution capability projection", () => {
  test("projects purpose, exact selection, and candidate capabilities for all seven kinds", async () => {
    const dataset = await createAgentCreationReviewedDataset();
    const executions = [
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
      expected[execution.kind].map(([purpose, ...candidateCapabilities]) => ({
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
