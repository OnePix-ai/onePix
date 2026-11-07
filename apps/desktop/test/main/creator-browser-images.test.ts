import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import { Window } from "happy-dom";
import { afterEach, expect, it, vi } from "vitest";
import { browserObservationSchema, type BrowserObservationV1 } from "@onepix/research";
import { CREATOR_OBSERVE_SCRIPT, creatorActionScript } from "../../src/main/creator-browser-scripts.js";
import { CreatorResearchBrowser } from "../../src/main/creator-research-browser.js";
import { CommittedResearchResult, type CreatorResearchBrowserContext } from "../../src/main/creator-research-host.js";
import { ElectronResearchBrowserPageFactory } from "../../src/main/electron-browser-research-page.js";

const windows: Window[] = [];
afterEach(async () => { for (const window of windows.splice(0)) await window.happyDOM.close(); });
const pageUrl = "https://fixture.example/characters/";
const imageUrl = "https://fixture.example/wp-content/uploads/2024/04/Pip.jpg";
function characterPage() {
  const window = new Window({ url: pageUrl, settings: { disableCSSFileLoading: true, disableJavaScriptFileLoading: true, disableIframePageLoading: true } });
  windows.push(window);
  window.document.body.innerHTML = `
    <header>Characters</header>
    <div role="tablist">
      <button role="tab" aria-selected="true" aria-controls="empty-panel"></button>
      <button id="pip-tab" type="button" role="tab" aria-label="Pip" aria-selected="false" aria-controls="pip-panel"><img alt="Pip portrait" src="${imageUrl}"></button>
    </div>
    <section id="empty-panel" role="tabpanel"></section>
    <section id="pip-panel" role="tabpanel" style="display:none"><h2>Pip</h2><p>Sociable. He loves playing with his friends, especially Posy.</p><img alt="Pip playing" loading="lazy" src="https://fixture.example/media/pip-playing.png"></section>
    <footer>Magic Light Pictures</footer>`;
  // happy-dom has no layout engine. Preserve the browser's hidden-ancestor rule.
  for (const element of window.document.querySelectorAll("*")) Object.defineProperty(element, "getClientRects", { value: function (this: InstanceType<typeof window.Element>) {
    for (let element: InstanceType<typeof window.Element> | null = this; element; element = element.parentElement) {
      const style = window.getComputedStyle(element);
      if (element.hasAttribute("hidden") || style.display === "none" || style.visibility === "hidden") return [];
    }
    return [{ x: 0, y: 0, width: 100, height: 100 }];
  } });
  for (const image of window.document.querySelectorAll("img")) Object.defineProperties(image, { complete: { configurable: true, value: true }, naturalWidth: { configurable: true, value: 675 } });
  const tab = window.document.getElementById("pip-tab")!;
  const panel = window.document.getElementById("pip-panel") as InstanceType<typeof window.HTMLElement>;
  tab.addEventListener("click", () => { tab.setAttribute("aria-selected", "true"); panel.style.display = "block"; });
  const context = {
    document: window.document, location: window.location, URL, MutationObserver: window.MutationObserver,
    getComputedStyle: window.getComputedStyle.bind(window), addEventListener: window.addEventListener.bind(window), removeEventListener: window.removeEventListener.bind(window),
    innerWidth: 1160, innerHeight: 728, devicePixelRatio: 1, scrollX: 0, scrollY: 0,
  };
  const run = (code: string): unknown => runInNewContext(code, context);
  return { window, tab, panel, context, image: tab.querySelector("img")!, run, observe: () => run(CREATOR_OBSERVE_SCRIPT) as { text: string; elements: BrowserObservationV1["elements"] } };
}

it("exposes the rendered character image through the existing observed download target", () => {
  const f = characterPage();
  Object.defineProperty(f.image, "currentSrc", { configurable: true, get: () => "https://cdn.fixture.example/Pip-selected.jpg" });
  const observation = f.observe();
  const image = observation.elements.find(element => element.name === "Pip portrait");
  expect(image).toMatchObject({ role: "link", research_action: "navigate", href: "https://cdn.fixture.example/Pip-selected.jpg" });
  expect(f.run(creatorActionScript({ type: "target", element_id: image!.element_id, purpose: "download" }))).toEqual(image);
  expect(observation.text).not.toContain("Sociable");
  expect(observation.elements).not.toContainEqual(expect.objectContaining({ name: "Pip playing" }));
});

