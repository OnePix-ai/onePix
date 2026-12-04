import { parse } from "parse5";
import postcss, { type AtRule, type Declaration, type Root } from "postcss";
import valueParser, { type Node as ValueNode } from "postcss-value-parser";

import { parseLogicalPath, type LogicalPath } from "../resource-policy/path.js";
import type { TemplateFileRecord } from "./schema.js";

const MAX_CONTENT_BYTES = 8 * 1_024 * 1_024;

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
]);
const urlAttributes = new Set([
  "action",
  "background",
  "cite",
  "data",
  "formaction",
  "href",
  "longdesc",
  "manifest",
  "ping",
  "poster",
  "src",
  "srcset",
  "usemap",
]);
const allowedAtRules = new Set([
  "container",
  "font-face",
  "keyframes",
  "layer",
  "media",
  "page",
  "supports",
  "-webkit-keyframes",
]);
const forbiddenCssFunctions = new Set([
  "element",
  "expression",
  "image",
  "image-set",
  "local",
  "paint",
  "src",
  "-webkit-image-set",
]);
const cssAtRuleNames = Object.freeze([...allowedAtRules, "import"].sort((left, right) => right.length - left.length));

interface HtmlAttribute {
  readonly name: string;
  readonly value: string;
}

interface HtmlNode {
  readonly attrs?: readonly HtmlAttribute[];
  readonly childNodes?: readonly HtmlNode[];
  readonly content?: HtmlNode;
  readonly nodeName: string;
  readonly tagName?: string;
  readonly value?: string;
}

interface DeclaredFileIndex {
  readonly files: readonly TemplateFileRecord[];
  readonly records: ReadonlyMap<string, TemplateFileRecord>;
}

class DependencyCollector {
  readonly #seen = new Set<LogicalPath>();
  readonly #values: LogicalPath[] = [];

  add(path: LogicalPath): void {
    if (!this.#seen.has(path)) {
      this.#seen.add(path);
      this.#values.push(path);
    }
  }

  addAll(paths: readonly LogicalPath[]): void {
    for (const path of paths) {
      this.add(path);
    }
  }

  finish(): readonly LogicalPath[] {
    return Object.freeze(this.#values.slice());
  }
}

function assertContentSource(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || new TextEncoder().encode(value).byteLength > MAX_CONTENT_BYTES) {
    throw new TypeError(`${label} source is invalid or too large`);
  }
}

function indexFiles(files: readonly TemplateFileRecord[]): DeclaredFileIndex {
  if (!Array.isArray(files)) {
    throw new TypeError("Declared files must be an array");
  }
  const records = new Map<string, TemplateFileRecord>();
  for (const file of files) {
    if (file === null || typeof file !== "object") {
      throw new TypeError("Declared file records must be objects");
    }
    const path = parseLogicalPath(file.path);
    if (records.has(path)) {
      throw new TypeError(`Duplicate declared logical file: ${path}`);
    }
    records.set(path, file);
  }
  return { files, records };
}

function mediaMatches(record: TemplateFileRecord, expectedPrefixes: readonly string[]): boolean {
  return expectedPrefixes.length === 0 || expectedPrefixes.some((prefix) => record.mediaType.startsWith(prefix));
}

function isCssHexDigit(value: string): boolean {
  const code = value.charCodeAt(0);
  return (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x46) || (code >= 0x61 && code <= 0x66);
}

function isCssWhitespace(value: string): boolean {
  return value === "\n" || value === "\r" || value === "\f" || value === "\t" || value === " ";
}

function decodeCssEscapes(value: string): string {
  let decoded = "";
  for (let index = 0; index < value.length;) {
    if (value[index] !== "\\") {
      const codePoint = value.codePointAt(index)!;
      decoded += String.fromCodePoint(codePoint);
      index += codePoint > 0xffff ? 2 : 1;
      continue;
    }

    index += 1;
    if (index >= value.length) {
      decoded += "\ufffd";
      continue;
    }
    if (value[index] === "\r" || value[index] === "\n" || value[index] === "\f") {
      if (value[index] === "\r" && value[index + 1] === "\n") {
        index += 1;
      }
      index += 1;
      continue;
    }
    if (isCssHexDigit(value[index]!)) {
      const start = index;
      while (index < value.length && index - start < 6 && isCssHexDigit(value[index]!)) {
        index += 1;
      }
      const codePoint = Number.parseInt(value.slice(start, index), 16);
      decoded += codePoint === 0 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)
        ? "\ufffd"
        : String.fromCodePoint(codePoint);
      if (index < value.length && isCssWhitespace(value[index]!)) {
        if (value[index] === "\r" && value[index + 1] === "\n") {
          index += 1;
        }
        index += 1;
      }
      continue;
    }

    const codePoint = value.codePointAt(index)!;
    decoded += String.fromCodePoint(codePoint);
    index += codePoint > 0xffff ? 2 : 1;
  }
  return decoded;
}

