import { parse } from "parse5";

import { computeTemplateBundleDigest } from "../template-bundle/digest.js";
import {
  parseTemplateManifest,
  type TemplateBundleManifestV1,
} from "../template-bundle/schema.js";
import {
  parseLegacyCommentDsl,
  projectLegacyParameters,
  type LegacyParameterDeclaration,
  type LegacyTemplateDiagnostic,
} from "./comment-dsl.js";
import { legacyTemplateInventory } from "./inventory.js";

export type LegacyTemplateCategory = "image" | "static" | "video";

export interface LegacyTemplateMapping {
  readonly bundleId: string;
  readonly category: LegacyTemplateCategory;
  readonly hidden: boolean;
}

export interface LegacyTemplateProjectionInput {
  readonly path: string;
  readonly sha256: string;
  readonly source: string | Uint8Array;
}

export interface LegacyTemplateImportResult {
  readonly diagnostics: readonly LegacyTemplateDiagnostic[];
  readonly legacyParameters: readonly LegacyParameterDeclaration[];
  readonly legacySource: { readonly path: string; readonly sha256: string };
  readonly manifest: TemplateBundleManifestV1;
  readonly media: { readonly height: number; readonly width: number };
}

interface HtmlAttribute {
  readonly name: string;
  readonly value: string;
}

interface HtmlNode {
  readonly attrs?: readonly HtmlAttribute[];
  readonly childNodes?: readonly HtmlNode[];
  readonly nodeName?: string;
  readonly value?: string;
}

const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const LEGACY_PATH_PATTERN = /^templates\/(1080x1080|1080x1920|1920x1080)\/([a-zA-Z0-9_-]+)\.html$/u;
const DEFAULT_ALIAS = "templates/1080x1920/default.html";
const DEFAULT_TEMPLATE = "templates/1080x1920/image_default.html";

function canonicalLegacyPath(path: string): string {
  const prefixed = path.startsWith("templates/") ? path : `templates/${path}`;
  const canonical = prefixed === DEFAULT_ALIAS ? DEFAULT_TEMPLATE : prefixed;
  if (!LEGACY_PATH_PATTERN.test(canonical)) {
    throw new TypeError(`Invalid legacy template path: ${path}`);
  }
  return canonical;
}

function reviewedLegacyRecord(path: string): (typeof legacyTemplateInventory)[number] {
  const record = legacyTemplateInventory.find((candidate) => candidate.path === path);
  if (record === undefined) {
    throw new TypeError(`Legacy template is not in the reviewed inventory: ${path}`);
  }
  return record;
}

function pathParts(path: string): { readonly canvas: string; readonly stem: string } {
  const match = LEGACY_PATH_PATTERN.exec(canonicalLegacyPath(path));
  if (match === null) {
    throw new TypeError(`Invalid legacy template path: ${path}`);
  }
  return { canvas: match[1]!, stem: match[2]! };
}

export function legacyTemplateMapping(path: string): LegacyTemplateMapping {
  const { canvas, stem } = pathParts(path);
  const category: LegacyTemplateCategory = stem.startsWith("static_")
    ? "static"
    : stem.startsWith("video_")
      ? "video"
      : "image";
  return Object.freeze({
    bundleId: `onepix.${canvas}.${stem.replaceAll("_", "-")}`,
    category,
    hidden: stem === "asset_default",
  });
}

function sourceBytes(source: string | Uint8Array): Uint8Array<ArrayBuffer> {
  if (typeof source === "string") {
    return new TextEncoder().encode(source);
  }
  const copy = new Uint8Array(source.byteLength);
  copy.set(source);
  return copy;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  return bytesToHex(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes)));
}

function attributes(node: HtmlNode): ReadonlyMap<string, string> {
  return new Map((node.attrs ?? []).map((attribute) => [attribute.name, attribute.value]));
}

function walk(node: HtmlNode, visit: (child: HtmlNode) => void): void {
  visit(node);
  for (const child of node.childNodes ?? []) {
    walk(child, visit);
  }
}

