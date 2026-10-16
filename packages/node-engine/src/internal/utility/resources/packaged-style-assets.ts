import { defaultStyleBrand, defaultStyleLayout, styleAssetBodySchema, type StyleAssetBodyV2, type StyleProfileBody } from "@onepix/domain";

/** Split verified source values without changing historical source bytes or their digests. */
export function packagedStyleAssets(profile: StyleProfileBody): { layout: Extract<StyleAssetBodyV2, { style_type: "layout" }>; brand: Extract<StyleAssetBodyV2, { style_type: "brand" }> } {
  const colors = profile.rules.colors;
  const role = (value: string) => {
    const found = (["surface", "ink", "muted", "accent"] as const).find(key => colors[key] === value);
    if (!found) throw new TypeError("Packaged caption color has no brand role");
    return found;
  };
  const recipe = profile.layout_recipes.find(value => value.id === "onepix.authored-layout-v1");
  const title = recipe?.regions.title;
  const layout = styleAssetBodySchema.parse({ schema_version: 2, style_type: "layout", description: profile.description,
    spec: { ...structuredClone(defaultStyleLayout), mode: recipe ? "fixed" : "flow", composition: profile.rules.composition, media: profile.rules.media, typography: profile.rules.typography,
      caption: { ...profile.rules.caption, background: profile.rules.caption.background === null ? null : role(profile.rules.caption.background), text_color: role(profile.rules.caption.text_color) },
      layout_recipes: profile.layout_recipes,
      decorations: [{ id: "accent-rule", kind: "line", region: { x: title?.x ?? 0.06, y: Math.max(0.01, (title?.y ?? 0.08) - 0.015), width: Math.min(title?.width ?? 0.2, 0.2), height: 0.004 }, color: "accent", opacity: 1, border_width_px: 0, border_color: "accent", corner_radius_px: 0, placement: "above-media" }],
    } });
  const brand = styleAssetBodySchema.parse({ schema_version: 2, style_type: "brand", description: "Reusable colors and controlled font files; source media keeps its original colors.", spec: { ...structuredClone(defaultStyleBrand), colors, fonts: profile.rules.fonts, locked: profile.locked_rules.filter(value => value === "colors" || value === "fonts") } });
  if (layout.style_type !== "layout" || brand.style_type !== "brand") throw Error("Invalid packaged style split");
  return { layout, brand };
}
