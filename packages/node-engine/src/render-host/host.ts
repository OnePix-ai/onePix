import "./host.css";
import { measureTextFields, parseMeasuredFields } from "./text-measurement.js";

const bundleGatewayPrefix = "/render/bundle/";
const errorPrefix = "ONEPIX_RENDER_ERROR:";
// Trusted adapter origin only; content descriptors cannot select an origin.
const hostScript = new URL(import.meta.url);
const renderOrigin = hostScript.protocol === "onepix-render:" && hostScript.hostname === "host"
  ? "onepix-render://host" : hostScript.origin === "https://onepix-render.invalid" ? hostScript.origin : undefined;
if (!renderOrigin) throw new TypeError("Render host origin is unavailable");
const renderBase = new URL(renderOrigin);
const manifestUrl = `${renderOrigin}/render/manifest.json`;
const readyPrefix = "ONEPIX_RENDER_READY:";
const digestPattern = /^[a-f0-9]{64}$/u;
const forbiddenElements = new Set([
  "applet",
  "base",
  "embed",
  "form",
  "frame",
  "frameset",
  "iframe",
  "math",
  "object",
  "script",
  "svg",
  "template",
]);
const scalarFieldElements = new Set([
  "address",
  "article",
  "aside",
  "b",
  "blockquote",
  "caption",
  "code",
  "dd",
  "details",
  "div",
  "dt",
  "em",
  "figcaption",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "label",
  "legend",
  "li",
  "main",
  "nav",
  "p",
  "pre",
  "section",
  "small",
  "span",
  "strong",
  "summary",
  "td",
  "th",
  "time",
]);
const requestIdPattern = /^render_[a-z0-9]{26}$/u;

interface ResourceBinding {
  readonly digest: string;
  readonly protocol: "media" | "resource";
}

interface RenderFont {
  readonly family: string;
  readonly path: string;
  readonly style: "italic" | "normal";
  readonly weight: number;
}

interface RenderDescriptor {
  readonly measureText: readonly string[];
  readonly allowVisualFallback: boolean;
  readonly canvas: {
    readonly height: number;
    readonly width: number;
  };
  readonly entry: string;
  readonly fonts: readonly RenderFont[];
  readonly parameters: Readonly<Record<string, boolean | number | string>>;
  readonly requestId: string;
  readonly resourceGrants: Readonly<Record<string, ResourceBinding>>;
  readonly schemaVersion: 1;
}

void start().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Render host failed";
  console.error(`${errorPrefix}${message}`);
});

async function start(): Promise<void> {
  await waitForDprOne();
  const descriptor = parseDescriptor(
    await fetchJson(manifestUrl),
  );
  await installFonts(descriptor.fonts);
  const entryUrl = bundleUrl(descriptor.entry);
  setEntryBase(entryUrl);
  const source = await fetchText(entryUrl, "text/html");
  const parsed = new DOMParser().parseFromString(source, "text/html");
  rejectActiveTemplate(parsed);
  silenceMedia(parsed);
  bindFields(
    parsed,
    descriptor.parameters,
    descriptor.resourceGrants,
    descriptor.allowVisualFallback,
  );
  await prepareStylesheets(parsed, entryUrl);

  const mount = document.querySelector("#onepix-render-root");
  if (!(mount instanceof HTMLDivElement)) {
    throw new TypeError("Render mount is unavailable");
  }
  const shadow = mount.attachShadow({ mode: "closed" });
  shadow.append(document.importNode(parsed.documentElement, true));
  silenceMedia(shadow);

  await waitForStylesheets(shadow);
  await waitForFonts(shadow);
  await waitForCssImages(shadow);
  await waitForImages(shadow);
  await waitForVideoPosters(shadow);
  await waitForMedia(shadow);
  freezeAnimations(shadow);
  await waitForStableLayout(
    mount,
    descriptor.canvas.width,
    descriptor.canvas.height,
  );
  const textMeasurements = descriptor.measureText.length === 0 ? undefined : measureTextFields(
    shadow, descriptor.measureText, descriptor.parameters, descriptor.canvas,
  );
  console.info(
    `${readyPrefix}${JSON.stringify({
      height: descriptor.canvas.height,
      requestId: descriptor.requestId,
      ...(textMeasurements === undefined ? {} : { textMeasurements }),
      width: descriptor.canvas.width,
    })}`,
  );
}

