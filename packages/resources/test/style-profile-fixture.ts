import { defaultRenderStyleIntent, defaultRenderStyleSpec, styleProfileBodySchema, resourceRevisionMetadataSchema } from "@onepix/domain";
import { resourceContentDigest } from "../../persistence/src/resource-owner-store.js";

export const scope = { kind: "global" } as const;
export const context = { actor: "agent", task_scope: scope, allow_global: true } as const;
export const task = `task_${"a".repeat(26)}`;
export const scDigest = "a5822f9d6ef83d113dd94741221c16ba7a321f63033a02bd164968188995d547";

export function source() {
  const body = styleProfileBodySchema.parse({
    schema_version: 1, description: "Readable independent scene layers",
    guidance: { intent: defaultRenderStyleIntent, reference_images: [], motion: { amount: "subtle", transition: "unspecified", rationale: "Scene-specific movement" } },
    rules: {
      ...structuredClone(defaultRenderStyleSpec),
      fonts: [{ kind: "packaged", id: "noto-sans-sc", digest: scDigest }],
      caption: { safe_area: { top: 0.05, right: 0.06, bottom: 0.08, left: 0.06 }, max_lines: 3, background: "#171717", text_color: "#FFFFFF" },
    },
    locked_rules: ["colors"], layout_recipes: [],
  });
  const metadata = resourceRevisionMetadataSchema.parse({
    schema_version: 1,
    ref: { id: "style.documentary", kind: "style", scope, revision: 0, digest: "0".repeat(64) },
    name: "Documentary", summary: "Actual scenes, independent media and text",
    origin: "user", dependencies: [],
    applicability: { stages: [], tags: [], languages: [], condition: "" },
    created_at: "2026-09-08T00:00:00.000Z", updated_at: "2026-09-08T00:00:00.000Z",
  });
  return { metadata: { ...metadata, ref: { ...metadata.ref, digest: resourceContentDigest({ metadata, body }) } }, body };
}

export function scene(kind: "image" | "video" = "video") {
  return {
    schema_version: 1 as const, task_id: task, shot_id: "shot.first",
    output: { width: 640, height: 360 },
    media: { id: `art_${"b".repeat(26)}`, task_id: task, schema_version: 1 as const, kind, digest: "c".repeat(64) },
    title: "山河 · 一素", caption: "让文字与镜头各自发挥作用。",
    layout: { kind: "automatic" as const },
  };
}

