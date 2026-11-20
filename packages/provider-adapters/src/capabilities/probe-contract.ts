import { type StrictJsonRecord, type TextExecutionConfigV1 } from "@onepix/model-ports";

import { chatCompletionBody, isClassicOpenAiChat, type ChatContract } from "../llm/chat-completion-body.js";

/** Fixed native verification contract; no Renderer-supplied request content. */
export function jsonObjectProbeBody(
  modelId: string,
  nonce: string,
  contract: ChatContract,
  config?: TextExecutionConfigV1,
  reasoningParameters: StrictJsonRecord = {},
): Uint8Array {
  if (!/^[a-f0-9]{32}$/u.test(nonce)) throw new TypeError("Capability probe nonce is invalid");
  const thinking = reasoningParameters.thinking;
  const thinkingEnabled = thinking !== null && typeof thinking === "object" && !Array.isArray(thinking) && "type" in thinking && thinking.type === "enabled";
  // An OpenAI reasoning model shares the completion allowance with its visible JSON.
  const defaultLimit = contract === "openai" && !isClassicOpenAiChat(modelId) ? 2048 : 256;
  const maxTokens = config?.max_output_tokens ?? (thinkingEnabled ? 32768 : defaultLimit);
  return new TextEncoder().encode(JSON.stringify(chatCompletionBody({
    contract, modelId, maxTokens, reasoning: reasoningParameters,
    json: true, stream: false, temperature: 0,
    prompt: `Return only a JSON object for nonce ${nonce}. It must exactly match this nested schema, with no extra fields: {"nonce":"${nonce}","result":{"ok":true,"values":[1,2]}}. Echo the nonce exactly.`,
  })));
}