async function waitForDprOne(): Promise<void> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    if (devicePixelRatio === 1) {
      return;
    }
    await animationFrame();
  }
  throw new TypeError("Render host requires DPR 1");
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, requestInit());
  if (!response.ok || response.redirected) {
    throw new TypeError("Render descriptor is unavailable");
  }
  const mediaType = response.headers.get("content-type")?.split(";", 1)[0];
  if (mediaType !== "application/json") {
    throw new TypeError("Render descriptor has an invalid media type");
  }
  return response.json() as Promise<unknown>;
}

async function fetchText(url: string, expectedMediaType: string): Promise<string> {
  const response = await fetch(url, requestInit());
  if (!response.ok || response.redirected) {
    throw new TypeError("Template content is unavailable");
  }
  const mediaType = response.headers.get("content-type")?.split(";", 1)[0];
  if (mediaType !== expectedMediaType) {
    throw new TypeError("Template content has an invalid media type");
  }
  return response.text();
}

function requestInit(): RequestInit {
  return {
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
  };
}

function parseDescriptor(value: unknown): RenderDescriptor {
  if (!isDataObject(value)) {
    throw new TypeError("Render descriptor is invalid");
  }
  const keys = Object.keys(value).filter((key) => key !== "measureText").sort();
  if (
    JSON.stringify(keys) !==
      JSON.stringify([
        "allowVisualFallback",
        "canvas",
        "entry",
        "fonts",
        "parameters",
        "requestId",
        "resourceGrants",
        "schemaVersion",
      ]) ||
    typeof value.allowVisualFallback !== "boolean" ||
    value.schemaVersion !== 1 ||
    typeof value.requestId !== "string" ||
    !requestIdPattern.test(value.requestId) ||
    typeof value.entry !== "string" ||
    !isLogicalPath(value.entry) ||
    !isDataObject(value.canvas) ||
    JSON.stringify(Object.keys(value.canvas).sort()) !==
      JSON.stringify(["height", "width"]) ||
    !isDimension(value.canvas.width) ||
    !isDimension(value.canvas.height) ||
    !Array.isArray(value.fonts) ||
    !isDataObject(value.parameters) ||
    !isDataObject(value.resourceGrants)
  ) {
    throw new TypeError("Render descriptor is invalid");
  }
  const parameters: Record<string, boolean | number | string> = {};
  for (const [key, parameter] of Object.entries(value.parameters)) {
    if (
      key.length === 0 ||
      (typeof parameter !== "boolean" &&
        typeof parameter !== "string" &&
        (typeof parameter !== "number" || !Number.isFinite(parameter)))
    ) {
      throw new TypeError("Render parameters are invalid");
    }
    parameters[key] = parameter;
  }
  const fonts: RenderFont[] = [];
  const fontKeys = new Set<string>();
  for (const candidate of value.fonts) {
    if (
      !isDataObject(candidate) ||
      JSON.stringify(Object.keys(candidate).sort()) !==
        JSON.stringify(["family", "path", "style", "weight"]) ||
      typeof candidate.family !== "string" ||
      candidate.family.length === 0 ||
      typeof candidate.path !== "string" ||
      !isLogicalPath(candidate.path) ||
      (candidate.style !== "italic" && candidate.style !== "normal") ||
      typeof candidate.weight !== "number" ||
      !Number.isSafeInteger(candidate.weight) ||
      candidate.weight < 1 ||
      candidate.weight > 1000
    ) {
      throw new TypeError("Render fonts are invalid");
    }
    const key = JSON.stringify([
      candidate.family,
      candidate.path,
      candidate.style,
      candidate.weight,
    ]);
    if (fontKeys.has(key)) {
      throw new TypeError("Render fonts are invalid");
    }
    fontKeys.add(key);
    fonts.push(Object.freeze({
      family: candidate.family,
      path: candidate.path,
      style: candidate.style,
      weight: candidate.weight,
    }));
  }
  const resourceGrants: Record<string, ResourceBinding> = {};
  for (const [field, candidate] of Object.entries(value.resourceGrants)) {
    if (
      field.length === 0 ||
      Object.prototype.hasOwnProperty.call(parameters, field) ||
      !isDataObject(candidate) ||
      JSON.stringify(Object.keys(candidate).sort()) !==
        JSON.stringify(["digest", "protocol"]) ||
      typeof candidate.digest !== "string" ||
      !digestPattern.test(candidate.digest) ||
      (candidate.protocol !== "media" &&
        candidate.protocol !== "resource")
    ) {
      throw new TypeError("Render resource grants are invalid");
    }
    resourceGrants[field] = Object.freeze({
      digest: candidate.digest,
      protocol: candidate.protocol,
    });
  }
  return Object.freeze({
    allowVisualFallback: value.allowVisualFallback,
    measureText: parseMeasuredFields(value.measureText, parameters),
    canvas: Object.freeze({
      height: value.canvas.height,
      width: value.canvas.width,
    }),
    entry: value.entry,
    fonts: Object.freeze(fonts),
    parameters: Object.freeze(parameters),
    requestId: value.requestId,
    resourceGrants: Object.freeze(resourceGrants),
    schemaVersion: 1,
  });
}

