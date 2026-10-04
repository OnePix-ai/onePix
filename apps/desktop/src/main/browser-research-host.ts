import type { CreatorPageAction } from "./creator-browser-scripts.js";
import { createHash } from "node:crypto";

import {
  browserCloseRequestSchema,
  browserFindRequestSchema,
  browserFindResultSchema,
  browserFollowRequestSchema,
  browserOpenRequestSchema,
  browserPageSnapshotSchema,
  browserReadRequestSchema,
  canonicalResearchUrlSchema,
  type BrowserCloseRequestV1,
  type BrowserFindRequestV1,
  type BrowserFindResultV1,
  type BrowserFollowRequestV1,
  type BrowserOpenRequestV1,
  type BrowserPageSnapshotV1,
  type BrowserReadRequestV1,
  type BrowserResearchPort,
} from "@onepix/research";

import {
  validatePublicResearchUrl,
  type PublicAddressResolver,
} from "./browser-research-policy.js";

const maximumPages = 8;
const maximumRawLinks = 512;
const maximumTextBytes = 220 * 1_024;

export const RESEARCH_USER_ACTION_DETECTION_SOURCE = `
  const onePixVisibleLoginElement = (element) => {
    if (!element || element.disabled || element.getAttribute('aria-hidden') === 'true') return false;
    const style = getComputedStyle(element);
    return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0' && element.getClientRects().length > 0;
  };
  const onePixRequiresUserAction = () => {
    const password = [...document.querySelectorAll('input[type="password"], input[autocomplete="current-password"], input[autocomplete="new-password"]')].find(onePixVisibleLoginElement);
    const identity = [...document.querySelectorAll('input[autocomplete="username"], input[type="email"]')].find(onePixVisibleLoginElement);
    const loginPath = /(?:^|\\/)(?:login|signin|sign-in|auth|oauth|sso)(?:\\/|$)/i.test(location.pathname);
    const identityForm = identity?.closest('form');
    const loginForm = onePixVisibleLoginElement(identityForm) ? identityForm : [...document.querySelectorAll('form[action*="login" i], form[action*="signin" i], form[action*="auth" i]')].find(onePixVisibleLoginElement);
    return Boolean(password || (loginPath && loginForm));
  };`;

export const RESEARCH_EXTRACTION_SCRIPT = `(() => {
  ${RESEARCH_USER_ACTION_DETECTION_SOURCE}
  const visible = document.body?.innerText ?? "";
  const canonical = document.querySelector('link[rel="canonical"]')?.href || location.href;
  const links = Array.from(document.querySelectorAll('a[href]'), (element) => ({
    href: element.href,
    text: element.innerText || element.getAttribute('aria-label') || ""
  }));
  const requiresUserAction = onePixRequiresUserAction();
  return { canonical_url: canonical, links, requires_user_action: requiresUserAction, text: visible, title: document.title || "" };
})()`;

export interface ResearchBrowserRawSnapshot {
  readonly canonical_url: unknown;
  readonly links: unknown;
  readonly requires_user_action?: unknown;
  readonly text: unknown;
  readonly title: unknown;
}

export interface ResearchBrowserPage {
  observe?():Promise<ResearchBrowserRawSnapshot & {readonly elements?:unknown;readonly viewport?:unknown}>;
  act?(action:CreatorPageAction):Promise<unknown>;
  show?():void;
  capture?():Promise<Uint8Array>;
  settle?(signal:AbortSignal):Promise<void>;
  download?(url:string,signal:AbortSignal,acceptBytes:(bytes:number)=>Promise<void>):Promise<{bytes:Uint8Array;content_type:string;url:string}>;
  awaitUserAction(signal: AbortSignal): Promise<void>;
  close(): void;
  extract(script: string): Promise<ResearchBrowserRawSnapshot>;
  load(url: string, signal: AbortSignal): Promise<void>;
}

export interface ResearchBrowserPageOptions {
  readonly authorizeUrl: (url: string, method?:string, human?:boolean, phase?:"validate"|"request") => Promise<boolean>;
  readonly acceptResponseBytes?: (bytes:number) => Promise<void>;
  readonly denyDownloads: true;
  readonly denyPermissions: true;
  readonly denyPopups: true;
  readonly partition: string;
  readonly webPreferences: {
    readonly contextIsolation: true;
    readonly nodeIntegration: false;
    readonly sandbox: true;
    readonly webSecurity: true;
  };
}

