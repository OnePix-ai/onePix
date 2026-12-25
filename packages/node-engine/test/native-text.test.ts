import { readFileSync } from "node:fs";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Painter, Style } from "../src/render-host/native-layout.js";
import { textBlock } from "../src/render-host/native-text.js";

describe("native typography", () => {
  const face = "opTestTypography";
  let key: ReturnType<typeof GlobalFonts.register>;
  beforeAll(() => {
    key = GlobalFonts.register(readFileSync("resources/fonts/noto-sans-sc-variable.woff2"), face);
    expect(key).toBeTruthy();
  });
  afterAll(() => { if (key) GlobalFonts.remove(key); });

  function layout(field: string, content: string, width: number, attrs: Style = {}, style: Style = {}) {
    const screen = {x: 0, y: 0, width: 1080, height: 1920};
    const painter: Painter = {
      glyphProbe: createCanvas(96, 96).getContext("2d"),
      ctx: createCanvas(screen.width, screen.height).getContext("2d"), screen,
      faces: new Map([["test", face]]), styles: new Map(), measured: new Map(),
      fields: new Map([[field, {content, attrs, tag: "div"}]]),
    };
    const region = {...screen, width, height: 300};
    textBlock(painter, field, { "font-family": "test", "font-size": "48px", "font-weight": "760", ...style }, region).draw(region);
    return painter.measured.get(field)!;
  }

  it("balances a short title without orphaning its last character and respects explicit line breaks", () => {
    const title = layout("title", "木木与小小王国", 300);
    expect(title.bounds).toHaveLength(2);
    expect(title.bounds.map(b => b.width).sort((a,b) => a - b)).toEqual([144, 192]);
    const exact = layout("title", "木木与小小王\n国", 300);
    expect(exact.bounds.map(b => b.width)).toEqual([288, 48]);
  });

  it("keeps closing punctuation with the preceding dialogue", () => {
    const caption = layout("caption", "这么高，我怎么去呀？", 144);
    expect(caption.bounds[0]!.width).toBe(96);
  });

  it("distinguishes unassigned glyphs from authored symbols, accents, variation selectors and line breaks", () => {
    const valid = "木木\uFE0F，☀\uFE0E\r\nCafe\u0301 □";
    expect(layout("caption", valid, 430)).toMatchObject({ content: valid, visible: true, overflow: false });
    expect(() => layout("caption", "木木\u0378", 430)).toThrow(/missing glyph/i);
  });

  it("uses the largest readable size for short lines and does not conceal unresolved overflow", () => {
    const attrs = { "data-onepix-fit": "caption-font-1", "data-onepix-fit-min-size": "24", "data-onepix-fit-max-lines": "2" };
    const normal = layout("caption", "木木与小小王国", 144, attrs);
    expect(normal.font.size_px).toBe(36);
    expect(normal.bounds).toHaveLength(2);
    const excess = layout("caption", "木木".repeat(10), 144, attrs);
    expect(excess.font.size_px).toBe(24);
    expect(excess.bounds.length).toBeGreaterThan(2);
    expect(() => layout("caption", "木木", 144, {...attrs, "data-onepix-fit-min-size": "23"})).toThrow("fit policy");
  });
});
