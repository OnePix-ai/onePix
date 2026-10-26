import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { CREATOR_OBSERVE_SCRIPT, creatorActionScript } from "../../src/main/creator-browser-scripts.js";

function coordinateResult(kind: "link" | "expand" | "role-canvas") {
  const canvasAttributes: Record<string, string> = kind === "role-canvas"
    ? { role: "button", "aria-expanded": "false", "aria-controls": "details" }
    : {};
  const canvas = {
    tagName: "CANVAS", isConnected: true, disabled: false, innerText: "Chart",
    getAttribute(name: string) { return canvasAttributes[name] ?? null; },
    hasAttribute(name: string) { return name in canvasAttributes; },
    getClientRects: () => [1], closest: () => null, contains: () => false,
  };
  const ancestor = kind === "role-canvas" ? undefined : {
    tagName: kind === "link" ? "A" : "BUTTON", isConnected: true, disabled: false,
    innerText: kind === "link" ? "Next" : "Expand", href: "https://fixture.example/next",
    getAttribute(name: string) { return kind === "expand" ? ({ "aria-expanded": "false", "aria-controls": "details" } as Record<string, string>)[name] ?? null : null; },
    hasAttribute(name: string) { return kind === "expand" && (name === "aria-expanded" || name === "aria-controls"); },
    getClientRects: () => [1], closest: () => null, contains: (hit: unknown) => hit === canvas,
  };
  const elements = ancestor ? [ancestor, canvas] : [canvas];
  const context = {
    document: {
      title: "Fixture", body: { innerText: "Chart" }, elementFromPoint: () => canvas,
      querySelectorAll: (selector: string) => selector === 'a[href],img,button,input,select,canvas,[role="button"],[role="tab"]' ? elements : selector === 'a[href]' && ancestor?.tagName === "A" ? [ancestor] : [],
      getElementById: () => ({}),
    },
    location: { href: "https://fixture.example/" }, URL, innerWidth: 800, innerHeight: 600,
    devicePixelRatio: 1, scrollX: 0, scrollY: 0,
    getComputedStyle: () => ({ visibility: "visible", display: "block" }),
    MutationObserver: class { observe() {} disconnect() {} },
    addEventListener() {}, removeEventListener() {},
  };
  const observation = runInNewContext(CREATOR_OBSERVE_SCRIPT, context) as { elements: { role: string; research_action: string }[] };
  const result = runInNewContext(creatorActionScript({ type: "click", target: { kind: "point", x: 17, y: 11 } }), context) as { status: string; point: { x: number; y: number }; local_only: boolean };
  return { observation, result };
}

it.each(["link", "expand", "role-canvas"] as const)("restricts a physical %s canvas hit to local interaction", kind => {
  const { observation, result } = coordinateResult(kind);
  expect(observation.elements.at(-1)).toMatchObject({ role: "canvas", research_action: "inspect_local" });
  expect(result).toEqual({ status: "coordinate", point: { x: 17, y: 11 }, local_only: true });
});

it("keeps fragment and non-HTTPS links from invalidating the complete browser observation", async () => {
 const { browserElementSchema } = await import("@onepix/research");
 const links = ["https://fixture.example/#content", "http://fixture.example/article", "https://fixture.example/article", "https://user:password@fixture.example/", "https://fixture.example:444/article"];
 const elements = links.map(href => ({ tagName: "A", href, isConnected: true, disabled: false, innerText: "Source", getAttribute: () => null, hasAttribute: () => false, getClientRects: () => [1], closest: () => null }));
 const context = { document: { title: "Source", body: { innerText: "Visible research" }, querySelectorAll: (selector: string) => selector === 'a[href],img,button,input,select,canvas,[role="button"],[role="tab"]' || selector === 'a[href]' ? elements : [] }, location: { href: "https://fixture.example/" }, URL, innerWidth: 800, innerHeight: 600, devicePixelRatio: 1, scrollX: 0, scrollY: 0, getComputedStyle: () => ({ visibility: "visible", display: "block" }), MutationObserver: class { observe() {} disconnect() {} }, addEventListener() {}, removeEventListener() {} };
 const observed = runInNewContext(CREATOR_OBSERVE_SCRIPT, context) as { elements: unknown[] };
 expect(observed.elements.map(item => browserElementSchema.safeParse(item).success)).toEqual(links.map(() => true));
 expect(observed.elements.filter(item => (item as { research_action: string }).research_action === "navigate")).toEqual([{ element_id: "element_3", name: "Source", role: "link", research_action: "navigate", href: "https://fixture.example/article" }]);
 expect(runInNewContext(creatorActionScript({ type: "target", element_id: "element_3" }), context)).toEqual(observed.elements[2]);
});
