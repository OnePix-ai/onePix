import type { ModelDescriptor, ModelModality, SafeProviderProfileV4 } from "@onepix/model-ports";
import { isArkAgentPlanVisionModel, resolveArkVisionSnapshot } from "../ark-agent-plan/catalog.js";
import { dashScopeVisionModelVersion } from "../dashscope/schemas.js";
import { openAiBaseModelId } from "../llm/chat-completion-body.js";
import { isReviewedTokenPlanVisionModel, tokenPlanModelBindingFor } from "../token-plan/catalog.js";
import { resolveModelCapability } from "./evidence.js";

// Gate on known chat IDs, including vendor-prefixed IDs used by proxy catalogs.
// Keep opaque deployments and alias names eligible for a probe or explicit choice.
const imageChatIds = [
  /^chat-latest$/u,
  /^(?:gpt-4o(?:-mini)?(?:-search-preview)?|chatgpt-4o-latest|gpt-4\.1(?:-mini|-nano)?|gpt-4-turbo|gpt-4-vision-preview|gpt-4\.5-preview|gpt-[56](?:\.\d+)?(?:-mini|-nano|-chat-latest|-astra|-sol|-terra|-luna|-pro)?|o3|o4-mini)(?:-\d{4}-\d{2}-\d{2})?$/u,
  /^gemini-(?:1\.5|2\.0|2\.5|3(?:\.\d+)?)-(?:pro|flash|flash-lite)(?:-(?:latest|preview|exp|\d{3}|preview-\d{2}-\d{2}))?$/u,
  /^claude-(?:3(?:-[57])?-(?:haiku|sonnet|opus)|(?:haiku|sonnet|opus)-4(?:[-.]\d+)?)(?:-\d{8}|-latest)?$/u,
  /^(?:grok-(?:2-vision|4(?:\.\d+)?(?:-fast-(?:non-)?reasoning)?|4-1-fast-(?:non-)?reasoning))(?:-latest|-\d{4})?$/u,
  /^(?:doubao-seed-1-6(?:-vision|-flash|-thinking)?|doubao-1-5-vision-(?:pro|lite))(?:-\d{6})?$/u,
  /^(?:o1(?:-2024-12-17)?|mimo-v2\.5|qwen-vl-(?:max|plus)(?:-latest|-\d{4}-\d{2}-\d{2})?)$/u,
  /^minimax-m(?:4|3(?:\.1)?(?:-flash)?)$/u,
  /^(?:glm-5\.3-flashx?|glm-4\.(?:1v-thinking|5v|6v(?:-flash)?)|glm-4v(?:-plus|-flash)?|moonshot-v1-(?:8k|32k|128k)-vision-preview|kimi-k3|kimi-latest-vision|mimo-v2(?:\.5)?-omni|mimo-vl-7b-(?:rl|sft))$/u,
  /^(?:llama-4-(?:scout-17b-16e|maverick-17b-128e)-instruct(?:-fp8)?|llama-3\.2-(?:11b|90b)-vision-instruct(?:-fp8)?|llava(?:-llama3)?|llama3\.2-vision|minicpm-v|gemma3|qwen(?:2(?:\.5)?|3)-vl|qwen(?:2(?:\.5)?|3)vl)(?::[\w.-]+)?$/u,
  /^qwen(?:2(?:\.5)?|3)-vl-(?:\d+b(?:-a\d+b)?)-(?:instruct|thinking)(?:-fp8)?$/u,
  /^qwen(?:3\.[56]|4)-(?:\d+b(?:-a\d+b)?)(?:-instruct)?(?::[\w.-]+)?$/u,
];

export function reviewedImageChat(id: string): boolean {
  if (/^(?:@cf\/)?minimax\/m(?:4|3(?:\.1)?(?:-flash)?)$/iu.test(id)) return true;
  const name = openAiBaseModelId(id.toLowerCase())
    .replace(/^@(?:cf|hf)\//u, "")
    .replace(/^(?:models|openai|anthropic|alibaba|qwen|zhipu|zai-org|deepseek|deepseek-ai|moonshotai|kimi|minimax|x-ai|xai|meta|meta-llama|google|xiaomi|bytedance)\//u, "");
  if (name === "gemma3:1b") return false;
  return isReviewedTokenPlanVisionModel(name) || isArkAgentPlanVisionModel(name) ||
    dashScopeVisionModelVersion(name) !== undefined || imageChatIds.some(pattern => pattern.test(name));
}

/** Derive only chat input capabilities. Image/video generation is never a vision signal.
 * Recompute after credential, endpoint and model edits. Never rewrite retained task snapshots. */
export function resolveChatVisionModel(profile: SafeProviderProfileV4, model: ModelDescriptor): ModelDescriptor {
  const adapter = model.adapter.id;
  const generic = adapter === "llm-text" || adapter === "openai-compatible";
  const tokenPlan = adapter === "aliyun-token-plan";
  const arkPlan = adapter === "volcengine-agent-plan";
  if (arkPlan && model.catalog_status === "pending") return resolveArkVisionSnapshot(model);
  if ((!generic && !tokenPlan && !arkPlan) || model.catalog_status === "pending" ||
      !model.capabilities.includes("text") || !model.output_modalities.includes("text") ||
      model.capabilities.some(value => value !== "text" && value !== "vision")) return model;
  const id = model.model_id;
  const tokenBinding = tokenPlan && isReviewedTokenPlanVisionModel(id) ? tokenPlanModelBindingFor(id) : undefined;
  const known = arkPlan ? isArkAgentPlanVisionModel(id)
    : reviewedImageChat(id) || (tokenPlan && /(?:^|[-_.])(?:vision|vl|omni)(?:[-_.]|$)/u.test(id));
  const evidence = model.capability_observations?.some(o => o.feature === "vision")
    ? resolveModelCapability(profile, model, "vision") : "unknown";
  const vision = model.vision_override ?? (evidence !== "unknown" ? evidence === "supported"
    : model.listed_image_input ?? known);
  const verified = adapter === "openai-compatible" ? vision : model.verified;
  // An image probe cannot grant video input. Keep existing Token Plan video contracts intact.
  const visionInputs: readonly ModelModality[] = tokenBinding?.input_modalities ??
    (tokenPlan && model.input_modalities.includes("video") ? ["text", "image", "video"] : ["text", "image"]);
  const inputs: readonly ModelModality[] = vision ? visionInputs : ["text"];
  if (model.capabilities.includes("vision") === vision && verified === model.verified &&
      model.input_modalities.length === inputs.length && model.input_modalities.every((kind, i) => kind === inputs[i])) return model;
  return { ...model, verified, capabilities: vision ? ["text", "vision"] : ["text"], input_modalities: inputs };
}
