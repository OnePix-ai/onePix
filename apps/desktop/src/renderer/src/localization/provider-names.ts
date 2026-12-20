import type { AppLocale } from "./core.js";

interface ProviderNameDefinition {
  readonly en: string;
  readonly zh?: string;
  readonly canonical?: string;
  readonly formerNames?: readonly string[];
  readonly provider_id?: string;
}

// Display metadata only: keys are stable template IDs, never translated routes.
// Brands with no official Chinese product name retain their spelling.
export const providerNameCatalog: Readonly<Record<string, ProviderNameDefinition>> = Object.freeze({
  aihubmix: { en: "AiHubMix" },
  aimlapi: { en: "AIMLAPI" },
  "alibaba-qwen": { en: "Alibaba Cloud Model Studio", zh: "阿里云百炼", formerNames: ["Alibaba Qwen", "Alibaba Qwen (Model Studio)", "阿里云百炼 · 千问文本与视觉"] },
  "aliyun-token-plan-personal": { en: "Alibaba Cloud Model Studio Token Plan Personal", zh: "阿里云百炼 Token Plan 个人版", provider_id: "aliyun-token-plan" },
  "azure-ai-speech": { en: "Azure AI Speech" },
  "azure-openai": { en: "Azure OpenAI" },
  "chatterbox-local": { en: "Chatterbox Local" },
  "cloudflare-workers-ai": { en: "Cloudflare Workers AI" },
  "comfyui-local": { en: "Local ComfyUI", provider_id: "comfyui.local" },
  "dashscope-media": { en: "DashScope Direct Media", zh: "阿里云百炼多媒体", provider_id: "dashscope" },
  deepseek: { en: "DeepSeek", zh: "深度求索" },
  "edge-speech": { en: "Edge Speech" },
  elevenlabs: { en: "ElevenLabs" },
  evolink: { en: "EvoLink" },
  "google-gemini": { en: "Google Gemini" },
  "google-gemini-tts": { en: "Google Gemini TTS" },
  groq: { en: "Groq" },
  "kling-video": { en: "Kling Video", zh: "可灵视频", provider_id: "kling" },
  "litellm-proxy": { en: "LiteLLM Proxy" },
  minimax: { en: "MiniMax" },
  "minimax-tts": { en: "MiniMax TTS", zh: "MiniMax 语音" },
  modelscope: { en: "ModelScope", zh: "魔搭社区" },
  moonshot: { en: "Moonshot AI", zh: "月之暗面" },
  ollama: { en: "Ollama" },
  oneapi: { en: "OneAPI" },
  openai: { en: "OpenAI" },
  "openai-compatible": { en: "OpenAI-compatible Text" },
  "openai-image": { en: "OpenAI Image" },
  pollinations: { en: "Pollinations" },
  runninghub: { en: "RunningHub Workflows", zh: "RunningHub 工作流" },
  "siliconflow-speech": { en: "SiliconFlow Speech", zh: "硅基流动语音" },
  "volcengine-agent-plan": { en: "Volcengine Ark Agent Plan", zh: "火山方舟 Agent Plan", canonical: "火山方舟 Agent Plan" },
  "volcengine-ark": { en: "Volcengine Ark Text", zh: "火山方舟文本" },
  "volcengine-ark-media": { en: "Volcengine Ark", zh: "火山方舟多媒体", provider_id: "volcengine-ark" },
  wavespeed: { en: "WaveSpeed" },
  xai: { en: "xAI" },
  "xiaomi-mimo": { en: "Xiaomi MiMo", zh: "小米 MiMo" },
  "xiaomi-mimo-tts": { en: "Xiaomi MiMo TTS", zh: "小米 MiMo 语音" },
});

export interface ProviderNameIdentity {
  readonly display_name: string;
  readonly provider_id?: string;
  readonly template_id?: string;
}

function knownNames(definition: ProviderNameDefinition): readonly string[] {
  return [definition.en, definition.zh, definition.canonical, ...(definition.formerNames ?? [])].filter((name): name is string => name !== undefined);
}

function definitionFor(identity: ProviderNameIdentity): ProviderNameDefinition | undefined {
  const name = identity.display_name.trim();
  const candidates = Object.entries(providerNameCatalog).filter(([templateId, definition]) =>
    (identity.template_id === undefined || templateId === identity.template_id) &&
    (identity.provider_id === undefined || (definition.provider_id ?? templateId) === identity.provider_id));
  // Catalog entries and historical activity records do not include template IDs.
  // Resolve the canonical name first: text and media can share a provider ID.
  const matching = candidates.find(([, definition]) => knownNames(definition).includes(name))?.[1];
  if (matching !== undefined) return matching;
  // A supplied custom display name is not authority to rename an unknown provider.
  return name === "" && candidates.length === 1 ? candidates[0]?.[1] : undefined;
}

export function localizedProviderName(identity: ProviderNameIdentity, locale: AppLocale): string {
  const definition = definitionFor(identity);
  return definition === undefined ? identity.display_name : locale === "zh-CN" ? definition.zh ?? definition.en : definition.en;
}

export function localizedProviderAlias(identity: ProviderNameIdentity & { readonly alias: string }, locale: AppLocale): string {
  const alias = identity.alias.trim();
  const name = localizedProviderName(identity, locale);
  if (alias === "") return name;
  const definition = definitionFor(identity);
  const defaults = definition === undefined ? [identity.display_name] : [...knownNames(definition), identity.display_name];
  for (const base of defaults) {
    if (alias === base) return name;
    if (alias.startsWith(`${base} `)) {
      const suffix = alias.slice(base.length);
      if (/^ (?:[2-9]|[1-9][0-9]+)$/u.test(suffix)) return `${name}${suffix}`;
    }
  }
  return alias;
}
