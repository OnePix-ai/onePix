import { createCanvas, loadImage } from "@napi-rs/canvas";
import { describe, expect, it } from "vitest";
import { paintCatalog } from "../src/render-host/native-catalog.js";
import type { Painter, Style } from "../src/render-host/native-layout.js";

async function render(figure: Style, position = "center center") {
  const source = createCanvas(24, 16);
  const brush = source.getContext("2d");
  brush.fillStyle = "#00ff00";
  brush.fillRect(0, 0, 24, 16);
  brush.fillStyle = "#ff0000";
  brush.fillRect(0, 0, 4, 16);
  brush.fillStyle = "#0000ff";
  brush.fillRect(20, 0, 4, 16);
  const image = await loadImage(source.toBuffer("image/png"));
  const screen = { x: 0, y: 0, width: 24, height: 180 };
  const ctx = createCanvas(screen.width, screen.height).getContext("2d");
  const painter: Painter = {
    glyphProbe: createCanvas(96, 96).getContext("2d"),
    ctx, screen, faces: new Map(), measured: new Map(),
    fields: new Map(["brand", "index", "title", "text", "author", "describe"]
      .map(field => [field, {tag: "div", attrs: {}, content: ""}])),
    styles: new Map<string, Style>([
      [".onepix-canvas", { "grid-template": "24px 1fr 24px / 1fr", "font-family": "sans-serif", color: "#111111" }],
      [".onepix-visual", { "grid-area": "1 / 1", ...figure }],
      [".onepix-visual img", { "object-fit": "cover", "object-position": position }],
      [".onepix-copy", { "grid-area": "2 / 1" }],
      [".onepix-footer", { "grid-area": "3 / 1" }],
    ]),
  };
  paintCatalog(painter, image);
  return (x: number, y: number) => [...ctx.getImageData(x, y, 1, 1).data];
}

describe("native catalog image placement", () => {
  it("fits inside the figure's content rectangle before painting its bottom border", async () => {
    const pixel = await render({"border-bottom": "8px solid #ffff00"});
    expect(pixel(1, 7)).toEqual([255, 0, 0, 255]);
    expect(pixel(22, 7)).toEqual([0, 0, 255, 255]);
    expect(pixel(12, 15)).toEqual([0, 255, 0, 255]);
    expect(pixel(12, 16)).toEqual([255, 255, 0, 255]);
  });

  it("uses the remaining horizontal space for percentage object positions", async () => {
    const left = await render({}, "0% center");
    const right = await render({}, "100% center");
    expect(left(1, 12)).toEqual([255, 0, 0, 255]);
    expect(right(22, 12)).toEqual([0, 0, 255, 255]);
    expect(left(22, 12)).toEqual(right(1, 12));
  });

  it("clips the figure's contents after sizing the image and supports grayscale", async () => {
    const pixel = await render({"clip-path": "inset(0 25% 0 0)", filter: "grayscale(1)"});
    const [r,g,b,a] = pixel(10, 10);
    expect(r).toBe(g);
    expect(g).toBe(b);
    expect(a).toBe(255);
    expect(pixel(19, 10)[3]).toBe(0);
  });
});