function resolveDependency(
  rawValue: string,
  sourcePath: LogicalPath,
  files: DeclaredFileIndex,
  expectedPrefixes: readonly string[] = [],
): LogicalPath | undefined {
  const value = rawValue.trim();
  if (value.length === 0) {
    throw new TypeError("Empty resource URL is not allowed");
  }
  if (value.startsWith("#")) {
    return undefined;
  }
  if (value.startsWith("/") || value.startsWith("\\")) {
    throw new TypeError("Absolute and protocol-relative resource URLs are not allowed");
  }

  let url: URL;
  try {
    url = new URL(value, `https://onepix.invalid/${sourcePath}`);
  } catch {
    throw new TypeError("Resource URL is invalid");
  }
  if (
    url.origin !== "https://onepix.invalid" ||
    url.username.length !== 0 ||
    url.password.length !== 0 ||
    url.search.length !== 0
  ) {
    throw new TypeError("Only declared local resource URLs are allowed");
  }
  const path = parseLogicalPath(url.pathname.slice(1));
  const record = files.records.get(path);
  if (record === undefined) {
    throw new TypeError(`Resource URL must reference a declared logical file: ${path}`);
  }
  if (!mediaMatches(record, expectedPrefixes)) {
    throw new TypeError(`Resource URL references an incompatible media type: ${path}`);
  }
  return path;
}

function expectedMediaForAttribute(
  tagName: string,
  attributeName: string,
  parentTagName: string | undefined,
): readonly string[] {
  if (tagName === "link" && attributeName === "href") {
    return ["text/css"];
  }
  if ((tagName === "img" && attributeName === "src") || attributeName === "poster") {
    return ["image/"];
  }
  if (tagName === "video" && attributeName === "src") {
    return ["video/"];
  }
  if (tagName === "audio" && attributeName === "src") {
    return ["audio/"];
  }
  if (tagName === "source" && attributeName === "src") {
    if (parentTagName === "picture") return ["image/"];
    if (parentTagName === "video") return ["video/"];
    if (parentTagName === "audio") return ["audio/"];
    throw new TypeError("Source elements require a picture, video, or audio parent");
  }
  return [];
}

function addAttributeDependencies(
  value: string,
  sourcePath: LogicalPath,
  files: DeclaredFileIndex,
  expectedPrefixes: readonly string[],
  dependencies: DependencyCollector,
): void {
  const path = resolveDependency(value, sourcePath, files, expectedPrefixes);
  if (path !== undefined) {
    dependencies.add(path);
  }
}

function attributeMap(node: HtmlNode): Map<string, string> {
  return new Map((node.attrs ?? []).map((attribute) => [attribute.name.toLowerCase(), attribute.value]));
}

function validateLink(attributes: ReadonlyMap<string, string>): void {
  const rel = (attributes.get("rel") ?? "").toLowerCase().split(/\s+/u).filter(Boolean);
  if (rel.length !== 1 || rel[0] !== "stylesheet") {
    throw new TypeError("Only local stylesheet links are allowed");
  }
}

function textContent(node: HtmlNode): string {
  let value = node.value ?? "";
  for (const child of node.childNodes ?? []) {
    value += textContent(child);
  }
  return value;
}

function walkHtml(
  node: HtmlNode,
  sourcePath: LogicalPath,
  files: DeclaredFileIndex,
  dependencies: DependencyCollector,
  parentTagName?: string,
): void {
  const tagName = node.tagName?.toLowerCase();
  if (tagName !== undefined) {
    if (forbiddenElements.has(tagName)) {
      throw new TypeError(`Active HTML element is not allowed: ${tagName}`);
    }
    if (tagName === "source" && parentTagName !== "picture" && parentTagName !== "video" && parentTagName !== "audio") {
      throw new TypeError("Source elements require a picture, video, or audio parent");
    }
    const attributes = attributeMap(node);
    if (tagName === "meta" && (attributes.get("http-equiv") ?? "").trim().toLowerCase() === "refresh") {
      throw new TypeError("Meta refresh is not allowed");
    }
    if (tagName === "link") {
      validateLink(attributes);
    }

    for (const attribute of node.attrs ?? []) {
      const name = attribute.name.toLowerCase();
      if (name.startsWith("on")) {
        throw new TypeError("Event-handler attributes are not allowed");
      }
      if (name === "ping" || name === "srcset") {
        throw new TypeError(`${name} attributes are not allowed`);
      }
      if (name === "style") {
        dependencies.addAll(validateTemplateCss(`a{${attribute.value}}`, files.files, sourcePath));
      } else if (urlAttributes.has(name)) {
        addAttributeDependencies(
          attribute.value,
          sourcePath,
          files,
          expectedMediaForAttribute(tagName, name, parentTagName),
          dependencies,
        );
      }
    }
    if (tagName === "style") {
      dependencies.addAll(validateTemplateCss(textContent(node), files.files, sourcePath));
    }
  }

  for (const child of node.childNodes ?? []) {
    walkHtml(child, sourcePath, files, dependencies, tagName ?? parentTagName);
  }
  if (node.content !== undefined) {
    walkHtml(node.content, sourcePath, files, dependencies, tagName ?? parentTagName);
  }
}

