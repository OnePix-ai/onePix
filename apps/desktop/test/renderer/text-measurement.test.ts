// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { measureTextFields } from "../../../../packages/node-engine/src/render-host/text-measurement.js";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren(); });

function caption(output: { width: number; height: number }, fontSize: number, minSize: number, basis?: string) {
  const host = document.createElement("div"), shadow = host.attachShadow({ mode: "open" });
  document.body.append(host);
  const element = document.createElement("div");
  element.textContent = "你终于来了。";
  for (const [key, value] of Object.entries({ "data-onepix-field": "caption", "data-onepix-fit": "caption-font-1", "data-onepix-fit-min-size": `${minSize}`, "data-onepix-fit-max-lines": "2", ...(basis ? { "data-onepix-fit-basis": basis } : {}) })) element.setAttribute(key, value);
  shadow.append(element);
  const rect = new DOMRect(20, 20, 200, fontSize);
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue(rect);
  vi.spyOn(document, "createRange").mockReturnValue({ selectNodeContents: () => undefined, getClientRects: () => [rect] } as unknown as Range);
  vi.stubGlobal("getComputedStyle", () => ({ fontFamily: "sans-serif", fontSize: `${fontSize}px`, fontWeight: "400", visibility: "visible", opacity: "1", overflowX: "visible", overflowY: "visible" }));
  Object.defineProperty(document, "fonts", { configurable: true, value: { status: "loaded", check: () => true } });
  return () => measureTextFields(shadow, ["caption"], { caption: element.textContent! }, output);
}

it.each([{ width: 1920, height: 1080, size: 48, min: 24 }, { width: 1280, height: 720, size: 32, min: 16 }])("accepts the compiler's short-edge caption fit floor on $width × $height", ({ width, height, size, min }) => {
  expect(caption({ width, height }, size, min, "short-edge")()[0]?.font.size_px).toBe(size);
});

it("keeps the ordinary width-based floor and rejects unsupported bases or unreadable minima", () => {
  const output = { width: 1920, height: 1080 };
  expect(caption(output, 48, 24)).toThrow("Measured caption fit policy is invalid");
  expect(caption(output, 48, 24, "arbitrary")).toThrow("Measured caption fit policy is invalid");
  expect(caption(output, 48, 23, "short-edge")).toThrow("Measured caption fit policy is invalid");
  expect(caption(output, 48, 43)()[0]?.font.size_px).toBe(48);
});