export interface ResearchBrowserPageFactory {
  create(options: ResearchBrowserPageOptions): Promise<ResearchBrowserPage>;
}

export interface BrowserResearchHostDependencies {
  readonly clock: { now(): Date };
  readonly ids: {
    nextPageId(): string;
    nextPartitionId(): string;
  };
  readonly pages: ResearchBrowserPageFactory;
  readonly resolver: PublicAddressResolver;
}

interface PageState {
  readonly page: ResearchBrowserPage;
  snapshot: BrowserPageSnapshotV1;
}

export class BrowserResearchHost implements BrowserResearchPort {
  readonly #dependencies: BrowserResearchHostDependencies;
  readonly #pages = new Map<string, PageState>();

  constructor(dependencies: BrowserResearchHostDependencies) {
    this.#dependencies = dependencies;
  }

  async open(
    rawRequest: BrowserOpenRequestV1,
    signal: AbortSignal,
  ): Promise<BrowserPageSnapshotV1> {
    signal.throwIfAborted();
    const request = browserOpenRequestSchema.parse(rawRequest);
    if (this.#pages.size >= maximumPages) throw new Error("Browser research page limit reached");
    const url = await validatePublicResearchUrl(request.url, this.#dependencies.resolver);
    const pageId = this.#dependencies.ids.nextPageId();
    if (!/^page_[a-f0-9]{32}$/u.test(pageId) || this.#pages.has(pageId)) {
      throw new Error("Browser research page identity is invalid");
    }
    const partition = this.#dependencies.ids.nextPartitionId();
    if (!/^onepix-research-[a-z0-9-]+$/u.test(partition) || partition.startsWith("persist:")) {
      throw new Error("Browser research session identity is invalid");
    }
    const authorizeUrl = async (candidate: string): Promise<boolean> => {
      try {
        await validatePublicResearchUrl(candidate, this.#dependencies.resolver);
        return true;
      } catch {
        return false;
      }
    };
    const page = await this.#dependencies.pages.create({
      authorizeUrl,
      denyDownloads: true,
      denyPermissions: true,
      denyPopups: true,
      partition,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    });
    try {
      await page.load(url.toString(), signal);
      const snapshot = await this.#snapshot(pageId, page, signal);
      this.#pages.set(pageId, { page, snapshot });
      return snapshot;
    } catch (error) {
      page.close();
      throw error;
    }
  }

  async read(
    rawRequest: BrowserReadRequestV1,
    signal: AbortSignal,
  ): Promise<BrowserPageSnapshotV1> {
    signal.throwIfAborted();
    const request = browserReadRequestSchema.parse(rawRequest);
    const state = this.#requirePage(request.page_id);
    state.snapshot = await this.#snapshot(request.page_id, state.page, signal);
    return state.snapshot;
  }

  async find(
    rawRequest: BrowserFindRequestV1,
    signal: AbortSignal,
  ): Promise<BrowserFindResultV1> {
    signal.throwIfAborted();
    const request = browserFindRequestSchema.parse(rawRequest);
    const state = this.#requirePage(request.page_id);
    const haystack = state.snapshot.text;
    const lowerHaystack = haystack.toLocaleLowerCase();
    const needle = request.query.toLocaleLowerCase();
    const matches = [];
    let offset = 0;
    while (matches.length < 64) {
      const index = lowerHaystack.indexOf(needle, offset);
      if (index < 0) break;
      const start = Math.max(0, index - 160);
      const end = Math.min(haystack.length, index + request.query.length + 160);
      matches.push({
        excerpt: truncateUtf8(haystack.slice(start, end).trim(), 1_024),
        match_id: `match_${matches.length + 1}`,
      });
      offset = index + Math.max(needle.length, 1);
    }
    return Object.freeze(browserFindResultSchema.parse({
      matches,
      page_id: request.page_id,
      query: request.query,
      schema_version: 1,
    }));
  }

  async follow(
    rawRequest: BrowserFollowRequestV1,
    signal: AbortSignal,
  ): Promise<BrowserPageSnapshotV1> {
    signal.throwIfAborted();
    const request = browserFollowRequestSchema.parse(rawRequest);
    const state = this.#requirePage(request.page_id);
    const link = state.snapshot.links.find(({ link_id }) => link_id === request.link_id);
    if (link === undefined) throw new Error("Browser research link was not found");
    const url = await validatePublicResearchUrl(link.href, this.#dependencies.resolver);
    await state.page.load(url.toString(), signal);
    state.snapshot = await this.#snapshot(request.page_id, state.page, signal);
    return state.snapshot;
  }

  async close(
    rawRequest: BrowserCloseRequestV1,
    signal: AbortSignal,
  ): Promise<{ readonly closed: true }> {
    signal.throwIfAborted();
    const request = browserCloseRequestSchema.parse(rawRequest);
    const state = this.#requirePage(request.page_id);
    this.#pages.delete(request.page_id);
    state.page.close();
    return Object.freeze({ closed: true as const });
  }

  dispose(): void {
    for (const state of this.#pages.values()) state.page.close();
    this.#pages.clear();
  }

  async #snapshot(
    pageId: string,
    page: ResearchBrowserPage,
    signal: AbortSignal,
  ): Promise<BrowserPageSnapshotV1> {
    signal.throwIfAborted();
    let raw = await page.extract(RESEARCH_EXTRACTION_SCRIPT);
    if (raw.requires_user_action === true) {
      await page.awaitUserAction(signal);
      signal.throwIfAborted();
      raw = await page.extract(RESEARCH_EXTRACTION_SCRIPT);
      if (raw.requires_user_action === true) {
        throw new Error("Browser research user action is incomplete");
      }
    }
    signal.throwIfAborted();
    return normalizeResearchSnapshot(raw,pageId,this.#dependencies);
  }

  #requirePage(pageId: string): PageState {
    const state = this.#pages.get(pageId);
    if (state === undefined) throw new Error("Browser research page was not found");
    return state;
  }
}

export async function normalizeResearchSnapshot(raw:ResearchBrowserRawSnapshot,pageId:string,dependencies:Pick<BrowserResearchHostDependencies,"clock"|"resolver">):Promise<BrowserPageSnapshotV1>{
    if (
      typeof raw.canonical_url !== "string" ||
      typeof raw.title !== "string" ||
      typeof raw.text !== "string" ||
      !Array.isArray(raw.links) ||
      raw.links.length > maximumRawLinks
    ) throw new Error("Browser research extraction failed");
    const canonicalUrl = (await validatePublicResearchUrl(
      raw.canonical_url,
      dependencies.resolver,
    )).toString();
    const links = [];
    const seen = new Set<string>();
    for (const candidate of raw.links) {
      if (
        candidate === null ||
        typeof candidate !== "object" ||
        typeof (candidate as { href?: unknown }).href !== "string" ||
        typeof (candidate as { text?: unknown }).text !== "string"
      ) continue;
      const hrefValue = (candidate as { href: string }).href;
      let href: string;
      try {
        href = (await validatePublicResearchUrl(hrefValue, dependencies.resolver)).toString();
        canonicalResearchUrlSchema.parse(href);
      } catch {
        continue;
      }
      if (seen.has(href)) continue;
      seen.add(href);
      links.push({
        href,
        link_id: `link_${links.length + 1}`,
        text: truncateUtf8((candidate as { text: string }).text.trim(), 512),
      });
      if (links.length >= 256) break;
    }
    const content = {
      canonical_url: canonicalUrl,
      links,
      text: truncateUtf8(raw.text.replaceAll(/\s+/gu, " ").trim(), maximumTextBytes),
      title: truncateUtf8(raw.title.replaceAll(/\s+/gu, " ").trim(), 512),
    };
    const snapshot = browserPageSnapshotSchema.parse({
      ...content,
      content_digest: createHash("sha256").update(canonicalJson(content), "utf8").digest("hex"),
      page_id: pageId,
      retrieved_at: dependencies.clock.now().toISOString(),
      schema_version: 1,
    });
    return Object.freeze(snapshot);
}

function truncateUtf8(value: string, maximumBytes: number): string {
  const encoder = new TextEncoder();
  if (encoder.encode(value).byteLength <= maximumBytes) return value;
  let lower = 0;
  let upper = value.length;
  while (lower < upper) {
    const middle = Math.ceil((lower + upper) / 2);
    if (encoder.encode(value.slice(0, middle)).byteLength <= maximumBytes) lower = middle;
    else upper = middle - 1;
  }
  return value.slice(0, lower);
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) =>
    `${JSON.stringify(key)}:${canonicalJson(record[key])}`
  ).join(",")}}`;
}