it("reveals the character biography through its observed local ARIA tab before observing lazy panel images", () => {
  const f = characterPage();
  const first = f.observe();
  const tab = first.elements.find(element => element.name === "Pip");
  expect(tab).toMatchObject({ role: "button", research_action: "expand" });
  expect(f.run(creatorActionScript({ type: "click", target: { kind: "element", element_id: tab!.element_id } }))).toEqual({ status: "performed" });
  const next = f.observe();
  expect(next.text).toContain("Sociable. He loves playing with his friends, especially Posy.");
  expect(next.elements).toContainEqual(expect.objectContaining({ name: "Pip playing", role: "link", href: "https://fixture.example/media/pip-playing.png" }));
});

it.each(["http://fixture.example/Pip.jpg", "data:image/png;base64,AA==", "blob:https://fixture.example/id", "https://user:password@fixture.example/Pip.jpg", "https://fixture.example:444/Pip.jpg", "https://fixture.example/Pip.jpg#part", "https://fixture.example/Pip.jpg?access_token=secret", "https://fixture.example/Pip.jpg?X-Amz-Signature=secret", ""])("does not authorize an unsafe or unselected image source: %s", source => {
  const f = characterPage();
  Object.defineProperty(f.image, "currentSrc", { get: () => source });
  expect(f.observe().elements.find(element => element.name === "Pip portrait")).toMatchObject({ research_action: "human_only" });
  expect(f.observe().elements.find(element => element.name === "Pip portrait")).not.toHaveProperty("href");
});

it.each(["/delete/Pip.jpg", "/remove/Pip.jpg", "/checkout?buy=1", "/purchase/Pip.jpg", "/pay/Pip.jpg", "/send/Pip.jpg", "/publish/Pip.jpg", "/post/Pip.jpg", "/logout/Pip.jpg", "/signout/Pip.jpg", "/unsubscribe/Pip.jpg", "/other/uploads/Pip.jpg", "/wp-content/uploads/delete/Pip.jpg", "/wp-content/uploads/Pip.jpg?delete=1", "/wp-content/uploads/Pip.jpg?upload=1", "/wp-content/uploads/Pip.jpg?%62uy=1"])("does not authorize replaying a loaded action image: %s", path => {
  const f = characterPage();
  Object.defineProperty(f.image, "currentSrc", { get: () => new URL(path, pageUrl).href });
  expect(f.observe().elements.find(element => element.name === "Pip portrait")).toMatchObject({ research_action: "human_only" });
  expect(f.observe().elements.find(element => element.name === "Pip portrait")).not.toHaveProperty("href");
});

it.each([false, true])("does not upgrade an action anchor into a local tab (aria-expanded=%s)", expanded => {
  const f = characterPage();
  const anchor = f.window.document.createElement("a");
  for (const attribute of f.tab.attributes) anchor.setAttribute(attribute.name, attribute.value ?? "");
  anchor.href = "https://public.example/delete";
  if (expanded) anchor.setAttribute("aria-expanded", "false");
  Object.defineProperty(anchor, "getClientRects", { value: () => [{ x: 0, y: 0, width: 100, height: 100 }] });
  anchor.addEventListener("click", () => { f.panel.style.display = "block"; });
  f.tab.replaceWith(anchor);
  const target = f.observe().elements.find(element => element.name === "Pip")!;
  expect(target).toMatchObject({ research_action: "human_only" });
  expect(f.run(creatorActionScript({ type: "click", target: { kind: "element", element_id: target.element_id } }))).toEqual({ status: "human_required" });
  expect(f.panel.style.display).toBe("none");
});

it("does not upgrade an externally owned submit button into a local tab", () => {
  const f = characterPage();
  const form = f.window.document.createElement("form");
  form.id = "outside-form";
  f.window.document.body.append(form);
  f.tab.setAttribute("form", form.id);
  f.tab.removeAttribute("type");
  expect(f.observe().elements.find(element => element.name === "Pip")).toMatchObject({ research_action: "human_only" });
});

