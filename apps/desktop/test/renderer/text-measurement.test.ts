import { readFileSync } from "node:fs";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Painter } from "../../../../packages/node-engine/src/render-host/native-layout.js";
import { textBlock } from "../../../../packages/node-engine/src/render-host/native-text.js";

// Measure actual CJK glyphs, even when the host has no system CJK fonts.
const face = "opCaptionMeasurement";
let key: ReturnType<typeof GlobalFonts.register>;
beforeAll(() => {
  key = GlobalFonts.register(readFileSync("resources/fonts/noto-sans-sc-variable.woff2"), face);
  expect(key).toBeTruthy();
});
afterAll(() => { if (key) GlobalFonts.remove(key); });

function caption(output: { width: number; height: number }, fontSize: number, minSize: number, basis?: string) {
  const attrs = {
    "data-onepix-fit": "caption-font-1",
    "data-onepix-fit-min-size": String(minSize),
    "data-onepix-fit-max-lines": "2",
    ...(basis ? { "data-onepix-fit-basis": basis } : {}),
  };
  const painter: Painter = {
    glyphProbe: createCanvas(96, 96).getContext("2d"),
    ctx: createCanvas(output.width, output.height).getContext("2d"),
    screen: { x: 0, y: 0, ...output },
    fields: new Map([["caption", { tag: "div", content: "你终于来了。", attrs }]]),
    measured: new Map(),
    faces: new Map([["caption", face]]),
    styles: new Map(),
  };
  return () => {
    textBlock(painter, "caption", { "font-family": "caption", "font-size": fontSize + "px" }, painter.screen).draw(painter.screen);
    return painter.measured.get("caption")?.font.size_px;
  };
}

it.each([{ width: 1920, height: 1080, size: 48, min: 24 }, { width: 1280, height: 720, size: 32, min: 16 }])("accepts the compiler's short-edge caption fit floor on $width × $height", ({ width, height, size, min }) => {
  expect(caption({ width, height }, size, min, "short-edge")()).toBe(size);
});

it("keeps the ordinary width-based floor and rejects unsupported bases or unreadable minima", () => {
  const output = { width: 1920, height: 1080 };
  expect(caption(output, 48, 24)).toThrow("Measured caption fit policy is invalid");
  expect(caption(output, 48, 24, "arbitrary")).toThrow("Measured caption fit policy is invalid");
  expect(caption(output, 48, 23, "short-edge")).toThrow("Measured caption fit policy is invalid");
  expect(caption(output, 48, 43)()).toBe(48);
});
