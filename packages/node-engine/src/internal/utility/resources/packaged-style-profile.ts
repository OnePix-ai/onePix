import { defaultRenderStyleIntent, defaultRenderStyleSpec, styleProfileBodySchema, type StyleProfileBody } from "@onepix/domain";
import type { ProductionTemplateDefinition } from "../../../../../../resources/template-sources/catalog.js";
import { packagedStyleVisuals } from "./packaged-style-visuals.js";

/** Preserve authored scene geometry and readable text, without imposing a film strategy. */
export function packagedStyleProfile(definition: ProductionTemplateDefinition, description: string): StyleProfileBody {
  const visual = packagedStyleVisuals[definition.variant];
  if (!visual) throw new TypeError("A packaged style requires its authored visual profile");
  const region = ([x, y, width, height]: readonly [number, number, number, number]) => ({ x, y, width, height });
  const [x, y, width, height] = visual.copy;
  return styleProfileBodySchema.parse({
    schema_version: 1, description,
    guidance: {
      intent: { ...defaultRenderStyleIntent, use_cases: [definition.composition] },
      reference_images: [],
      motion: { amount: "unspecified", transition: "unspecified", rationale: "Select movement for the actual shot and its approved plan" },
    },
    rules: {
      ...structuredClone(defaultRenderStyleSpec),
      colors: { accent: definition.accent.toUpperCase(), ink: visual.ink, muted: visual.muted, surface: visual.surface },
      composition: { density: "balanced", text_align: visual.align },
      media: { fit: "cover", position: "center", corner_radius_px: visual.radius },
      typography: {
        ...defaultRenderStyleSpec.typography, title_size_px: visual.titleSize, body_size_px: visual.bodySize,
        title_weight: 750, title_line_height: 1.08, body_line_height: 1.55,
        panel: { schema_version: 1, horizontal_padding_em: 0.3, vertical_padding_em: 0.2,
          height: "content", title_anchor: "bottom", caption_anchor: "top" },
      },
      fonts: [
        { kind: "packaged", id: "noto-sans", digest: "086bfcad0e112af1c9ac0cdea1744dfb11dfdda61906ceee1b32439437096add" },
        { kind: "packaged", id: "noto-sans-sc", digest: "a5822f9d6ef83d113dd94741221c16ba7a321f63033a02bd164968188995d547" },
      ],
      caption: { safe_area: { top: 0.02, right: 0.02, bottom: 0.02, left: 0.02 },
        max_lines: 3, background: visual.surface, text_color: visual.muted },
    },
    locked_rules: [],
    layout_recipes: [{ id: "onepix.authored-layout-v1", description: definition.summary,
      regions: {
        media: region(visual.media),
        title: { x, y, width, height: height * 0.65 },
        caption: { x, y: y + height * 0.7, width, height: height * 0.3 },
      }, layers: ["media", "title", "caption"],
    }],
  });
}
