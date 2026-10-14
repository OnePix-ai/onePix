const LEGACY_SPEECH_SELECTOR = /\bONEPIX_SPEECH_ADAPTER\b/u;
const DETERMINISTIC_SPEECH_REGISTRATION = /\b(?:createUtilityDeterministicSpeechAdapter|DeterministicSpeechAdapter)\b/u;
const RAW_COMFYUI_PROMPT = /\/api\/prompt\b/u;
const EDGE_ORIGIN_ASSIGNMENT = /\b(?:EDGE_ORIGIN|ENDPOINT_ORIGIN)\s*=\s*["'`](https:\/\/[^"'`]+)["'`]/u;
const CLOSED_EDGE_ORIGIN = "https://speech.platform.bing.com";

export function assertNoSpeechProvidersPackageMaterial(path, bytes) {
  const normalizedPath = String(path).replaceAll("\\", "/").replace(/^\/+/, "");
  const source = Buffer.from(bytes).toString("utf8");
  if (LEGACY_SPEECH_SELECTOR.test(source)) {
    throw new Error(`${normalizedPath}: forbidden legacy Speech selector`);
  }
  if (
    (
      normalizedPath.endsWith("apps/desktop/src/utility/index.ts") ||
      normalizedPath.endsWith("packages/node-engine/src/internal/utility/assembly.ts")
    ) &&
    DETERMINISTIC_SPEECH_REGISTRATION.test(source)
  ) {
    throw new Error(`${normalizedPath}: forbidden deterministic production Speech registration`);
  }
  if (
    normalizedPath.includes("/speech/") &&
    RAW_COMFYUI_PROMPT.test(source)
  ) {
    throw new Error(`${normalizedPath}: forbidden raw ComfyUI Speech bypass`);
  }
  if (normalizedPath.includes("/speech/")) {
    const origin = source.match(EDGE_ORIGIN_ASSIGNMENT)?.[1];
    if (origin !== undefined && origin !== CLOSED_EDGE_ORIGIN) {
      throw new Error(`${normalizedPath}: forbidden configurable Edge Speech origin`);
    }
  }
}
