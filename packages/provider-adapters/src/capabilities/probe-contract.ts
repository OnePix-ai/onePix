import { type StrictJsonRecord, type TextExecutionConfigV1 } from "@onepix/model-ports";
/** Fixed native verification contract; no Renderer-supplied request content. */
export function jsonObjectProbeBody(modelId: string, nonce: string, tokenPlan: boolean, config?: TextExecutionConfigV1, reasoningParameters: StrictJsonRecord = {}): Uint8Array {
  if (!/^[a-f0-9]{32}$/u.test(nonce)) throw new TypeError("Capability probe nonce is invalid");
  const thinking = reasoningParameters.thinking;
  const outputTokens = config?.max_output_tokens ?? (thinking !== null && typeof thinking === "object" && !Array.isArray(thinking) && "type" in thinking && thinking.type === "enabled" ? 32768 : 256);
  return new TextEncoder().encode(JSON.stringify({
    ...reasoningParameters,
    ...(tokenPlan ? { max_completion_tokens: outputTokens } : { max_tokens: outputTokens }),
    messages: [{ role: "user", content: `Return only a JSON object for nonce ${nonce}. It must exactly match this nested schema, with no extra fields: {"nonce":"${nonce}","result":{"ok":true,"values":[1,2]}}. Echo the nonce exactly.` }],
    model: modelId, n: 1, response_format: { type: "json_object" }, stream: false, temperature: 0,
  }));
}
