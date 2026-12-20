import { bailianPartnerVideo, validPartnerMedia } from "./bailian-video.js";
import { z } from "zod";
import { isHappyWanSelection, isValidHappyWanMedia, validHappyWanOutput } from "./happywan.js";
import { artifactRefSchema, resourceRefSchema } from "./media-ref.js";

/** A media locator passed to a provider. onePix never opens an authored URL locally. */
export const videoGenerationMediaUrlSchema = z.string().min(1).max(8192).refine(value => {
  if (!/^(?:https?|oss):\/\//iu.test(value) || /[\s\\\u0000-\u001f]/u.test(value)) return false;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.hash || !url.hostname) return false;
    if (url.protocol === "oss:") {
      return value.startsWith("oss://dashscope-instant/") && !url.port && !url.search &&
        url.pathname.length > 1 && value === `oss://dashscope-instant${url.pathname}`;
    }
    return url.protocol === "http:" || url.protocol === "https:";
  } catch { return false; }
}, "Expected an HTTP(S) media URL or a DashScope temporary OSS URL");

const kind = z.enum(["first_frame", "middle_frame", "last_frame", "first_clip", "reference_image", "reference_audio", "reference_video", "driving_audio"]);
export const videoGenerationSourceMediaSchema = z.union([
  z.object({ kind, resource: z.union([artifactRefSchema, resourceRefSchema]) }).strict(),
  z.object({ kind: z.enum([...kind.options, "file", "link"]), url: videoGenerationMediaUrlSchema }).strict()
    .refine(input => input.kind !== "link" || /^https?:\/\//iu.test(input.url), "A webpage must use HTTP(S)"),
]);
export type VideoGenerationSourceMedia = z.infer<typeof videoGenerationSourceMediaSchema>;

type VideoSelection = Parameters<typeof isHappyWanSelection>[0];
type SourceRole = VideoGenerationSourceMedia["kind"];
const referenceRoles = ["first_frame", "last_frame", "reference_image", "reference_video", "reference_audio"] as const;
const continuationRoles = ["first_frame", "last_frame", "first_clip", "driving_audio"] as const;
const referenceWanRoles = ["first_frame", "reference_image", "reference_video", "reference_audio"] as const;
const planSeedance = new Set(["doubao-seedance-2.0", "doubao-seedance-2.0-fast", "doubao-seedance-2.0-mini", "doubao-seedance-2.5", "doubao-seedance-2.5-flash"]);

export function isDashScopeWan3Selection(selection: VideoSelection): boolean {
  return !selection.workflow_id && selection.provider_id === "dashscope" &&
    (selection.model_id === "wan3.0-video" || selection.model_id === "wan3.0-video-prime");
}

/** An empty role list is meaningful for a text-only motion route. */
export function supportsOrderedVideoSources(selection: VideoSelection): boolean {
  return videoSourceRolesForSelection(selection).length > 0 || bailianPartnerVideo(selection) !== undefined;
}

export function videoSourceRolesForSelection(selection: VideoSelection): readonly SourceRole[] {
  if (selection.workflow_id) return [];
  if (isHappyWanSelection(selection)) return referenceRoles;
  if (isDashScopeWan3Selection(selection)) return [...referenceRoles, "file", "link"];
  const { provider_id: provider, model_id: model } = selection;
  if (provider === "aliyun-token-plan" && model === "wan3.0-video") return referenceRoles;
  if (provider === "volcengine-agent-plan" && planSeedance.has(model)) return referenceRoles;
  if (provider === "volcengine-ark" && model === "doubao-seedance-2-0-260128") return ["first_frame", "reference_video"];
  if (provider === "dashscope") {
    const partner = bailianPartnerVideo(selection);
    if (partner) return partner.roles;
    if (model === "wan2.7-i2v" || model === "wan2.7-i2v-2026-04-25") return continuationRoles;
    if (model === "wan2.7-r2v" || model === "wan2.7-r2v-2026-06-12") return referenceWanRoles;
    if (model === "wan2.7-videoedit") return ["first_clip", "reference_image"];
  }
  return [];
}

/** Validate ordered media before file resolution or creation of a paid provider job. */
export function isValidVideoSourceCombination(selection: VideoSelection, roles: readonly string[], parameters: Readonly<Record<string, unknown>>): boolean {
  const partner = bailianPartnerVideo(selection);
  if (partner) return validPartnerMedia(partner, roles, parameters);
  const allowed: readonly string[] = videoSourceRolesForSelection(selection);
  if (!allowed.length || roles.some(role => !allowed.includes(role))) return false;
  if (isHappyWanSelection(selection)) {
    return validHappyWanOutput(selection, roles, parameters) && isValidHappyWanMedia(roles, String(parameters.reference_task_type ?? "auto"), String(parameters.ratio ?? "adaptive"), Number(parameters.duration ?? -1));
  }
  const count = (role: SourceRole) => roles.filter(value => value === role).length;
  const first = count("first_frame"), last = count("last_frame"), clip = count("first_clip");
  const images = count("reference_image"), videos = count("reference_video"), audio = count("reference_audio");
  if (first > 1 || last > 1 || clip > 1 || count("driving_audio") > 1) return false;
  const model = selection.model_id;
  if (isDashScopeWan3Selection(selection)) {
    if (first || last) return first === 1 && first + last === roles.length;
    const documents = count("file") + count("link");
    return images <= 10 && videos <= 5 && audio <= 5 &&
      !(videos && typeof parameters.duration === "number" && parameters.duration + videos > 30) &&
      documents <= 1 && (!documents || parameters.prompt_extend !== false);
  }
  if (selection.provider_id === "dashscope") {
    if (model === "wan2.7-videoedit") return clip === 1 && images <= 4;
    if (model.includes("-i2v")) return first + clip === 1 && !(clip && count("driving_audio"));
    return images + videos >= 1 && images + videos <= 5 &&
      !(videos && typeof parameters.duration === "number" && parameters.duration > 10) &&
      roles.every((role, i) => role !== "reference_audio" || roles[i-1] === "reference_video" || roles[i-1] === "reference_image");
  }
  if (first || last) {
    const adaptive = selection.provider_id !== "volcengine-agent-plan" || !model.startsWith("doubao-seedance-2.5") ||
      (parameters.ratio ?? "adaptive") === "adaptive";
    return first === 1 && first + last === roles.length && adaptive;
  }
  if (selection.provider_id === "aliyun-token-plan") return images <= 10 && videos <= 5 && audio <= 5;
  if (selection.provider_id === "volcengine-ark") return videos <= 3;
  if (model === "doubao-seedance-2.5") return images <= 30 && videos <= 10 && audio <= 10;
  if (model === "doubao-seedance-2.5-flash") return images <= 10 && videos <= 5 && audio <= 5;
  return images <= 9 && videos <= 3 && audio <= 3 && (!audio || images + videos > 0);
}
