import {
  agentPlanCandidateV2Schema,
  agentPlanRequestV2Schema,
} from "@onepix/agent-contracts";
import {
  DeterministicAgentExecutionRequestNormalizer,
  PlanValidator,
} from "@onepix/agent-planning";
import {
  createOnePixAgentsModelProvider,
  OpenAiAgentsPlanningAdapter,
} from "@onepix/agent-runtime";
import { templateBundleRefSchema } from "@onepix/domain";
import type {
  TextGenerationPort,
  TextGenerationRequest,
  TextGenerationResult,
} from "@onepix/model-ports";
import { describe, expect, test } from "vitest";

import { createAgentCreationReviewedDataset } from "../../../../packages/agent-planning/test/fixtures/agent-creation-cases.js";
import {
  desktopAgentPlanningExecutionSchemas,
} from "../../src/utility/agent/planning-schemas.js";

const REPORTED_GOAL =
  "根据苏轼的《赤壁赋》，给我生成一段视频，表达其中最著名核心的部分句子的意境。";
const DEFAULT_TEMPLATE = templateBundleRefSchema.parse({
  digest: "d".repeat(64),
  id: "onepix.1080x1920.image-default",
  version: "1.0.0",
});
const EXECUTION_SELECTION = {
  model_id: "fixture-model",
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "fixture-provider",
} as const;

class CapturingTextGenerationPort implements TextGenerationPort {
  readonly calls: TextGenerationRequest[] = [];

  constructor(private readonly result: TextGenerationResult) {}

  async generate(
    request: TextGenerationRequest,
    _signal: AbortSignal,
  ): Promise<TextGenerationResult> {
    this.calls.push(request);
    return this.result;
  }
}

describe("Desktop Agent planning production bridge", () => {
  test("normalizes the reported fresh Standard request through the real Runner", async () => {
    const dataset = await createAgentCreationReviewedDataset();
    const reviewed = dataset.valid_cases.find((entry) => entry.id === "standard-valid")!;
    const request = agentPlanRequestV2Schema.parse({
      ...reviewed.request,
      goal: REPORTED_GOAL,
    });
    expect(request.constraints).not.toHaveProperty("task_creation_defaults");

    const candidate = agentPlanCandidateV2Schema.parse({
      ...reviewed.candidate,
      execution_request: {
        input: {
          mode: "generate",
          schema_version: 2,
          speech: {
            mode: "direct",
            selection: EXECUTION_SELECTION,
          },
          text: REPORTED_GOAL,
          text_selection: EXECUTION_SELECTION,
          visual: EXECUTION_SELECTION,
        },
        kind: "standard",
      },
    });
    const textPort = new CapturingTextGenerationPort({
      adapter: { id: "fixture-text", version: "1.0.0" },
      diagnostics: [],
      response: candidate,
      response_format: "json",
      usage: { input_tokens: 20, output_tokens: 10, total_tokens: 30 },
    });
    const modelProvider = createOnePixAgentsModelProvider({
      max_output_tokens: 4_096,
      model_id: EXECUTION_SELECTION.model_id,
      profile_id: EXECUTION_SELECTION.profile_id,
      provider_id: EXECUTION_SELECTION.provider_id,
      text_generation: textPort,
    });
    const adapter = new OpenAiAgentsPlanningAdapter({
      execution_request_schemas: desktopAgentPlanningExecutionSchemas,
      model_id: EXECUTION_SELECTION.model_id,
      model_provider: modelProvider,
      prompt_version: "1.0.0",
    });
    const normalizer = new DeterministicAgentExecutionRequestNormalizer({
      async resolveDefaultTemplate() {
        return DEFAULT_TEMPLATE;
      },
    });
    const validation = {
      context: reviewed.context,
      expected_model_digest: reviewed.candidate.model_digest,
      request,
    };

    const result = await adapter.plan(request, reviewed.context, {
      signal: new AbortController().signal,
    });
    if (result.status !== "candidate") {
      throw new Error("expected candidate result");
    }
    const normalized = await normalizer.normalize(result.candidate, validation);
    const validated = await new PlanValidator().validate(normalized, validation);

    expect(textPort.calls).toHaveLength(1);
    expect(textPort.calls[0]!.prompt).toContain("\"n_scenes\"");
    expect(validated.execution_request.kind).toBe("standard");
    expect(validated.execution_request.input).toMatchObject({
      execution: { runninghub_concurrency: 1 },
      n_scenes: 5,
      narration_max_words: 20,
      narration_min_words: 5,
      speech: {
        reference_audio: null,
        speed: 1.2,
        voice_id: "zh-CN-YunjianNeural",
      },
      template: DEFAULT_TEMPLATE,
      video_fps: 30,
      visual: {
        max_prompt_words: 60,
        min_prompt_words: 30,
      },
    });
  });
});
