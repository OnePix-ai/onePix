import { bailianWorkspaceRegion, type ModelDescriptor, type SafeProviderProfileV4 } from "@onepix/model-ports";
import { z } from "zod";

import { dashScopeVisionModelVersion, dashScopeVisionResponseSchema } from "../dashscope/schemas.js";
import { composeProviderRequestTarget } from "../http/request-target.js";
import { DASH_SCOPE_TEXT_PATH, DASH_SCOPE_MULTIMODAL_PATH } from "../http/text-request-body.js";

export type DashScopeChatContract = "dashscope-text" | "dashscope-multimodal";

export function usesDashScopeChat(profile: SafeProviderProfileV4): boolean {
  return profile.template_id === "alibaba-qwen" && profile.config.base_path === "/api/v1";
}

export function hasBailianWorkspace(profile: SafeProviderProfileV4): boolean {
  return profile.template_id === "alibaba-qwen" && bailianWorkspaceRegion(profile.endpoint.origin) !== undefined;
}

// A single authorized catalog page proves access. It cannot establish which
// configured models exist on the remaining pages, or replace a manual catalog.
const workspaceProbeSchema = z.object({
  success: z.literal(true),
  code: z.null().optional(),
  message: z.null().optional(),
  output: z.object({
    total: z.number().int().nonnegative(),
    page_no: z.literal(1),
    page_size: z.literal(1),
    models: z.array(z.object({ model: z.string().trim().min(1).max(256) })).max(1),
  }).refine(page => page.models.length === Math.min(page.total, 1)),
});

export function verifyBailianWorkspaceResponse(value: unknown): void {
  workspaceProbeSchema.parse(value);
}

// DashScope selects the endpoint by model family, even on text-only turns.
// Disabling image input in Settings must not move Qwen4 to text-generation.
export function dashScopeChatContract(model: ModelDescriptor, withImages: boolean): DashScopeChatContract {
  return withImages || model.input_modalities.includes("image") || dashScopeVisionModelVersion(model.model_id) !== undefined
    ? "dashscope-multimodal" : "dashscope-text";
}

export function dashScopeChatTarget(profile: SafeProviderProfileV4, contract: DashScopeChatContract): URL {
  return composeProviderRequestTarget(profile.endpoint.origin, "/api/v1", contract === "dashscope-multimodal"
    ? DASH_SCOPE_MULTIMODAL_PATH : DASH_SCOPE_TEXT_PATH);
}

const dashScopeChatSchema = z.object({
  error: z.null().optional(),
  code: z.literal("").nullish(),
  model: z.unknown().optional(),
  output: z.object({
    choices: z.array(z.object({
      index: z.literal(0).optional(),
      finish_reason: z.string().nullable(),
      message: z.object({
        role: z.literal("assistant"),
        content: z.union([z.string(), z.array(z.object({ text: z.string() }).strict())]).nullish(),
        refusal: z.literal("").nullish(),
        tool_calls: z.array(z.never()).max(0).nullish(),
        function_call: z.null().optional(),
        audio: z.null().optional(),
      }),
    })).length(1),
  }),
  usage: dashScopeVisionResponseSchema.shape.usage,
});

// Keep exactly the same downstream output, billing and stop checks on both
// interfaces. Never expose reasoning_content as a user-visible text delta.
export function normalizeDashScopeChat(value: unknown, stream = false) {
  const { output, model, usage } = dashScopeChatSchema.parse(value);
  const { message, finish_reason } = output.choices[0]!;
  const content = Array.isArray(message.content) ? message.content.map(item => item.text).join("") : message.content;
  return {
    choices: [{
      index: 0,
      finish_reason: stream && finish_reason === "null" ? null : finish_reason,
      ...(stream ? { delta: { content } } : { message: { role: message.role, content } }),
    }],
    model,
    ...(usage && { usage: { prompt_tokens: usage.input_tokens, completion_tokens: usage.output_tokens, total_tokens: usage.total_tokens } }),
  };
}
