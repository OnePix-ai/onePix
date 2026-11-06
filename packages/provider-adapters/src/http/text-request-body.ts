const textBodies = new WeakSet<Uint8Array>();

/** Used by trusted text codecs after validating the text generation request. */
export function encodeProviderTextBody(value: unknown): Uint8Array {
  const body = new TextEncoder().encode(JSON.stringify(value));
  textBodies.add(body);
  return body;
}

export function isProviderTextBody(body: Uint8Array): boolean {
  return textBodies.has(body);
}
