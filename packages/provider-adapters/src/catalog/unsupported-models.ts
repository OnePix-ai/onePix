/** Discovery must not expose model families without a supported onePix runtime. */
export function isUnsupportedModelCatalogId(modelId: string): boolean {
  return /(?:^|[-_./])(?:realtime|embedding)(?:$|[-_./])/iu.test(modelId);
}
