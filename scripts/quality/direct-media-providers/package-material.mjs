const VENDOR_SDK_IMPORT = /(?:\bfrom\s*|\bimport\s*\(|\brequire\s*\()\s*["'`](?:openai|dashscope|@?volcengine(?:\/[^"'`]*)?|@?kling(?:ai)?(?:\/[^"'`]*)?)["'`]/iu;
const SIGNED_URL = /https?:\/\/[^\s"'`?]+\?[^\s"'`]*(?:X-Amz-Signature|X-Goog-Signature|Signature|AccessKeyId)=[A-Za-z0-9%._~+\/-]{8,}/iu;

export function assertNoDirectMediaProvidersPackageMaterial(path, bytes) {
  const normalizedPath = String(path).replaceAll("\\", "/").replace(/^\/+/, "");
  const source = Buffer.from(bytes).toString("utf8");
  if (VENDOR_SDK_IMPORT.test(source)) {
    throw new Error(`${normalizedPath}: forbidden vendor SDK production material`);
  }
  if (SIGNED_URL.test(source)) {
    throw new Error(`${normalizedPath}: forbidden signed URL material`);
  }
}
