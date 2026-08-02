const VENDOR_SDK_IMPORT = /(?:\bfrom\s*|\bimport\s*\(|\brequire\s*\()\s*["'`](?:openai|dashscope|@?volcengine(?:\/[^"'`]*)?|@?kling(?:ai)?(?:\/[^"'`]*)?)["'`]/iu;
const SIBLING_REFERENCE = /(?:^|[\\/])(?:\.\.[\\/])?Pixelle-Video(?:[\\/]|$)/u;
const SIGNED_URL = /https?:\/\/[^\s"'`?]+\?[^\s"'`]*(?:X-Amz-Signature|X-Goog-Signature|Signature|AccessKeyId)=[A-Za-z0-9%._~+\/-]{8,}/iu;

export function assertNoM5CPackageMaterial(path, bytes) {
  const normalizedPath = String(path).replaceAll("\\", "/").replace(/^\/+/, "");
  const source = Buffer.from(bytes).toString("utf8");
  if (VENDOR_SDK_IMPORT.test(source)) {
    throw new Error(`${normalizedPath}: forbidden vendor SDK production material`);
  }
  if (SIBLING_REFERENCE.test(normalizedPath) || SIBLING_REFERENCE.test(source)) {
    throw new Error(`${normalizedPath}: forbidden sibling repository reference`);
  }
  if (SIGNED_URL.test(source)) {
    throw new Error(`${normalizedPath}: forbidden signed URL material`);
  }
}
