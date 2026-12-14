import { type StrictJsonRecord, type TextExecutionConfigV1 } from "@onepix/model-ports";

import { chatCompletionBody, type ChatContract } from "../llm/chat-completion-body.js";

/** Fixed native verification contract; no Renderer-supplied request content. */
export function jsonObjectProbeBody(
  modelId: string,
  nonce: string,
  contract: ChatContract,
  config?: TextExecutionConfigV1,
  reasoningParameters: StrictJsonRecord = {},
): Uint8Array {
  if (!/^[a-f0-9]{32}$/u.test(nonce)) throw new TypeError("Capability probe nonce is invalid");
  return probeChatBody({ modelId, contract, config, reasoningParameters, prompt: `Return only a JSON object for nonce ${nonce}. It must exactly match this nested schema, with no extra fields: {"nonce":"${nonce}","result":{"ok":true,"values":[1,2]}}. Echo the nonce exactly.` });
}

export function visionProbeBody(
  modelId: string,
  imageUrl: string,
  contract: ChatContract,
  config: TextExecutionConfigV1 | undefined,
  reasoningParameters: StrictJsonRecord,
): Uint8Array {
  return probeChatBody({
    modelId, contract, config, reasoningParameters, imageUrls: [imageUrl],
    prompt: 'The attached image has two rows of four colored tiles. Read the tile colors left to right in the top row, then left to right in the bottom row. Return only a JSON object with one key "colors" whose value is an array of eight lowercase color names chosen from red, green, blue, and yellow. Use only the colors you see in the image.',
  });
}

function probeChatBody(input: {
  modelId: string;
  contract: ChatContract;
  config: TextExecutionConfigV1 | undefined;
  reasoningParameters: StrictJsonRecord;
  prompt: string;
  imageUrls?: readonly string[];
}): Uint8Array {
  const { modelId, contract, config, reasoningParameters, prompt, imageUrls } = input;
  const thinking = reasoningParameters.thinking;
  const thinkingEnabled = thinking !== null && typeof thinking === "object" && !Array.isArray(thinking) && "type" in thinking && thinking.type === "enabled";
  // An OpenAI reasoning model shares the completion allowance with its visible JSON.
  const defaultLimit = contract === "openai" ? 2048 : 256;
  const maxTokens = config?.max_output_tokens ?? (thinkingEnabled ? 32768 : defaultLimit);
  return new TextEncoder().encode(JSON.stringify(chatCompletionBody({
    contract, modelId, maxTokens, reasoning: reasoningParameters,
    // The pixel challenge checks image input independently of native JSON mode.
    json: imageUrls === undefined, stream: false, temperature: 0,
    prompt, ...(imageUrls ? { imageUrls } : {}),
  })));
}
