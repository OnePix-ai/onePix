export function entryModelCatalog() {
  return { object: "list", data: [{ id: "entry-model", object: "model", created: 1, owned_by: "controlled-local" }] };
}
function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
/** Answers only the native exact nonce challenge; it cannot claim support for arbitrary input. */
export function entryModelProbeResponse(body: unknown) {
  const value = record(body), format = record(value?.response_format), messages = value?.messages;
  if (value?.model !== "entry-model" || format?.type !== "json_object" || !Array.isArray(messages) || messages.length !== 1) return;
  const message = record(messages[0]), text = message?.content;
  if (message?.role !== "user" || typeof text !== "string") return;
  const nonce = /^Return only a JSON object for nonce ([a-f0-9]{32})\./u.exec(text)?.[1];
  if (!nonce || text !== `Return only a JSON object for nonce ${nonce}. It must exactly match this nested schema, with no extra fields: {"nonce":"${nonce}","result":{"ok":true,"values":[1,2]}}. Echo the nonce exactly.`) return;
  return { choices: [{ finish_reason: "stop", index: 0, message: { role: "assistant", content: JSON.stringify({ nonce, result: { ok: true, values: [1, 2] } }) } }], model: "entry-model" };
}
