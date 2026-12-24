import type { Image } from "@napi-rs/canvas";
import { contentInsets, inset, length, panel, path, positioned, spacing, type Painter, type Rect, type Style } from "./native-layout.js";
import { textBlock } from "./native-text.js";

// Each production grid uses fixed pixel tracks and one flexible track per axis.
function tracks(template: string, size: number) {
  const parts = template.trim().split(/\s+/);
  if (parts.filter(part => part === "1fr").length !== 1) throw new TypeError("Invalid grid template");
  const flexible = parts.reduce((n, part) => part === "1fr" ? n : n - length(part), size);
  if (flexible < 0) throw new TypeError("Invalid grid size");
  const offsets = [0];
  for (const part of parts) offsets.push(offsets.at(-1)! + (part === "1fr" ? flexible : length(part)));
  return offsets;
}

function grid(template: string, screen: Rect) {
  const [rows, columns] = template.split("/");
  if (!rows || !columns) throw new TypeError("Missing template tracks");
  const y = tracks(rows, screen.height), x = tracks(columns, screen.width);
  return (style: Style) => {
    const [r = 0, c = 0, bottom = r + 1, right = c + 1] = (style["grid-area"] ?? "").split("/").map(Number);
    const box = {x: x[c - 1]!, y: y[r - 1]!, width: x[right - 1]! - x[c - 1]!, height: y[bottom - 1]! - y[r - 1]!};
    if (!(box.width > 0 && box.height > 0)) throw new TypeError("Invalid template area");
    box.width = length(style.width, box.width, box.width);
    const shift = /^translate([XY])\((.+)\)$/.exec(style.transform ?? "");
    if (shift) box[shift[1] === "X" ? "x" : "y"] += length(shift[2]);
    return inset(box, spacing(style, "margin"));
  };
}

function cover(painter: Painter, image: Image, box: Rect, style: Style) {
  const {ctx, styles} = painter;
  // The grid gives us the figure's border box. Its 100% × 100% image
  // resolves against the content box, before any clip-path is applied.
  const content = inset(box, contentInsets(style));
  const [x, y] = styles.get(".onepix-visual img")?.["object-position"]?.split(" ") ?? [];
  const fraction = (p?: string) => !p || p === "center" ? 0.5 : length(p, 0, 1);
  const scale = Math.max(content.width / image.width, content.height / image.height);
  const width = image.width * scale, height = image.height * scale;
  const clip = style["clip-path"]?.match(/^inset\(0 (\d+%) 0 0\)$/);
  ctx.save();
  path(ctx, {...box, width: box.width - length(clip?.[1], 0, box.width)}, style);
  ctx.clip();
  ctx.globalAlpha = length(style.opacity, 1);
  panel(ctx, box, style);
  ctx.save();
  ctx.beginPath();
  ctx.rect(content.x, content.y, content.width, content.height);
  ctx.clip();
  if (style.filter === "grayscale(1)") ctx.filter = style.filter;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, content.x + (content.width - width) * fraction(x), content.y + (content.height - height) * fraction(y), width, height);
  ctx.restore();
  const mask = styles.get(".onepix-visual::after");
  if (mask) panel(ctx, positioned(box, mask), mask);
  ctx.restore();
}

function pair(painter: Painter, box: Rect, first: string, second: string, style: Style, secondStyle: Style = {}) {
  const extra = {...style, ...secondStyle};
  const gap = length(style.gap);
  const inner = inset(box, contentInsets(style));
  const plain = { ...style, padding: "0", "padding-bottom": "0", "border-bottom": "" };
  const fit = (field: string, props: Style, width: number) => textBlock(painter, field, props, {...inner, width});
  const b = fit(second, {...plain, ...secondStyle}, Math.max(inner.width / 2, inner.width - gap - 100));
  const a = fit(first, plain, Math.max(0, inner.width - gap - b.width));
  const height = Math.max(a.height, b.height) + box.height - inner.height;
  const centered = style["justify-content"] === "center";
  const start = centered ? Math.max(0, inner.width - a.width - gap - b.width) / 2 : 0;
  const end = extra["grid-template-columns"] === "1fr 120px" ? 120 - b.width : start;
  return {
    height,
    draw(rect: Rect) {
      panel(painter.ctx, rect, style);
      const drawBox = inset(rect, contentInsets(style));
      const cy = drawBox.y + drawBox.height / 2;
      a.draw({x: drawBox.x + start, y: cy - a.height / 2, width: a.width, height: a.height});
      b.draw({x: drawBox.x + drawBox.width - end - b.width, y: cy - b.height / 2, width: b.width, height: b.height});
    },
  };
}

function copy(painter: Painter, area: Rect, style: Style, typography: Style) {
  const {ctx, styles} = painter;
  const inner = inset(area, contentInsets(style));
  const kickerStyle = {...typography, ...styles.get(".onepix-kicker")};
  const unpinned = kickerStyle.position !== "absolute";
  const kicker = pair(painter, unpinned ? inner : positioned(area, kickerStyle), "brand", "index", kickerStyle,
    styles.get(".onepix-index"));
  const lead = unpinned ? kicker.height + spacing(kickerStyle, "margin").bottom : 0;
  const quoteStyle = styles.get(".onepix-copy h1::before");
  const quote = quoteStyle && textBlock(painter, "", {...typography, ...quoteStyle}, inner, "“");
  const quoteHeight = length(quoteStyle?.height);
  const bodyStyle = {...typography, ...styles.get(".onepix-text")};
  const gap = spacing(bodyStyle, "margin").top;
  const header = {...typography, ...styles.get(".onepix-copy h1")};
  const title = textBlock(painter, "title", header, inner);
  const text = textBlock(painter, "text", bodyStyle, inner);
  const content = lead + quoteHeight + title.height + gap + text.height;
  const spare = inner.height - content;
  const offset = spare * (style["align-self"] === "end" ? 1 : 0.5);
  const box = style["align-self"] === "stretch" ? area : {...area, y: area.y + offset, height: area.height - spare};
  panel(ctx, box, style);
  for (const selector of [".onepix-copy::before", ".onepix-copy::after"]) {
    const decoration = styles.get(selector);
    if (decoration) panel(ctx, positioned(box, decoration), decoration);
  }
  let y = inner.y + offset;
  kicker.draw(unpinned ? {...inner, y, height: kicker.height} : {...positioned(box, kickerStyle), height: kicker.height});
  y += lead;
  if (quote) {
    quote.draw({...inner, y, height: quote.height});
    y += quoteHeight;
  }
  title.draw({...inner, y, height: title.height});
  text.draw({...inner, y: y + title.height + gap, height: text.height});
}

export function paintCatalog(painter: Painter, visual?: Image) {
  const { ctx, styles, screen } = painter;
  const root = styles.get(".onepix-canvas")!;
  const template = root["grid-template"];
  if (!template || !visual) throw new TypeError("A catalog layout requires a visual and grid");
  const area = grid(template, screen);
  const typography = { "font-family": root["font-family"]!, color: root.color! };
  panel(ctx, screen, root);
  const figure = styles.get(".onepix-visual")!;
  cover(painter, visual, area(figure), figure);
  const section = styles.get(".onepix-copy")!;
  copy(painter, area(section), section, { ...typography, "text-align": section["text-align"] ?? "left" });
  const footer = {...typography, ...styles.get(".onepix-footer")};
  const foot = area(footer);
  pair(painter, foot, "author", "describe", footer).draw(foot);
  const marker = styles.get(".onepix-pixel");
  if (marker) panel(ctx, positioned(screen, marker), marker);
}
