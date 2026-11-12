import { z } from "zod";
import {
  imageGenerationRequestSchema, videoGenerationRequestSchema,
  type ImageGenerationRequest, type ProviderConfigSnapshot, type VideoGenerationRequest,
} from "@onepix/model-ports";
import type { ResourceRef } from "@onepix/domain";
import { productionDigest } from "../short-drama/files.js";

export function arkSupplementSelections(snapshot: ProviderConfigSnapshot) {
  const imageModel = "doubao-seedream-5-0-pro";
  const videoModel = "doubao-seedance-2.0";
  const profiles = snapshot.profiles.filter(profile =>
    profile.enabled && profile.provider_id === "volcengine-agent-plan" && profile.adapter.id === "volcengine-agent-plan" &&
    profile.models.some(model => model.model_id === imageModel && model.capabilities.includes("image")) &&
    profile.models.some(model => model.model_id === videoModel && model.capabilities.includes("video")));
  const [profile] = profiles;
  if (!profile || profiles.length !== 1) throw Error("series_supplement_ark_profile");
  const selection = { profile_id: profile.profile_id, provider_id: profile.provider_id };
  return { image: { ...selection, model_id: imageModel }, video: { ...selection, model_id: videoModel } };
}

export function supplementImageRequest(taskId: string, grant: string, selection: ImageGenerationRequest["selection"], costume = "") {
  return imageGenerationRequestSchema.parse({
    task_id: taskId, selection, correlation_id: `correlation_${productionDigest([grant, "reference"]).slice(0, 26)}`,
    inputs: [], width: 1536, height: 2048, parameters: { output_format: "png", watermark: false },
    prompt: [
      "用文字创作一位完全虚构的儿童冒险故事角色，独立设计面容，生活化真人电影剧照。",
      "单个东亚女孩，约八至十岁，双麻花辫，神情自然好奇，面对镜头，完整全身站姿。柔和日光，素雅背景，服装与鞋子清楚，画面无文字。",
      costume && `延续故事的服装设定。 ${costume}`,
    ].filter(Boolean).join(" "),
  });
}

export function supplementVideoRequest(
  taskId: string, grant: string, shotId: string, selection: VideoGenerationRequest["selection"],
  reference: ResourceRef, action: string, width: number, height: number, seconds: number,
) {
  return videoGenerationRequestSchema.parse({
    task_id: taskId, selection, correlation_id: `correlation_${productionDigest([grant, shotId]).slice(0, 26)}`,
    inputs: [{ kind: "reference_image", resource: reference }], width, height,
    parameters: { ratio: "9:16", resolution: "1080p", duration: seconds, generate_audio: false, watermark: false },
    prompt: [
      "真人电影质感的儿童冒险短剧。图1是本镜头的虚构演员参考，延续她的服装和双麻花辫。",
      "暖色日光，中式庭院的石板小路、篱笆小门和相邻花园，保持自然景深和连贯动作。",
      `本镜头动作：${action}。`,
      "单一连续镜头，优先采用过肩和侧后方视角，突出动作、地图和环境线索，画面无字幕。",
    ].join(" "),
  });
}

interface CallOptions<T> {
  key: string;
  request: unknown;
  snapshotDigest: string;
  read(key: string): Promise<unknown>;
  retain(key: string, value: unknown): Promise<void>;
  verify(value: unknown): Promise<T>;
  fresh(): Promise<unknown>;
  lookup?(): Promise<unknown>;
  check(): Promise<void>;
}

const resultSchema = z.object({ intent_digest: z.string().length(64), value: z.json() }).strict();
export const supplementStageKey = (value: unknown) => `episode_supplement_${productionDigest(value)}`;

/** The immutable intent precedes dispatch. A restart may only look up that exact call. */
export async function runSupplementCall<T>(options: CallOptions<T>, signal: AbortSignal): Promise<T> {
  const intent = { request: options.request, provider_snapshot_digest: options.snapshotDigest };
  const digest = productionDigest(intent);
  const intentKey = supplementStageKey([options.key, "intent"]);
  const resultKey = supplementStageKey([options.key, "result"]);
  await options.check();
  signal.throwIfAborted();
  const prior = await options.read(intentKey);
  const saved = await options.read(resultKey);
  if (prior !== undefined && productionDigest(prior) !== digest || saved !== undefined && prior === undefined) {
    throw Error("series_supplement_request_changed");
  }
  if (saved !== undefined) {
    const result = resultSchema.parse(saved);
    if (result.intent_digest !== digest) throw Error("series_supplement_request_changed");
    return options.verify(result.value);
  }
  if (prior === undefined) await options.retain(intentKey, intent);
  await options.check();
  signal.throwIfAborted();
  if (prior !== undefined && !options.lookup) throw Error("series_supplement_result_unknown");
  const observed = prior === undefined ? await options.fresh() : await options.lookup!();
  const verified = await options.verify(observed);
  await options.check();
  await options.retain(resultKey, resultSchema.parse({ intent_digest: digest, value: verified }));
  return verified;
}
