import { defaultStyleBrand, defaultStyleLayout, styleAssetBodySchema } from "@onepix/domain";

/** Local typography only: source footage, authored motion and timing remain unchanged. */
export function shortDramaStyle(orientation: "portrait" | "landscape" | "adaptive") {
  const landscape = orientation === "landscape";
  const name = orientation === "adaptive" ? "短剧 · 自适应（默认）" : landscape ? "短剧 · 横版" : "短剧 · 竖版";
  const summary = "全幅画面，无常驻标题与装饰线；底部居中白色字幕配轻薄深色底，保持角色与镜头本色。";
  const layout = styleAssetBodySchema.parse({
    schema_version: 2, style_type: "layout", description: summary,
    spec: {
      ...structuredClone(defaultStyleLayout),
      title_visible: false, typography_scale: "short-edge",
      title_background: null, decorations: [], logo: null,
      composition: { density: "balanced", text_align: "center" },
      media: { fit: "cover", position: "center", corner_radius_px: 0 },
      typography: {
        ...defaultStyleLayout.typography, body_size_px: landscape ? 44 : 48,
        body_line_height: 1.35,
        panel: { schema_version: 1, horizontal_padding_em: 0.4, vertical_padding_em: 0.18,
          height: "content", title_anchor: "bottom", caption_anchor: "top" },
      },
      caption: { safe_area: { top: 0.05, right: landscape ? 0.1 : 0.06,
        bottom: orientation === "portrait" ? 0.1 : 0.08, left: landscape ? 0.1 : 0.06 },
        max_lines: 2, background: "surface", text_color: "ink" },
    },
  });
  const brand = styleAssetBodySchema.parse({ schema_version: 2, style_type: "brand", description: summary,
    spec: { ...structuredClone(defaultStyleBrand), colors: { surface: "#171717", ink: "#FFFFFF", muted: "#FFFFFF", accent: "#FFFFFF" } },
  });
  if (layout.style_type !== "layout" || brand.style_type !== "brand") throw Error("Invalid short-drama style");
  return { name, summary, layout, brand };
}