export function validateTemplateHtml(
  source: string,
  files: readonly TemplateFileRecord[],
  sourcePath: string,
): readonly LogicalPath[] {
  assertContentSource(source, "HTML");
  const parsedSourcePath = parseLogicalPath(sourcePath);
  const indexedFiles = indexFiles(files);
  const sourceRecord = indexedFiles.records.get(parsedSourcePath);
  if (sourceRecord === undefined || sourceRecord.mediaType !== "text/html") {
    throw new TypeError("HTML source path must reference a declared HTML file");
  }
  const document = parse(source, { scriptingEnabled: false }) as unknown as HtmlNode;
  const dependencies = new DependencyCollector();
  walkHtml(document, parsedSourcePath, indexedFiles, dependencies);
  return dependencies.finish();
}

function extractUrl(node: ValueNode): string {
  if (node.type !== "function") {
    throw new TypeError("Invalid CSS URL");
  }
  const contents = node.nodes.filter((child) => child.type !== "space" && child.type !== "comment");
  if (contents.length !== 1 || (contents[0]!.type !== "string" && contents[0]!.type !== "word")) {
    throw new TypeError("CSS URL must contain one local path");
  }
  return contents[0]!.value;
}

function validateCssValue(
  value: string,
  sourcePath: LogicalPath,
  files: DeclaredFileIndex,
  dependencies: DependencyCollector,
  expectedPrefixes: readonly string[] = ["image/"],
): void {
  valueParser(decodeCssEscapes(value)).walk((node) => {
    if (node.type !== "function") {
      return;
    }
    const name = node.value.toLowerCase();
    if (forbiddenCssFunctions.has(name)) {
      throw new TypeError(`CSS function is not allowed: ${name}`);
    }
    if (name === "url") {
      const path = resolveDependency(extractUrl(node), sourcePath, files, expectedPrefixes);
      if (path !== undefined) {
        dependencies.add(path);
      }
      return false;
    }
  });
}

function canonicalAtRule(rule: AtRule): { readonly name: string; readonly params: string } {
  const directName = decodeCssEscapes(rule.name).toLowerCase();
  if (allowedAtRules.has(directName) || directName === "import" || !rule.params.startsWith("\\")) {
    return { name: directName, params: decodeCssEscapes(rule.params) };
  }

  const combined = decodeCssEscapes(`${rule.name}${rule.params}`);
  const lowerCombined = combined.toLowerCase();
  for (const candidate of cssAtRuleNames) {
    if (lowerCombined.startsWith(candidate) && isCssWhitespace(combined[candidate.length] ?? " ")) {
      return { name: candidate, params: combined.slice(candidate.length).trimStart() };
    }
  }
  return { name: directName, params: decodeCssEscapes(rule.params) };
}

function validateAtRule(
  rule: AtRule,
  sourcePath: LogicalPath,
  files: DeclaredFileIndex,
  dependencies: DependencyCollector,
): void {
  const { name, params } = canonicalAtRule(rule);
  if (name === "import" || !allowedAtRules.has(name)) {
    throw new TypeError(`CSS at-rule is not allowed: ${name}`);
  }
  validateCssValue(params, sourcePath, files, dependencies);
}

function validateDeclaration(
  declaration: Declaration,
  sourcePath: LogicalPath,
  files: DeclaredFileIndex,
  dependencies: DependencyCollector,
): void {
  const property = decodeCssEscapes(declaration.prop).toLowerCase();
  if (property === "behavior" || property === "-moz-binding") {
    throw new TypeError(`CSS property is not allowed: ${property}`);
  }
  const parent = declaration.parent;
  const expectedPrefixes =
    property === "src" && parent?.type === "atrule" && canonicalAtRule(parent).name === "font-face"
      ? ["font/"]
      : ["image/"];
  validateCssValue(declaration.value, sourcePath, files, dependencies, expectedPrefixes);
}

function walkCss(
  root: Root,
  sourcePath: LogicalPath,
  files: DeclaredFileIndex,
  dependencies: DependencyCollector,
): void {
  root.walk((node) => {
    if (node.type === "atrule") {
      validateAtRule(node, sourcePath, files, dependencies);
    } else if (node.type === "decl") {
      validateDeclaration(node, sourcePath, files, dependencies);
    }
  });
}

export function validateTemplateCss(
  source: string,
  files: readonly TemplateFileRecord[],
  sourcePath: string,
): readonly LogicalPath[] {
  assertContentSource(source, "CSS");
  const parsedSourcePath = parseLogicalPath(sourcePath);
  const indexedFiles = indexFiles(files);
  const sourceRecord = indexedFiles.records.get(parsedSourcePath);
  if (sourceRecord === undefined || !["text/css", "text/html"].includes(sourceRecord.mediaType)) {
    throw new TypeError("CSS source path must reference declared HTML or CSS");
  }
  let root: Root;
  try {
    root = postcss.parse(source, { from: undefined, map: false });
  } catch {
    throw new TypeError("CSS source is invalid");
  }
  const dependencies = new DependencyCollector();
  walkCss(root, parsedSourcePath, indexedFiles, dependencies);
  return dependencies.finish();
}
