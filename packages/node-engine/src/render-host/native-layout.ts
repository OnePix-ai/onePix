import type { SKRSContext2D } from "@napi-rs/canvas";
import type { RenderTextMeasurement } from "@onepix/media";

export type Rect = RenderTextMeasurement["box"];
export type Style = Readonly<Record<string, string>>;
export type Styles = ReadonlyMap<string, Style>;

export interface Field {
  readonly attrs: Style;
  readonly tag: string;
  readonly content: string;
}

export interface Painter {
  readonly ctx: SKRSContext2D;
  readonly glyphProbe: SKRSContext2D;
  readonly screen: Rect;
  readonly faces: ReadonlyMap<string, string>;
  readonly catalogFaceWeights?: ReadonlyMap<string, number>;
  readonly styles: Styles;
  readonly fields: ReadonlyMap<string, Field>;
  readonly measured: Map<string, RenderTextMeasurement>;
}

export function length(value: string | undefined, fallback = 0, basis = 0): number {
  if (!value || value === "auto") return fallback;
  if (!/^-?(?:\d+(?:\.\d+)?|\.\d+)(?:px|em|%)?$/.test(value)) throw new TypeError("Unsupported template length");
  const n = Number.parseFloat(value);
  const result = value.endsWith("%") ? n * basis / 100 : value.endsWith("em") ? n * basis : n;
  if (!Number.isFinite(result) || Math.abs(result) > 65536) throw new TypeError("Invalid template length");
  return result;
}

export function spacing(style: Style, name: "margin" | "padding") {
  const [t, r = t, b = t, l = r] = style[name]?.split(/\s+/) ?? [];
  return {
    left: length(style[name + "-left"] ?? l), top: length(style[name + "-top"] ?? t),
    right: length(style[name + "-right"] ?? r), bottom: length(style[name + "-bottom"] ?? b),
  };
}

/** CSS border-box content starts after both the border and padding. */
export function contentInsets(style: Style) {
  const edges = spacing(style, "padding");
  for (const side of ["left", "top", "right", "bottom"] as const) {
    const border = style["border-" + side] ?? style.border;
    edges[side] += length(border?.split(/\s+/)[0]);
  }
  return edges;
}

export function inset(box: Rect, edges: ReturnType<typeof spacing>): Rect {
  return {
    x: box.x + edges.left, y: box.y + edges.top,
    width: Math.max(0, box.width - edges.left - edges.right),
    height: Math.max(0, box.height - edges.top - edges.bottom),
  };
}

export function positioned(screen: Rect, style: Style): Rect {
  const width = length(style.width, screen.width, screen.width);
  const height = length(style.height === "auto" ? style["max-height"] : style.height, screen.height, screen.height);
  return {
    x: screen.x + length(style.left, style.right ? screen.width - width - length(style.right) : 0, screen.width),
    y: screen.y + length(style.top, style.bottom ? screen.height - height - length(style.bottom) : 0, screen.height),
    width, height,
  };
}

export function path(ctx: SKRSContext2D, box: Rect, style: Style) {
  ctx.beginPath();
  ctx.roundRect(box.x, box.y, box.width, box.height, length(style["border-radius"]));
}

export function panel(ctx: SKRSContext2D, box: Rect, style: Style) {
  ctx.save();
  const angle = /^rotate\((-?\d+)deg\)$/.exec(style.transform ?? "");
  if (angle) {
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    ctx.translate(x, y);
    ctx.rotate(Number(angle[1]) * Math.PI / 180);
    ctx.translate(-x, -y);
  }
  path(ctx, box, style);
  ctx.clip();
  if (style["backdrop-filter"] === "blur(22px)") {
    ctx.filter = style["backdrop-filter"];
    ctx.drawImage(ctx.canvas, 0, 0);
    ctx.filter = "none";
  }
  const background = style.background ?? style["background-color"];
  if (background && background !== "transparent") {
    ctx.fillStyle = background;
    ctx.fillRect(box.x, box.y, box.width, box.height);
  }
  for (const side of ["", "-left", "-right", "-top", "-bottom"]) {
    const border = style["border" + side];
    if (!border) continue;
    const [width, , color] = border.split(/\s+/);
    const thickness = length(width);
    ctx.fillStyle = ctx.strokeStyle = color ?? "black";
    if (!side) {
      ctx.lineWidth = thickness * 2;
      ctx.stroke();
    } else {
      ctx.fillRect(box.x + (side === "-right" ? box.width - thickness : 0),
        box.y + (side === "-bottom" ? box.height - thickness : 0),
        side === "-right" || side === "-left" ? thickness : box.width,
        side === "-top" || side === "-bottom" ? thickness : box.height);
    }
  }
  ctx.restore();
}