function isDataObject(
  value: unknown,
): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isDimension(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0
  );
}

function isLogicalPath(value: string): boolean {
  if (
    value.length === 0 ||
    value.startsWith("/") ||
    value.includes("\\") ||
    value.includes("\0") ||
    value.normalize("NFC") !== value
  ) {
    return false;
  }
  const segments = value.split("/");
  return segments.every(
    (segment) =>
      segment.length > 0 &&
      segment !== "." &&
      segment !== ".." &&
      !segment.includes("%"),
  );
}

function bundleUrl(path: string): string {
  return `${renderOrigin}${bundleGatewayPrefix}${path
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/")}`;
}

async function installFonts(fonts: readonly RenderFont[]): Promise<void> {
  await Promise.all(
    fonts.map(async (font) => {
      const face = new FontFace(
        font.family,
        `url(${JSON.stringify(bundleUrl(font.path))})`,
        {
          style: font.style,
          weight: String(font.weight),
        },
      );
      document.fonts.add(face);
      const loaded = await face.load();
      if (loaded.status !== "loaded") {
        throw new TypeError("Template font failed to load");
      }
    }),
  );
}

function setEntryBase(entryUrl: string): void {
  const base = document.querySelector("base");
  if (!(base instanceof HTMLBaseElement)) {
    throw new TypeError("Render base is unavailable");
  }
  base.href = new URL(".", entryUrl).href;
}

function rejectActiveTemplate(parsed: Document): void {
  for (const element of parsed.querySelectorAll("*")) {
    const tagName = element.tagName.toLowerCase();
    if (forbiddenElements.has(tagName)) {
      throw new TypeError(`Active template element rejected: ${tagName}`);
    }
    if (
      tagName === "meta" &&
      element.getAttribute("http-equiv")?.trim().toLowerCase() === "refresh"
    ) {
      throw new TypeError("Template refresh rejected");
    }
    for (const attribute of element.getAttributeNames()) {
      const name = attribute.toLowerCase();
      if (
        name.startsWith("on") ||
        name === "srcdoc" ||
        name === "ping" ||
        name === "srcset"
      ) {
        throw new TypeError(`Active template attribute rejected: ${name}`);
      }
    }
    if (tagName === "link" && !isStylesheetLink(element)) {
      throw new TypeError("Non-stylesheet link rejected");
    }
  }
}

function isStylesheetLink(element: Element): element is HTMLLinkElement {
  if (!(element instanceof HTMLLinkElement)) {
    return false;
  }
  const rel = element.rel
    .trim()
    .toLowerCase()
    .split(/\s+/u)
    .filter(Boolean);
  return rel.length === 1 && rel[0] === "stylesheet";
}

function bindFields(
  parsed: Document,
  parameters: Readonly<Record<string, boolean | number | string>>,
  resourceGrants: Readonly<Record<string, ResourceBinding>>,
  allowVisualFallback: boolean,
): void {
  for (const element of parsed.querySelectorAll("[data-onepix-field]")) {
    const field = element.getAttribute("data-onepix-field");
    const hasParameter =
      field !== null &&
      Object.prototype.hasOwnProperty.call(parameters, field);
    const hasResource =
      field !== null &&
      Object.prototype.hasOwnProperty.call(resourceGrants, field);
    if (
      field !== null &&
      !hasParameter &&
      !hasResource &&
      allowVisualFallback &&
      hasBundledVisualFallback(element, field)
    ) {
      continue;
    }
    if (field === null || hasParameter === hasResource) {
      throw new TypeError("Template references an unknown field");
    }
    if (hasParameter) {
      if (!scalarFieldElements.has(element.tagName.toLowerCase())) {
        throw new TypeError("Template scalar field target is unsafe");
      }
      element.textContent = String(parameters[field]);
      continue;
    }
    bindResource(element, resourceGrants[field]!);
  }
}