it("allows a loaded public WordPress image without promoting it to a navigation action", () => {
  const f = characterPage();
  const target = f.observe().elements.find(element => element.name === "Pip portrait")!;
  expect(target).toMatchObject({ href: imageUrl, research_action: "navigate" });
  expect(() => f.run(creatorActionScript({ type: "target", element_id: target.element_id }))).toThrow("research_action_not_authorized");
  expect(f.run(creatorActionScript({ type: "click", target: { kind: "element", element_id: target.element_id } }))).toEqual({ status: "human_required" });
});

it("waits for a selected image to load before exposing a download URL", () => {
  const f = characterPage();
  Object.defineProperty(f.image, "complete", { configurable: true, value: false });
  expect(f.observe().elements.find(element => element.name === "Pip portrait")).not.toHaveProperty("href");
  Object.defineProperty(f.image, "complete", { value: true });
  expect(f.observe().elements.find(element => element.name === "Pip portrait")).toMatchObject({ href: imageUrl });
});

it.each(["responsive selection", "DOM mutation"])("rejects an image target changed after observation: %s", async change => {
  const f = characterPage();
  let source = imageUrl;
  Object.defineProperty(f.image, "currentSrc", { get: () => source });
  const image = f.observe().elements.find(element => element.name === "Pip portrait")!;
  source = "https://fixture.example/media/replaced.jpg";
  if (change === "DOM mutation") { f.image.setAttribute("src", source); await new Promise(resolve => setTimeout(resolve, 0)); }
  expect(() => f.run(creatorActionScript({ type: "target", element_id: image.element_id, purpose: "download" }))).toThrow(/research_stale_(?:element|observation)/u);
});

it.each(["missing panel", "wrong panel role", "form control", "missing selection state"])("does not promote an unverified tab to an authorized action: %s", kind => {
  const f = characterPage();
  if (kind === "missing panel") f.panel.remove();
  if (kind === "wrong panel role") f.panel.removeAttribute("role");
  if (kind === "missing selection state") f.tab.removeAttribute("aria-selected");
  if (kind === "form control") { const form = f.window.document.createElement("form"); f.tab.replaceWith(form); form.append(f.tab); }
  expect(f.observe().elements.find(element => element.name === "Pip")).toMatchObject({ research_action: "human_only" });
});

async function browserFixture(redirectToPrivate = false) {
  const dom = characterPage();
  let handler!: (request: Request) => Promise<Response>;
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10]);
  const forwarded: string[] = [], usage = { network_requests: 0, bytes: 0 };
  const session = {
    clearStorageData: async () => {}, on() {}, removeListener() {}, setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, webRequest: { onBeforeRequest() {} },
    fetch: async (input: string | Request) => handler(new Request(input)),
    protocol: { handle: (_scheme: string, next: typeof handler) => { handler = next; }, unhandle() {} },
  };
  const pages = new ElectronResearchBrowserPageFactory({
    sessionFromPartition: () => session,
    createView: () => ({ webContents: { close() {}, executeJavaScript: async () => { throw Error("Only the fixed isolated programs may execute"); }, executeJavaScriptInIsolatedWorld: async (_world, scripts) => dom.run(scripts[0]!.code), getURL: () => pageUrl, isDestroyed: () => false, loadURL: async () => {}, on() {}, removeListener() {}, setWindowOpenHandler() {}, stop() {} } }),
    forwardRequest: async (_session, request) => {
      forwarded.push(request.url);
      return redirectToPrivate ? new Response(null, { status: 302, headers: { location: "https://127.0.0.1/private.png" } }) : new Response(bytes, { headers: { "content-type": "image/png" } });
    },
  });
  const commit = vi.fn(async (_context: CreatorResearchBrowserContext, received: Uint8Array, source: unknown) => ({ bytes: [...received], source }));
  const browser = new CreatorResearchBrowser({ pages, clock: { now: () => new Date("2026-10-26T00:00:00Z") }, ids: { nextPageId: () => `page_${"a".repeat(32)}`, nextPartitionId: () => "onepix-research-image" }, resolver: { resolve: async () => [{ address: "93.184.216.34", family: 4 }] }, commit });
  const context = (tool: string, input: unknown, grant_id = "original-grant"): CreatorResearchBrowserContext => ({
    owner: { request: { command: { id: tool, version: "1.0.0" }, input }, operation_id: "original-operation" } as CreatorResearchBrowserContext["owner"], grant_id,
    signal: new AbortController().signal, deadline: "2026-10-26T00:05:00Z", markDispatched() {}, revalidate: async () => {}, consume: async next => { usage.network_requests += next.network_requests; usage.bytes += next.bytes; },
  });
  const first = browserObservationSchema.parse(await browser.perform(context("browser.open", { schema_version: 1, url: pageUrl })));
  return { dom, browser, first, bytes, forwarded, usage, commit, context };
}

