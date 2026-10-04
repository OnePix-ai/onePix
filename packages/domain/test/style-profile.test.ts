import { describe, expect, it } from "vitest";
import { defaultRenderStyleIntent, defaultRenderStyleSpec } from "../src/render-style.js";
import { resolveStyleRules, styleProfileBodySchema } from "../src/style-profile.js";

function profile() {
  return {
    schema_version: 1,
    description: "Calm documentary with readable captions",
    guidance: { intent: defaultRenderStyleIntent, reference_images: [], motion: { amount: "subtle", transition: "unspecified", rationale: "Follow the subject when useful" } },
    rules: {
      ...structuredClone(defaultRenderStyleSpec),
      fonts: [{ kind: "packaged", id: "noto-sans-sc", digest: "a".repeat(64) }],
      caption: { safe_area: { top: 0.05, right: 0.06, bottom: 0.08, left: 0.06 }, max_lines: 3, background: "#171717", text_color: "#FFFFFF" }
    },
    locked_rules: ["colors", "caption"],
    layout_recipes: []
  };
}

describe("creative style profiles", () => {
  it("represents visual rules and motion guidance without prescribing a base, canvas or media strategy", () => {
    const body = styleProfileBodySchema.parse(profile());
    expect(body.guidance.motion.amount).toBe("subtle");
    expect(body.layout_recipes).toEqual([]);
    for (const forced of [{ base_bundle: {} }, { category: "image" }, { output: { width: 1080, height: 1920 } }]) {
      expect(styleProfileBodySchema.safeParse({ ...body, ...forced }).success).toBe(false);
    }
  });

  it("resolves per-scene flexible overrides while preserving locked rules and the original profile", () => {
    const body = styleProfileBodySchema.parse(profile());
    const before = structuredClone(body);
    const resolved = resolveStyleRules(body, { media: { fit: "contain", position: "center", corner_radius_px: 12 } });
    expect(resolved.media.fit).toBe("contain");
    expect(resolved.colors).toEqual(body.rules.colors);
    expect(body).toEqual(before);
    expect(resolveStyleRules(body, { colors: { ...body.rules.colors } })).toEqual(body.rules);
    expect(() => resolveStyleRules(body, { colors: { ...body.rules.colors, ink: "#FFFFFF" } })).toThrow("Locked style rules: colors");
    expect(() => resolveStyleRules(body, { caption: { ...body.rules.caption, safe_area: { ...body.rules.caption.safe_area, bottom: 0 } } })).toThrow("Locked style rules: caption");
  });

  it("accepts optional local region recipes and rejects unsafe or ambiguous layers", () => {
    const body = profile();
    const recipe = { id: "story.split", description: "An optional media and text composition", regions: { media: { x: 0, y: 0, width: 1, height: 0.65 }, title: { x: 0.1, y: 0.7, width: 0.8, height: 0.1 }, caption: { x: 0.1, y: 0.82, width: 0.8, height: 0.1 } }, layers: ["media", "title", "caption"] };
    expect(styleProfileBodySchema.safeParse({ ...body, layout_recipes: [recipe] }).success).toBe(true);
    for (const invalid of [
      { ...recipe, layers: ["media", "title"] },
      { ...recipe, layers: ["media", "title", "caption", "caption"] },
      { ...recipe, regions: { ...recipe.regions, title: { x: 0.8, y: 0.7, width: 0.8, height: 0.1 } } },
      { ...recipe, html: "<script>active()</script>" }
    ]) expect(styleProfileBodySchema.safeParse({ ...body, layout_recipes: [invalid] }).success).toBe(false);
    expect(styleProfileBodySchema.safeParse({ ...body, layout_recipes: [recipe, recipe] }).success).toBe(false);
  });

  it("requires exact controlled fonts and a usable caption safe area", () => {
    const body = profile();
    expect(styleProfileBodySchema.safeParse({ ...body, rules: { ...body.rules, fonts: [{ kind: "packaged", id: "noto-sans-sc" }] } }).success).toBe(false);
    expect(styleProfileBodySchema.safeParse({ ...body, rules: { ...body.rules, fonts: [{ kind: "file", path: "/private/font.woff2" }] } }).success).toBe(false);
    expect(styleProfileBodySchema.safeParse({ ...body, rules: { ...body.rules, caption: { ...body.rules.caption, safe_area: { top: 0.6, bottom: 0.5, left: 0, right: 0 } } } }).success).toBe(false);
  });
});
