/** Fixed native verification contract; no Renderer-supplied request content. */
export function jsonObjectProbeBody(modelId: string, nonce: string, tokenPlan: boolean): Uint8Array {
  if (!/^[a-f0-9]{32}$/u.test(nonce)) throw new TypeError("Capability probe nonce is invalid");
  return new TextEncoder().encode(JSON.stringify({
    ...(tokenPlan ? { max_completion_tokens: 256, enable_thinking: false } : { max_tokens: 256 }),
    messages: [{ role: "user", content: `Return only a JSON object for nonce ${nonce}. It must exactly match this nested schema, with no extra fields: {"nonce":"${nonce}","result":{"ok":true,"values":[1,2]}}. Echo the nonce exactly.` }],
    model: modelId, n: 1, response_format: { type: "json_object" }, stream: false, temperature: 0,
  }));
}
