import { missingGlyphMessage } from "@onepix/media";
import { contentInsets, inset, length, panel, path, positioned, type Painter, type Rect, type Style } from "./native-layout.js";

const graphemes = new Intl.Segmenter("zh", { granularity: "grapheme" });
const words = new Intl.Segmenter("zh", { granularity: "word" });
const closing = /^[，。、！？：；》」』】）”’…,.!?:;)]/u;
const opening = /[《「『【（“‘(]$/u;

type Line = { value: string; extent: number };

/** Keep authored breaks. For short, naturally wrapped headings prefer a
 * balanced pair of lines and break on a word boundary when possible. */
function balanceHeading(text: string, width: number, measure: (value: string) => number): Line[] | undefined {
  const boundaries = new Set(Array.from(words.segment(text), word => word.index));
  let best: Line[] | undefined;
  let score = Infinity;
  for (const {index} of graphemes.segment(text)) {
    if (!index) continue;
    const a = text.slice(0, index), b = text.slice(index);
    if (closing.test(b) || opening.test(a)) continue;
    const left = measure(a), right = measure(b);
    if (left > width || right > width) continue;
    const cost = Math.abs(left - right) + (boundaries.has(index) ? 0 : width / 4);
    if (cost < score) {
      score = cost;
      best = [{ value: a, extent: left }, { value: b, extent: right }];
    }
  }
  return best;
}

function fitLimits(painter: Painter, field: string, size: number, attrs: Style) {
  const policy = attrs["data-onepix-fit"];
  if (policy === undefined) return { min: size, lines: 256 };
  const min = Number(attrs["data-onepix-fit-min-size"]);
  const lines = Number(attrs["data-onepix-fit-max-lines"]);
  const basis = attrs["data-onepix-fit-basis"] ?? "width";
  const { width, height } = painter.screen;
  const reference = basis === "width" ? width : Math.min(width, height);
  const floor = Math.min(size, Math.max(Math.ceil(size / 2), Math.ceil(24 * reference / 1080)));
  if (field !== "caption" || policy !== "caption-font-1" || !["short-edge", "width"].includes(basis) ||
      !Number.isInteger(size) || !Number.isInteger(min) || min < floor || min > size ||
      !Number.isInteger(lines) || lines < 1 || lines > 8) throw new TypeError("Measured caption fit policy is invalid");
  return { min, lines };
}

function outside(box: Rect, bound: Rect) {
  return bound.x < box.x - 1 || bound.y < box.y - 1 ||
    bound.x + bound.width > box.x + box.width + 1 || bound.y + bound.height > box.y + box.height + 1;
}

// Core Text smooths the edge of dark type more heavily than pale type.
// Reproduce the optical weight on a transparent Skia surface without changing
// advances or the installed face. Authored outlines have their own stroke.
function catalogSmoothing(color: string, size: number) {
  if (process.platform !== "darwin" || !/^#[a-f0-9]{6}$/i.test(color)) return 0;
  const rgb = Number.parseInt(color.slice(1), 16);
  const luma = ((rgb >> 16) * 0.2126 + (rgb >> 8 & 255) * 0.7152 + (rgb & 255) * 0.0722) / 255;
  return Math.min(size / 32, 1) * (1 - luma * 0.75);
}

// Skia will silently draw .notdef for unsupported characters. The binding
// exposes no glyph IDs. Compare against a Unicode noncharacter rendered
// with this field's exact face chain. Advance alone cannot distinguish a
// missing character from a full-width CJK glyph or a literal square.
function checkGlyphs(probe: Painter["glyphProbe"], text: string) {
  const { width, height } = probe.canvas;
  function raster(char: string) {
    probe.clearRect(0, 0, width, height);
    probe.fillText(char, 16, 64);
    return probe.getImageData(0, 0, width, height).data;
  }
  const sentinel = "\u{10FFFF}";
  const absent = probe.measureText(sentinel);
  let pattern: ReturnType<typeof raster> | undefined;
  // This field-local set never crosses fonts or jobs. The text length is
  // bounded before normalization. Selectors and joiners have no independent ink.
  const seen = new Set<string>();
  for (const char of text.normalize("NFC")) {
    if (seen.has(char) || /[\s\p{Cc}\p{Default_Ignorable_Code_Point}]/u.test(char)) continue;
    seen.add(char);
    const metrics = probe.measureText(char);
    if (metrics.width !== absent.width || metrics.actualBoundingBoxAscent !== absent.actualBoundingBoxAscent ||
        metrics.actualBoundingBoxDescent !== absent.actualBoundingBoxDescent ||
        metrics.actualBoundingBoxLeft !== absent.actualBoundingBoxLeft ||
        metrics.actualBoundingBoxRight !== absent.actualBoundingBoxRight) continue;
    const missing = pattern ??= raster(sentinel);
    if (raster(char).every((value, i) => value === missing[i])) throw new TypeError(missingGlyphMessage);
  }
}

/** Layout and paint share glyph metrics, including the exact font selected by the fit policy. */
export function textBlock(painter: Painter, field: string, style: Style, region: Rect, literal?: string) {
  const { ctx, faces, screen } = painter;
  const target = painter.fields.get(field);
  const content = literal ?? target?.content;
  if (content === undefined) throw new TypeError("Missing template text binding: " + field);
  const original = length(style["font-size"], 16);
  if (original < 1 || original > 256 || content.length > 20_000) throw new TypeError("Unsupported text size");
  const limit = fitLimits(painter, field, original, target?.attrs ?? {});
  const parts = (style["font-family"] ?? "sans-serif").split(",").map(name => name.trim().replace(/^["']|["']$/g, ""));
  const aliases = parts.map(name => faces.get(name)).filter(Boolean);
  if (!aliases.length && faces.size) throw new TypeError("Declared font family was not loaded");
  const family = aliases.join(", ") || "sans-serif";
  // Gallery faces are installed at the individual weights declared in the
  // manifest. Standalone text planes support explicit variable-weight styling.
  const installed = parts.map(part => painter.catalogFaceWeights?.get(part)).find(Boolean);
  const weight = installed !== undefined ? String(installed) : style["font-weight"] ?? "400";
  const italic = style["font-style"] === "italic" ? "italic " : "";
  const vertical = style["writing-mode"] === "vertical-rl";
  const [strokeWidth, strokeColor] = style["-webkit-text-stroke"]?.split(/\s+/) ?? [];
  const stroke = length(strokeWidth);
  const padding = contentInsets(style);
  const area = inset(region, padding);
  const text = style["text-transform"] === "uppercase" ? content.toUpperCase() : content;
  const letters = Array.from(graphemes.segment(text.replace(/\r\n?/g, "\n")), g => g.segment);

  function applyFont(size: number, context = ctx) {
    // The native CSS shorthand parser treats weights such as 760 as a
    // font-size. Use a standard weight here and the exact variable axis below.
    const numericWeight = Number(weight);
    const shorthand = Number.isFinite(numericWeight) ? Math.min(9, Math.max(1, Math.round(numericWeight / 100))) * 100 : weight;
    context.font = italic + shorthand + " " + size + "px " + family;
    if (/^\d+$/.test(weight)) context.fontVariationSettings = '"wght" ' + weight;
    context.letterSpacing = vertical ? "0px" : length(style["letter-spacing"], 0, size) + "px";
    context.textAlign = "left";
    context.textBaseline = "alphabetic";
  }

  applyFont(48, painter.glyphProbe);
  checkGlyphs(painter.glyphProbe, text);

  function layout(size: number) {
    applyFont(size);
    const height = length(style["line-height"], 1.2) * size;
    const advance = size + length(style["letter-spacing"], 0, size);
    const maxWidth = Math.min(area.width, length(style["max-width"], area.width, size));
    const available = vertical ? area.height : maxWidth;
    let lines: Line[] = [];
    let value = "", extent = 0;
    const flush = () => {
      if (lines.length >= 256) throw new TypeError("Measured text exceeds the layout evidence limit");
      lines.push({ value, extent });
      value = "";
      extent = 0;
    };
    for (const letter of letters) {
      if (letter === "\n") {
        flush();
        continue;
      }
      let next = vertical ? extent + advance : ctx.measureText(value + letter).width;
      if (value && next > available + 0.01) {
        // Move the preceding grapheme as well, so punctuation cannot be
        // stranded at the beginning of the next line.
        let carry = "";
        if (!vertical && (closing.test(letter) || opening.test(value))) {
          const last = graphemes.segment(value).containing(value.length - 1);
          if (last?.index && ctx.measureText(last.segment + letter).width <= available) {
            carry = last.segment;
            value = value.slice(0, last.index);
            extent = ctx.measureText(value).width;
          }
        }
        flush();
        value = carry;
        next = vertical ? advance : ctx.measureText(carry + letter).width;
      }
      value += letter;
      extent = next;
    }
    if (value || !lines.length) flush();
    if (!painter.catalogFaceWeights && !vertical && (field === "title" || field === "opening" || field === "ending") &&
        lines.length === 2 && text.length <= 96 && !/[\r\n]/.test(text)) {
      lines = balanceHeading(text, available, value => ctx.measureText(value).width) ?? lines;
    }
    const longest = Math.max(...lines.map(l => l.extent));
    const width = vertical ? lines.length * height : longest;
    const blockHeight = vertical ? longest : lines.length * height;
    // Line-height can extend into bottom padding. Only the outer box clips
    // the last line, including the outline when there is one.
    const overflow = width > maxWidth + 0.5 || blockHeight > area.height + padding.bottom - stroke / 2 + 0.5;
    return { lines, height, width, blockHeight, advance, overflow, size };
  }

  let selected = layout(original);
  // Choose the largest readable caption that fits. Failure at the floor is
  // reported as layout evidence; the existing style validator rejects it.
  let low = limit.min, high = original - 1;
  if (low <= high && (selected.overflow || selected.lines.length > limit.lines)) {
    selected = layout(low);
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      const next = layout(mid);
      if (next.overflow || next.lines.length > limit.lines) high = mid - 1;
      else {
        selected = next;
        low = mid + 1;
      }
    }
  }
  const { lines, height, width, blockHeight, advance, size } = selected;
  return {
    height: blockHeight + padding.top + padding.bottom, width: width + padding.left + padding.right,
    draw(box: Rect) {
      const bounds: Rect[] = [];
      const inner = inset(box, padding);
      const enabled = style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) !== 0;
      ctx.save();
      if (!enabled) ctx.globalAlpha = 0;
      else if (style.opacity) ctx.globalAlpha = Number(style.opacity);
      panel(ctx, box, style);
      path(ctx, box, style);
      ctx.clip();
      applyFont(size);
      ctx.fillStyle = style.color ?? "black";
      const outline = stroke || (painter.catalogFaceWeights ? catalogSmoothing(ctx.fillStyle, size) : 0);
      ctx.lineJoin = "round";
      ctx.lineWidth = outline || 1;
      ctx.strokeStyle = strokeColor ?? ctx.fillStyle;
      function paint(value: string, x: number, y: number) {
        if (outline) ctx.strokeText(value, x, y);
        ctx.fillText(value, x, y);
      }
      for (const [index, line] of lines.entries()) {
        if (vertical) {
          const x = inner.x + inner.width - (index + 1) * height;
          let cy = inner.y + advance / 2;
          for (const {segment} of graphemes.segment(line.value)) {
            const m = ctx.measureText(segment);
            paint(segment, x + (height - m.width) / 2, cy + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2);
            cy += advance;
          }
          bounds.push({ x, y: inner.y, width: height, height: line.extent });
        } else {
          const align = style["text-align"];
          const x = inner.x + (inner.width - line.extent) * (align === "center" ? 0.5 : align === "right" ? 1 : 0);
          const y = inner.y + index * height;
          const m = ctx.measureText(line.value);
          // A line's baseline follows the face, not the ink of whichever
          // glyphs happen to be present (punctuation, numbers or CJK).
          const offset = (height + m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / 2;
          const baseline = painter.catalogFaceWeights ? Math.floor(y) + Math.floor(offset) : y + offset;
          paint(line.value, x, baseline);
          bounds.push({ x, y, width: line.extent, height });
        }
      }
      ctx.restore();
      if (literal === undefined) painter.measured.set(field, {
        box, bounds, field, content,
        font: { ready: true, size_px: size, family: parts.join(", "), weight },
        visible: enabled && !!content.trim() && style.color !== "transparent" && bounds.some(b => b.width > 0 && b.height > 0),
        overflow: selected.overflow || bounds.some(bound => outside(box, bound) || outside(screen, bound)),
      });
    },
  };
}

export function paintPlanes(painter: Painter) {
  const body = painter.styles.get("body") ?? {};
  panel(painter.ctx, painter.screen, body);
  for (const [field, target] of painter.fields) {
    if (target.tag === "img") throw new TypeError("Unsupported image layout");
    const style = { ...painter.styles.get(target.tag), ...painter.styles.get("." + target.attrs.class) };
    const box = positioned(painter.screen, style);
    const block = textBlock(painter, field, style, box);
    if (style.height === "auto") {
      const shrink = Math.max(0, box.height - block.height);
      box.height -= shrink;
      if (style.top === "auto" && style.bottom) box.y += shrink;
    }
    block.draw(box);
  }
}
