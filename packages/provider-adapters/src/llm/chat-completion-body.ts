import type { SafeProviderProfileV4, StrictJsonRecord } from "@onepix/model-ports";

// Kimi fixes temperature per thinking mode. This applies to both image and text requests.
// https://help.aliyun.com/zh/model-studio/kimi-api
export function usesKimiDefaultTemperature(id: string): boolean {
  return /^(?:(?:kimi|moonshotai)\/)?kimi-k(?:2[.-](?:5|6|7-code|8-preview)|3(?:[.-]1-pro)?)(?:-\d{6})?$/iu.test(id);
}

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
  imageUrls?: readonly string[];
  json: boolean;
  stream: boolean;
  reasoning: StrictJsonRecord;
  maxTokens: number;
  temperature: number;
}) {
  const { contract, modelId, reasoning, maxTokens } = input;
  const official = contract === "openai";
  const useTemperature = official ? isClassicOpenAiChat(modelId)
    : !usesKimiDefaultTemperature(modelId);
  const limit = official ? openAiCompletionLimit(modelId, maxTokens) : maxTokens;
  const content = input.imageUrls === undefined ? input.prompt : [
    { type: "text", text: input.prompt },
    ...input.imageUrls.map(url => ({ type: "image_url", image_url: { url } })),
  ];
  return {
    ...reasoning,
    ...(contract === "chat-completions" ? { max_tokens: limit } : { max_completion_tokens: limit }),
    messages: [{ content, role: "user" }],
    model: modelId,
    ...(official ? {} : { n: 1 }),
    ...(input.json ? { response_format: { type: "json_object" } } : {}),
    stream: input.stream,
    ...(useTemperature ? { temperature: input.temperature } : {}),
  };
}
