import type { SafeProviderProfileV4, StrictJsonRecord } from "@onepix/model-ports";

export type ChatContract = "chat-completions" | "openai" | "token-plan";

export function usesOfficialOpenAiChat(profile: Pick<SafeProviderProfileV4, "endpoint">): boolean {
  return profile.endpoint.origin === "https://api.openai.com";
}

export function openAiBaseModelId(id: string): string {
  return /^ft:([^:]+):[\w.-]+:[\w.-]*:[\w.-]+(?::ckpt-step-\d+)?$/u.exec(id)?.[1] ?? id;
}

// Sampling is optional. For an unfamiliar official model, leave it to the provider.
export function isClassicOpenAiChat(modelId: string): boolean {
  return /^(?:gpt-3\.5-turbo(?:-16k)?(?:-\d{4})?|gpt-4(?:\.1(?:-mini|-nano)?|o(?:-mini)?|-turbo(?:-preview)?|\.5-preview)?(?:-\d{4}(?:-\d{2}-\d{2})?)?|chatgpt-4o-latest)$/u.test(openAiBaseModelId(modelId));
}

export function openAiMinimumReasoningEffort(modelId: string): "low" | "none" | undefined {
  const baseId = openAiBaseModelId(modelId);
  if (/^(?:gpt-6\.2-(?:sol|astra)|gpt-6\.1-sol|gpt-6-astra|o[134](?:-mini)?)(?:-\d{4}-\d{2}-\d{2})?$/u.test(baseId)) return "low";
  // These models support disabling reasoning, then use "low" as the first enabled level.
  if (/^(?:gpt-5\.(?:1|2|4|6(?:-(?:sol|luna|terra))?)|gpt-6-(?:sol|luna)|gpt-6\.1-terra)(?:-\d{4}-\d{2}-\d{2})?$/u.test(baseId)) return "none";
  return undefined;
}

function supportsTemperature(modelId: string, reasoning: StrictJsonRecord): boolean {
  if (isClassicOpenAiChat(modelId)) return true;
  const supportsNonReasoning = /^(?:gpt-5\.(?:1|2|4)|gpt-6-(?:sol|luna)|gpt-6\.1-terra)(?:-\d{4}-\d{2}-\d{2})?$/u;
  return reasoning.reasoning_effort === "none" && supportsNonReasoning.test(openAiBaseModelId(modelId));
}

function openAiCompletionLimit(modelId: string, requested: number): number {
  const baseId = openAiBaseModelId(modelId);
  if (baseId === "gpt-4o-2024-05-13" || /^gpt-(?:3\.5-turbo|4-turbo)(?:-|$)/u.test(baseId)) return Math.min(requested, 4096);
  if (/^gpt-4o(?:-mini)?(?:-\d{4}-\d{2}-\d{2})?$/u.test(baseId)) return Math.min(requested, 16384);
  return requested;
}

/** Both the planning probe and real generation must submit the same provider dialect. */
export function chatCompletionBody(input: {
  contract: ChatContract;
  modelId: string;
  prompt: string;
  json: boolean;
  stream: boolean;
  reasoning: StrictJsonRecord;
  maxTokens: number;
  temperature: number;
}) {
  const { contract, modelId, reasoning, maxTokens } = input;
  const official = contract === "openai";
  const limit = official ? openAiCompletionLimit(modelId, maxTokens) : maxTokens;
  return {
    ...reasoning,
    ...(contract === "chat-completions" ? { max_tokens: limit } : { max_completion_tokens: limit }),
    messages: [{ content: input.prompt, role: "user" }],
    model: modelId,
    ...(official ? {} : { n: 1 }),
    ...(input.json ? { response_format: { type: "json_object" } } : {}),
    stream: input.stream,
    ...(!official || supportsTemperature(modelId, reasoning) ? { temperature: input.temperature } : {}),
  };
}