it("downloads only the observed character image through the real fixed scripts, public URL firewall and byte ledger", async () => {
  const f = await browserFixture();
  try {
    const target = f.first.elements.find(element => element.name === "Pip portrait");
    expect(target).toBeDefined();
    const request = { schema_version: 1, observed: f.first.observed, element_id: target!.element_id };
    await expect(f.browser.perform(f.context("browser.download", request, "another-grant"))).rejects.toThrow("research_page_owner_mismatch");
    const result = await f.browser.perform(f.context("browser.download", request));
    expect(result).toBeInstanceOf(CommittedResearchResult);
    expect(f.forwarded).toEqual([imageUrl]);
    expect(f.usage).toEqual({ network_requests: 1, bytes: f.bytes.length });
    expect(f.commit).toHaveBeenCalledExactlyOnceWith(expect.anything(), f.bytes, expect.objectContaining({ source_url: imageUrl, observed: f.first.observed, content_digest: createHash("sha256").update(f.bytes).digest("hex"), rights: "unknown" }));
    await expect(f.browser.perform(f.context("browser.download", request))).rejects.toThrow("research_stale_observation");
    expect(f.forwarded).toHaveLength(1);
  } finally { f.browser.dispose(); }
});

it("downloads an unchanged observed resource after unrelated page mutation while keeping interaction stale",async()=>{
 const f=await browserFixture();
 try{
  const target=f.first.elements.find(element=>element.name==="Pip portrait")!;
  f.dom.window.document.querySelector("footer")!.textContent="Background update";
  await new Promise(resolve=>setTimeout(resolve,0));
  expect(()=>f.dom.run(creatorActionScript({type:"check"}))).toThrow("research_stale_observation");
  const result=await f.browser.perform(f.context("browser.download",{schema_version:1,observed:f.first.observed,element_id:target.element_id}));
  expect(result).toBeInstanceOf(CommittedResearchResult);expect(f.forwarded).toEqual([imageUrl]);expect(f.commit).toHaveBeenCalledOnce();
 }finally{f.browser.dispose();}
});

it.each(["hidden","replaced","source","page","viewport"] as const)("refuses a changed download target before network: %s",async change=>{
 const f=await browserFixture();
 try{
  const target=f.first.elements.find(element=>element.name==="Pip portrait")!;
  if(change==="hidden")f.dom.image.style.display="none";
  if(change==="replaced")f.dom.image.replaceWith(f.dom.image.cloneNode(true));
  if(change==="source")Object.defineProperty(f.dom.image,"currentSrc",{get:()=>"https://fixture.example/replaced.jpg"});
  if(change==="page")f.dom.window.location.href="https://fixture.example/another/";
  if(change==="viewport")f.dom.context.innerWidth-=20;
  await new Promise(resolve=>setTimeout(resolve,0));
  await expect(f.browser.perform(f.context("browser.download",{schema_version:1,observed:f.first.observed,element_id:target.element_id}))).rejects.toThrow(/research_stale_(?:element|observation)/);
  expect(f.forwarded).toEqual([]);expect(f.commit).not.toHaveBeenCalled();
 }finally{f.browser.dispose();}
});

it("rejects a private redirect from an observed image before dispatch or import", async () => {
  const f = await browserFixture(true);
  try {
    const target = f.first.elements.find(element => element.name === "Pip portrait");
    expect(target).toBeDefined();
    await expect(f.browser.perform(f.context("browser.download", { schema_version: 1, observed: f.first.observed, element_id: target!.element_id }))).rejects.toThrow("research_download_not_authorized");
    expect(f.forwarded).toEqual([imageUrl]);
    expect(f.usage).toEqual({ network_requests: 1, bytes: 0 });
    expect(f.commit).not.toHaveBeenCalled();
  } finally { f.browser.dispose(); }
});