function hasBundledVisualFallback(element: Element, field: string): boolean {
  if (field !== "visual" || !(element instanceof HTMLImageElement)) {
    return false;
  }
  const source = element.getAttribute("src")?.trim();
  return source !== undefined &&
    source.startsWith("./") &&
    isLogicalPath(source.slice(2));
}

function bindResource(
  element: Element,
  binding: ResourceBinding,
): void {
  const url =
    `${renderOrigin}/render/${binding.protocol}/${binding.digest}`;
  if (element instanceof HTMLImageElement) {
    element.src = url;
    return;
  }
  if (
    element instanceof HTMLAudioElement ||
    element instanceof HTMLVideoElement
  ) {
    silenceMediaElement(element);
    element.src = url;
    return;
  }
  if (
    element instanceof HTMLSourceElement &&
    (element.parentElement instanceof HTMLAudioElement ||
      element.parentElement instanceof HTMLVideoElement)
  ) {
    silenceMediaElement(element.parentElement);
    element.src = url;
    return;
  }
  throw new TypeError("Template resource field target is unsupported");
}

function silenceMedia(root: ParentNode): void {
  for (const element of root.querySelectorAll("audio,video")) {
    if (element instanceof HTMLMediaElement) {
      silenceMediaElement(element);
    }
  }
}

function silenceMediaElement(element: HTMLMediaElement): void {
  element.removeAttribute("autoplay");
  element.setAttribute("muted", "");
  element.defaultMuted = true;
  element.muted = true;
  element.pause();
}

async function prepareStylesheets(
  parsed: Document,
  entryUrl: string,
): Promise<void> {
  for (const element of parsed.querySelectorAll("link")) {
    if (!isStylesheetLink(element)) {
      throw new TypeError("Non-stylesheet link rejected");
    }
    const href = element.getAttribute("href");
    if (href === null) {
      throw new TypeError("Stylesheet URL is unavailable");
    }
    const absolute = new URL(href, entryUrl);
    if (
      absolute.protocol !== renderBase.protocol ||
      absolute.hostname !== renderBase.hostname ||
      absolute.port !== "" ||
      absolute.username !== "" ||
      absolute.password !== "" ||
      absolute.search !== "" ||
      absolute.hash !== "" ||
      !absolute.pathname.startsWith(bundleGatewayPrefix)
    ) {
      throw new TypeError("Stylesheet escaped the bundle gateway");
    }
    await fetchText(absolute.href, "text/css");
    element.href = absolute.href;
  }
}

async function waitForStylesheets(shadow: ShadowRoot): Promise<void> {
  await Promise.all(
    [...shadow.querySelectorAll<HTMLLinkElement>("link[rel=stylesheet]")].map(
      (link) =>
        new Promise<void>((resolve, reject) => {
          if (link.sheet !== null) {
            resolve();
            return;
          }
          link.addEventListener("load", () => resolve(), { once: true });
          link.addEventListener(
            "error",
            () => reject(new TypeError("Stylesheet failed to load")),
            { once: true },
          );
        }),
    ),
  );
}

async function waitForFonts(shadow: ShadowRoot): Promise<void> {
  const samples = new Map<string, string>();
  for (const element of shadow.querySelectorAll("*")) {
    const font = getComputedStyle(element).font.trim();
    const text = (element.textContent ?? "")
      .replace(/\s+/gu, " ")
      .trim();
    if (font.length === 0 || text.length === 0) {
      continue;
    }
    const prior = samples.get(font) ?? "";
    samples.set(font, `${prior}${text}`.slice(0, 512));
  }
  await Promise.all(
    [...samples].map(([font, text]) => document.fonts.load(font, text)),
  );
  await document.fonts.ready;
}

async function waitForCssImages(shadow: ShadowRoot): Promise<void> {
  const urls = new Set<string>();
  for (const element of shadow.querySelectorAll("*")) {
    for (const pseudo of [
      null,
      "::before",
      "::after",
      "::marker",
    ] as const) {
      const style = getComputedStyle(element, pseudo);
      for (let index = 0; index < style.length; index += 1) {
        const property = style.item(index);
        for (const candidate of extractCssUrls(
          style.getPropertyValue(property),
        )) {
          urls.add(visualResourceUrl(candidate));
        }
      }
    }
  }
  await Promise.all([...urls].map((url) => loadCssImage(url)));
}