function positiveInteger(value: string | undefined): number | undefined {
  if (value === undefined || !/^[1-9][0-9]*$/u.test(value)) {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function mediaSize(document: HtmlNode): { readonly height: number; readonly width: number } {
  let width: number | undefined;
  let height: number | undefined;
  walk(document, (node) => {
    if (node.nodeName !== "meta") {
      return;
    }
    const attrs = attributes(node);
    if (attrs.get("name") === "template:media-width") {
      width = positiveInteger(attrs.get("content"));
    }
    if (attrs.get("name") === "template:media-height") {
      height = positiveInteger(attrs.get("content"));
    }
  });
  return Object.freeze(width === undefined || height === undefined ? { height: 1024, width: 1024 } : { height, width });
}

function textBelow(node: HtmlNode): string {
  let result = "";
  walk(node, (child) => {
    if (child.nodeName === "#text" && child.value !== undefined) {
      result += child.value;
    }
  });
  return result.trim();
}

function displayName(document: HtmlNode, stem: string): string {
  let title = "";
  walk(document, (node) => {
    if (title.length === 0 && node.nodeName === "title") {
      title = textBelow(node);
    }
  });
  return title.length > 0 && !title.includes("{{") ? title : stem.replaceAll("_", " ");
}

function canvasSize(canvas: string): { readonly dpr: 1; readonly height: number; readonly width: number } {
  const separator = canvas.indexOf("x");
  return Object.freeze({
    dpr: 1,
    height: Number(canvas.slice(separator + 1)),
    width: Number(canvas.slice(0, separator)),
  });
}

function capabilities(category: LegacyTemplateCategory): readonly ("image" | "video")[] {
  return category === "static" ? [] : [category];
}

export async function projectLegacyManifest(
  input: LegacyTemplateProjectionInput,
): Promise<LegacyTemplateImportResult> {
  const path = canonicalLegacyPath(input.path);
  if (!SHA256_PATTERN.test(input.sha256)) {
    throw new TypeError("Legacy template SHA-256 must be lowercase hexadecimal");
  }
  const record = reviewedLegacyRecord(path);
  if (input.sha256 !== record.sha256) {
    throw new TypeError(`Legacy template digest does not match reviewed inventory: ${path}`);
  }
  const bytes = sourceBytes(input.source);
  const actualSha256 = await sha256(bytes);
  if (actualSha256 !== record.sha256) {
    throw new TypeError(`Legacy template digest mismatch: ${path}`);
  }
  const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const document = parse(source, { scriptingEnabled: false }) as unknown as HtmlNode;
  const parsedDsl = parseLegacyCommentDsl(source);
  const mapping = legacyTemplateMapping(path);
  const { canvas, stem } = pathParts(path);
  const media = mediaSize(document);
  const compatibleInputs = capabilities(mapping.category);
  const withoutDigest = {
    agentMetadata: {
      compatibleInputs: [...compatibleInputs],
      summary: `Legacy compatibility import for ${displayName(document, stem)}`,
      tags: ["legacy", mapping.category],
      visualTraits: ["legacy-compatible"],
    },
    assets: [],
    capabilities: { inputs: [...compatibleInputs], media: [...compatibleInputs] },
    canvas: canvasSize(canvas),
    category: mapping.category,
    displayName: displayName(document, stem),
    entry: "index.html",
    files: [
      {
        license: "Apache-2.0",
        mediaType: "text/html",
        path: "index.html",
        sha256: record.sha256,
        size: bytes.byteLength,
      },
    ],
    fonts: [],
    hidden: mapping.hidden,
    id: mapping.bundleId,
    parameters: projectLegacyParameters(parsedDsl.declarations),
    schemaVersion: 1,
    version: "1.0.0",
  } as const;
  const digest = await computeTemplateBundleDigest(withoutDigest);
  const manifest = parseTemplateManifest({ ...withoutDigest, digest });

  return Object.freeze({
    diagnostics: parsedDsl.diagnostics,
    legacyParameters: parsedDsl.declarations,
    legacySource: Object.freeze({ path, sha256: record.sha256 }),
    manifest,
    media,
  });
}

export async function importLegacyTemplate(
  path: string,
  source: string | Uint8Array,
): Promise<LegacyTemplateImportResult> {
  const canonicalPath = canonicalLegacyPath(path);
  const record = reviewedLegacyRecord(canonicalPath);
  return projectLegacyManifest({ path: canonicalPath, sha256: record.sha256, source });
}
