import {
  createActionTransferInput,
  audioTranscriptionInputSchema,
  createAssetBasedInput,
  createDigitalHumanInput,
  createImageToVideoInput,
  createStandardInput,
  defaultProductionPhasePolicy,
  canonicalCreationValue,
} from "@onepix/application";
import { desktopBatchCreateInputSchema } from "@onepix/contracts/batch";
import { resourceRefSchema, templateBundleRefSchema } from "@onepix/domain";
import {
  agentExecutionRequestSchema,
  parseAgentExecutionRequest,
} from "@onepix/agent-planning";
import { describe, expect, test } from "vitest";

const taskId = "task_agent_plan";
const selection = {
  model_id: "fixture-model",
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "fixture-provider",
} as const;
const template = templateBundleRefSchema.parse({
  digest: "f".repeat(64),
  id: "onepix.1080x1920.agent-fixture",
  version: "1.0.0",
});

function resource(index: number) {
  return resourceRefSchema.parse({
    digest: index.toString(16).padStart(64, "0"),
    id: `res_${index.toString(36).padStart(26, "0")}`,
    schema_version: 1,
    task_id: taskId,
  });
}

const standardInput = createStandardInput({
  mode: "fixed",
  schema_version: 2,
  speech: { mode: "direct", selection, speed: 1, voice_id: "fixture-voice" },
  text: "Create a concise product launch video.",
  text_selection: selection,
  visual: selection,
}, { defaultTemplate: template });

const assetBasedInput = createAssetBasedInput({
  analysis_selection: selection,
  assets: [{ display_name: "product.png", kind: "image", resource: resource(1) }],
  schema_version: 2,
  speech: { mode: "direct", selection, speed: 1, voice_id: "fixture-voice" },
  text_selection: selection,
}, {
  defaultTemplate: template,
});

const digitalHumanInput = createDigitalHumanInput({
  character: resource(2),
  mode: "custom",
  schema_version: 2,
  script: "Introduce the approved product in one sentence.",
  speech: { mode: "direct", selection, speed: 1, voice_id: "fixture-voice" },
  text_selection: selection,
  video: { selection },
});

const imageToVideoInput = createImageToVideoInput({
  images: [resource(3)],
  prompt: "Use a slow camera push-in.",
  schema_version: 2,
  selection,
});

const actionTransferInput = createActionTransferInput({
  character_image: resource(4),
  prompt: "Match the reference movement.",
  reference_video: resource(5),
  schema_version: 2,
  selection,
});

const transcriptionInput = audioTranscriptionInputSchema.parse({
  audio: resource(6),
  language_hints: ["zh", "en"],
  prompt: "onePix，一素",
  schema_version: 1,
  selection,
});

const batchInput = desktopBatchCreateInputSchema.parse({
  configuration: {
    n_scenes: 3,
    speech: { mode: "direct", selection, speed: 1, voice_id: "fixture-voice" },
    text_selection: selection,
    visual: selection,
  },
  schema_version: 2,
  title_prefix: "Launch",
  topics: ["First feature", "Second feature"],
});

const validRequests = [
  { input: standardInput, kind: "standard" },
  { input: assetBasedInput, kind: "asset-based" },
  { input: digitalHumanInput, kind: "digital-human" },
  { input: imageToVideoInput, kind: "image-to-video" },
  { input: actionTransferInput, kind: "action-transfer" },
  { input: transcriptionInput, kind: "audio-transcription" },
  { input: batchInput, kind: "batch" },
] as const;

describe("Agent deterministic execution request", () => {
  test.each(validRequests)("parses one normalized $kind request", (request) => {
    expect(parseAgentExecutionRequest(request)).toEqual(request);
    expect(agentExecutionRequestSchema.parse(request)).toEqual(request);
  });

  test.each([
    { kind: "standard", input: standardInput },
    { kind: "asset-based", input: assetBasedInput },
  ] as const)("pins a missing $kind production phase before retaining the Agent execution request", ({ kind, input }) => {
    const { production_phase: _policy, ...withoutPolicy } = input;
    const raw = { kind, input: withoutPolicy };
    const parsed = parseAgentExecutionRequest(raw);

    expect(parsed.input).toHaveProperty("production_phase", defaultProductionPhasePolicy());
    expect(parsed).toEqual({ kind, input });
    expect(canonicalCreationValue(parseAgentExecutionRequest(JSON.parse(JSON.stringify(parsed))))).toBe(canonicalCreationValue(parsed));
    expect(raw.input).not.toHaveProperty("production_phase");
  });

  test("rejects unregistered execution modes and multiple-request bags", () => {
    expect(() => parseAgentExecutionRequest({ input: {}, kind: "shell" })).toThrow();
    expect(() => parseAgentExecutionRequest({ requests: validRequests })).toThrow();
  });

  test("rejects unknown wrapper and normalized input fields", () => {
    expect(() => parseAgentExecutionRequest({
      ...validRequests[0],
      args: [],
    })).toThrow();
    expect(() => parseAgentExecutionRequest({
      input: { ...standardInput, output_path: "/tmp/output.mp4" },
      kind: "standard",
    })).toThrow();
    expect(() => parseAgentExecutionRequest({
      input: { ...batchInput, api_key: "secret-value" },
      kind: "batch",
    })).toThrow();
  });

  test("snapshots the request without invoking accessors", () => {
    let getterCalls = 0;
    const request = {};
    Object.defineProperty(request, "kind", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return "standard";
      },
    });
    Object.defineProperty(request, "input", {
      enumerable: true,
      value: standardInput,
    });

    expect(() => parseAgentExecutionRequest(request)).toThrow();
    expect(getterCalls).toBe(0);
  });
});