function extractCssUrls(value: string): readonly string[] {
  if (!value.toLowerCase().includes("url(")) {
    return [];
  }
  const pattern =
    /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/giu;
  const urls: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(value)) !== null) {
    const candidate = (match[1] ?? match[2] ?? match[3] ?? "").trim();
    if (candidate.length === 0) {
      throw new TypeError("CSS image URL is unavailable");
    }
    urls.push(candidate);
  }
  if (value.replace(pattern, "").toLowerCase().includes("url(")) {
    throw new TypeError("CSS image URL is invalid");
  }
  return urls;
}

function visualResourceUrl(value: string): string {
  const parsed = new URL(value, document.baseURI);
  const allowedPath =
    parsed.pathname.startsWith(bundleGatewayPrefix) ||
    /^\/render\/(?:media|resource)\/[a-f0-9]{64}$/u.test(
      parsed.pathname,
    );
  if (
    parsed.protocol !== renderBase.protocol ||
    parsed.hostname !== renderBase.hostname ||
    parsed.port !== "" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    !allowedPath
  ) {
    throw new TypeError("CSS image escaped the render gateway");
  }
  return parsed.href;
}

async function loadCssImage(url: string): Promise<void> {
  const image = new Image();
  image.decoding = "sync";
  image.src = url;
  if (!image.complete) {
    await eventOrError(image, "load", "CSS image failed to load");
  }
  if (image.naturalWidth <= 0 || image.naturalHeight <= 0) {
    throw new TypeError("CSS image has no decoded pixels");
  }
  await image.decode();
}

async function waitForImages(shadow: ShadowRoot): Promise<void> {
  await Promise.all(
    [...shadow.querySelectorAll("img")].map(async (image) => {
      if (!image.complete) {
        await eventOrError(image, "load", "Image failed to load");
      }
      if (image.naturalWidth <= 0 || image.naturalHeight <= 0) {
        throw new TypeError("Image has no decoded pixels");
      }
      await image.decode();
    }),
  );
}

async function waitForVideoPosters(shadow: ShadowRoot): Promise<void> {
  const posters = new Set<string>();
  for (const video of shadow.querySelectorAll("video[poster]")) {
    if (!(video instanceof HTMLVideoElement) || video.poster.length === 0) {
      throw new TypeError("Video poster is unavailable");
    }
    posters.add(visualResourceUrl(video.poster));
  }
  await Promise.all([...posters].map((url) => loadCssImage(url)));
}

async function waitForMedia(shadow: ShadowRoot): Promise<void> {
  await Promise.all(
    [...shadow.querySelectorAll("audio,video")].map(async (media) => {
      if (!(media instanceof HTMLMediaElement)) {
        throw new TypeError("Media element is unavailable");
      }
      silenceMediaElement(media);
      if (!hasMediaSource(media)) {
        return;
      }
      if (media.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
        await eventOrError(media, "loadeddata", "Media failed to load");
      }
      if (media.currentTime !== 0) {
        const seeked = eventOrError(media, "seeked", "Media seek failed");
        media.currentTime = 0;
        await seeked;
      }
      silenceMediaElement(media);
    }),
  );
}

function hasMediaSource(media: HTMLMediaElement): boolean {
  if (
    media.currentSrc.length > 0 ||
    (media.getAttribute("src")?.trim().length ?? 0) > 0
  ) {
    return true;
  }
  return [...media.querySelectorAll("source[src]")].some(
    (source) => (source.getAttribute("src")?.trim().length ?? 0) > 0,
  );
}

function eventOrError(
  target: EventTarget,
  eventName: string,
  errorMessage: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    target.addEventListener(eventName, () => resolve(), { once: true });
    target.addEventListener(
      "error",
      () => reject(new TypeError(errorMessage)),
      { once: true },
    );
  });
}

function freezeAnimations(shadow: ShadowRoot): void {
  for (const animation of shadow.getAnimations()) {
    animation.pause();
    animation.currentTime = 0;
  }
}

async function waitForStableLayout(
  mount: HTMLElement,
  width: number,
  height: number,
): Promise<void> {
  let previous = layoutSignature(mount);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    await animationFrame();
    await animationFrame();
    const current = layoutSignature(mount);
    if (
      current === previous &&
      mount.clientWidth === width &&
      mount.clientHeight === height
    ) {
      return;
    }
    previous = current;
  }
  throw new TypeError("Template layout did not stabilize");
}

function layoutSignature(mount: HTMLElement): string {
  const rect = mount.getBoundingClientRect();
  return [
    rect.x,
    rect.y,
    rect.width,
    rect.height,
    mount.scrollWidth,
    mount.scrollHeight,
  ].join(":");
}

function animationFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}
