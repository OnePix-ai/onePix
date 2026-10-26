import { createDigitalHumanInput } from "@onepix/application";
import { resourceRefSchema } from "@onepix/domain";
import {
  createDigitalHumanIntendedArtifacts,
  digitalHumanPlanningStateFailure,
  digitalHumanProductScriptPrompt,
  resolveDigitalHumanScript,
  setupDigitalHumanEnvironment,
  type ProductScriptRequest,
} from "@onepix/pipelines";
import { describe, expect, it, vi } from "vitest";

const TASK_ID = "task_digital_human_product_entry";
const TEXT_SELECTION = {
  model_id: "text-model",
  profile_id: "provider_profile_01j00000000000000000000001",
  provider_id: "fixture",
} as const;
const SPEECH_SELECTION = {
  model_id: "speech-model",
  profile_id: "provider_profile_01j00000000000000000000002",
  provider_id: "fixture",
} as const;
const VIDEO_SELECTION = {
  model_id: "wan2.7-r2v-2026-06-12",
  profile_id: "provider_profile_01j00000000000000000000003",
  provider_id: "dashscope",
} as const;

function resource(index: number, taskId = TASK_ID) {
  return resourceRefSchema.parse({
    digest: index.toString(16).padStart(64, "0"),
    id: `res_${index.toString(36).padStart(26, "0")}`,
    schema_version: 1,
    task_id: taskId,
  });
}

it("rejects an incompatible talking-video selection before workspace or paid preparation", async () => {
  const failure = { code: "CONFIG_MISSING", message: "Audio-driven video is unavailable", retryable: false };
  const prepare = vi.fn();
  const validateVideo = vi.fn(async () => { throw failure; });
  await expect(setupDigitalHumanEnvironment(initial(input({ mode: "product" })), {
    capabilities: { validateVideo }, workspace: { prepare },
  }, new AbortController().signal, { taskId: TASK_ID })).rejects.toBe(failure);
  expect(validateVideo).toHaveBeenCalledWith(VIDEO_SELECTION, expect.any(AbortSignal));
  expect(prepare).not.toHaveBeenCalled();
});

function input(options: {
  mode?: "custom" | "product";
  productName?: string;
  script?: string;
} = {}) {
  const mode = options.mode ?? "custom";
  return createDigitalHumanInput(mode === "custom" ? {
    character: resource(1),
    mode,
    schema_version: 2,
    script: options.script ?? "Exact custom narration.",
    speech: { mode: "direct", selection: SPEECH_SELECTION },
    text_selection: TEXT_SELECTION,
    video: { selection: VIDEO_SELECTION },
  } : {
    character: resource(1),
    mode,
    presenter: {
      selection: {
        model_id: "wan2.7-image",
        profile_id: "provider_profile_01j00000000000000000000004",
        provider_id: "dashscope",
      },
    },
    product: resource(2),
    product_name: options.productName ?? "OnePix Camera",
    schema_version: 2,
    speech: { mode: "direct", selection: SPEECH_SELECTION },
    text_selection: TEXT_SELECTION,
    video: { selection: VIDEO_SELECTION },
    ...(options.script === undefined ? {} : { script: options.script }),
  });
}

function initial(inputValue = input()) {
  return {
    final_probe: null,
    input: inputValue,
    intended: null,
    narration: null,
    presenter: null,
    progress: { completed_work: 0, total_work: 100 },
    provider_snapshot: null,
    resolved_script: null,
    schema_version: 1 as const,
    task_id: TASK_ID,
    video: null,
    warnings: [],
    workspace_path: `workspaces/${TASK_ID}`,
  };
}

function setup(inputValue = input()) {
  return {
    ...initial(inputValue),
    intended: createDigitalHumanIntendedArtifacts(TASK_ID),
    progress: { completed_work: 10, total_work: 100 },
  };
}

describe("Digital Human setup", () => {
  it("prepares one task workspace and records frozen deterministic outputs", async () => {
    const prepare = vi.fn(async () => undefined);
    const result = await setupDigitalHumanEnvironment(
      initial(),
      { capabilities: { validateVideo: async () => {} }, workspace: { prepare } },
      new AbortController().signal,
      { taskId: TASK_ID },
    );

    expect(prepare).toHaveBeenCalledOnce();
    expect(prepare).toHaveBeenCalledWith(TASK_ID, expect.any(AbortSignal));
    expect(result).toEqual(setup());
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.intended?.video)).toBe(true);
  });

  it("rejects foreign resources and cancellation before workspace effects", async () => {
    const prepare = vi.fn(async () => undefined);
    const foreign = {
      ...initial(),
      input: {
        ...input(),
        character: resource(9, "task_foreign"),
      },
    };
    await expect(setupDigitalHumanEnvironment(
      foreign,
      { capabilities: { validateVideo: async () => {} }, workspace: { prepare } },
      new AbortController().signal,
      { taskId: TASK_ID },
    )).rejects.toEqual(digitalHumanPlanningStateFailure);

    const controller = new AbortController();
    controller.abort();
    await expect(setupDigitalHumanEnvironment(
      initial(),
      { capabilities: { validateVideo: async () => {} }, workspace: { prepare } },
      controller.signal,
      { taskId: TASK_ID },
    )).rejects.toMatchObject({ code: "TASK_CANCELLED" });
    expect(prepare).not.toHaveBeenCalled();
  });
});

describe("Digital Human script resolution", () => {
  it.each([
    ["custom narration", input({ script: "Exact custom narration." }), "Exact custom narration."],
    ["supplied product narration", input({ mode: "product", script: "Exact promotion." }), "Exact promotion."],
  ])("preserves %s without a text-provider call", async (_label, inputValue, expected) => {
    const productScript = vi.fn(async () => "unused");
    const result = await resolveDigitalHumanScript(
      setup(inputValue),
      { capabilities: { validateVideo: async () => {} }, content: { productScript } },
      new AbortController().signal,
      { taskId: TASK_ID },
    );

    expect(result.resolved_script).toBe(expected);
    expect(result.progress).toEqual({ completed_work: 25, total_work: 100 });
    expect(productScript).not.toHaveBeenCalled();
  });

  it("generates product-name-only narration with one deterministic plain-text request", async () => {
    const generated = "  Generated product narration.  ";
    const productScript = vi.fn(async (
      _request: ProductScriptRequest,
      _signal: AbortSignal,
    ) => generated);
    const inputValue = input({ mode: "product", productName: "OnePix Camera" });

    const result = await resolveDigitalHumanScript(
      setup(inputValue),
      { capabilities: { validateVideo: async () => {} }, content: { productScript } },
      new AbortController().signal,
      { taskId: TASK_ID },
    );

    expect(result.resolved_script).toBe("Generated product narration.");
    expect(productScript).toHaveBeenCalledWith({
      task_id: TASK_ID,
      max_output_tokens: 8_192,
      prompt: digitalHumanProductScriptPrompt({
        product_name: "OnePix Camera",
        user_direction: "",
      }),
      response_format: "text",
      selection: TEXT_SELECTION,
      temperature: 0,
    }, expect.any(AbortSignal));
    const request = productScript.mock.calls[0]?.[0];
    expect(JSON.stringify(request)).not.toContain(characterIdentity(inputValue));
    expect(Object.isFrozen(result)).toBe(true);
  });

  it.each([
    ["empty", "   "],
    ["oversized", "x".repeat(20_001)],
    ["wrapped", { response: "Narration" }],
    ["diagnostics", { diagnostics: [], response: "Narration" }],
  ])("rejects %s generated output", async (_label, generated) => {
    await expect(resolveDigitalHumanScript(
      setup(input({ mode: "product" })),
      { capabilities: { validateVideo: async () => {} }, content: { productScript: async () => generated } },
      new AbortController().signal,
      { taskId: TASK_ID },
    )).rejects.toEqual(digitalHumanPlanningStateFailure);
  });

  it("maps provider cancellation without converting it to planning failure", async () => {
    const controller = new AbortController();
    const pending = resolveDigitalHumanScript(
      setup(input({ mode: "product" })),
      {
        capabilities: { validateVideo: async () => {} },
        content: {
          productScript: async () => {
            controller.abort();
            throw new DOMException("cancelled", "AbortError");
          },
        },
      },
      controller.signal,
      { taskId: TASK_ID },
    );
    await expect(pending).rejects.toMatchObject({ code: "TASK_CANCELLED" });
  });
});

function characterIdentity(inputValue: ReturnType<typeof input>): string {
  return `${inputValue.character.id}:${inputValue.character.digest}`;
}
