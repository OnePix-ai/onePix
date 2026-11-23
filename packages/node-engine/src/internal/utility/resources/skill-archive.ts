import { Buffer } from "node:buffer";
import { buffer } from "node:stream/consumers";
import { crc32 } from "node:zlib";
import { skillArchiveMaxBytes } from "@onepix/contracts";
import {
  MAX_SKILL_BUNDLE_ASSET_BYTES,
  MAX_SKILL_BUNDLE_BYTES,
  MAX_SKILL_BUNDLE_FILES,
  MAX_SKILL_BUNDLE_TEXT_FILE_BYTES,
  MAX_SKILL_MARKDOWN_BYTES,
  skillBundlePathV2Schema,
} from "@onepix/skills";
import { fromBuffer, type Entry, type ZipFile as ReadZipFile } from "yauzl";
import { ZipFile } from "yazl";
import { isMap, parseDocument, stringify } from "yaml";

const maxArchiveEntries = MAX_SKILL_BUNDLE_FILES * 4;
const markdownPath = "SKILL.md";
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export class SkillArchiveError extends Error {
  readonly reason: "invalid_zip" | "invalid_root" | "invalid_markdown" | "invalid_path" | "size_limit";

  constructor(reason: SkillArchiveError["reason"], message: string) {
    super(message);
    this.name = "SkillArchiveError";
    this.reason = reason;
  }
}

interface PortableSkillMarkdown {
  readonly name: string;
  readonly description: string;
  readonly body: string;
  readonly frontmatter: Readonly<Record<string, unknown>>;
}

interface SkillArchiveFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

interface DecodedSkillArchiveFile extends SkillArchiveFile {
  readonly encoding: "utf8" | "base64";
  readonly media_type: string;
}

export function parsePortableSkillMarkdown(markdown: string): PortableSkillMarkdown {
  if (Buffer.byteLength(markdown) > MAX_SKILL_MARKDOWN_BYTES) {
    throw new SkillArchiveError("size_limit", "SKILL.md exceeds the skill archive size limit");
  }
  const match = /^\uFEFF?---[\t ]*\r?\n(?<yaml>[\s\S]*?)^---[\t ]*(?:\r?\n|$)/mu.exec(markdown);
  if (match?.index !== 0 || match.groups?.yaml === undefined) throw invalidMarkdown();
  let frontmatter: Record<string, unknown>;
  try {
    const document = parseDocument(match.groups.yaml, { schema: "core", logLevel: "silent" });
    if (document.errors.length || document.warnings.length || !isMap(document.contents)) throw invalidMarkdown();
    frontmatter = document.toJS({ maxAliasCount: 0 });
  } catch {
    throw invalidMarkdown();
  }
  const { name, description, license, compatibility, metadata, "allowed-tools": allowedTools } = frontmatter;
  if (typeof name !== "string" || name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name) ||
      typeof description !== "string" || description.trim().length === 0 || [...description].length > 1_024 ||
      (license !== undefined && typeof license !== "string") ||
      (compatibility !== undefined && (typeof compatibility !== "string" || compatibility.trim().length === 0 || [...compatibility].length > 500)) ||
      (allowedTools !== undefined && typeof allowedTools !== "string") ||
      (metadata !== undefined && (metadata === null || typeof metadata !== "object" || Array.isArray(metadata) ||
        Object.values(metadata).some(value => typeof value !== "string")))) {
    throw invalidMarkdown();
  }
  return { name, description, body: markdown.slice(match[0].length), frontmatter };
}

/** Keep portable metadata when the skill instructions are edited in onePix. */
export function composePortableSkillMarkdown({
  original, name, description, body,
}: Pick<PortableSkillMarkdown, "name" | "description" | "body"> & { readonly original?: string }): string {
  const parsed = original === undefined ? undefined : parsePortableSkillMarkdown(original);
  if (original !== undefined && parsed?.name === name && parsed.description === description && parsed.body === body) return original;
  const frontmatter = stringify({ ...parsed?.frontmatter, name, description }, { lineWidth: 0 });
  const markdown = `---\n${frontmatter}---\n${body}`;
  parsePortableSkillMarkdown(markdown);
  return markdown;
}

export async function readSkillArchive(bytes: Uint8Array): Promise<{
  readonly name: string;
  readonly description: string;
  readonly markdown: string;
  readonly files: readonly DecodedSkillArchiveFile[];
}> {
  if (bytes.byteLength > skillArchiveMaxBytes) throw sizeLimit();
  const archive = await new Promise<ReadZipFile>((resolve, reject) => {
    fromBuffer(Buffer.from(bytes), { autoClose: false, lazyEntries: true, strictFileNames: true }, (error, zip) => {
      if (error) reject(invalidZip());
      else resolve(zip);
    });
  });
  try {
    const entries = await readEntries(archive);
    const roots = entries.filter(entry => /^(?:[^/]+\/)?SKILL\.md$/iu.test(entry.fileName));
    if (roots.length !== 1) throw invalidRoot();
    const primary = roots[0]!;
    if (primary.uncompressedSize > MAX_SKILL_MARKDOWN_BYTES) throw sizeLimit();
    const prefix = primary.fileName.slice(0, -markdownPath.length);
    let markdown: string;
    try {
      markdown = utf8.decode(await entryBytes(archive, primary));
    } catch (error) {
      if (error instanceof SkillArchiveError) throw error;
      throw invalidMarkdown();
    }
    const { name, description } = parsePortableSkillMarkdown(markdown);
    if ((prefix && prefix !== `${name}/`) || entries.some(entry => !entry.fileName.startsWith(prefix))) throw invalidRoot();

    const files: DecodedSkillArchiveFile[] = [];
    for (const entry of entries) {
      if (entry === primary) continue;
      const path = entry.fileName.slice(prefix.length);
      if (!skillBundlePathV2Schema.safeParse(path).success) throw invalidPath();
      const content = await entryBytes(archive, entry);
      const format = classify(path, content);
      if (format.encoding === "utf8" && content.byteLength > MAX_SKILL_BUNDLE_TEXT_FILE_BYTES) throw sizeLimit();
      files.push({ path, bytes: content, ...format });
    }
    return { name, description, markdown, files };
  } finally {
    archive.close();
  }
}

export async function writeSkillArchive(markdown: string, files: readonly SkillArchiveFile[]): Promise<Uint8Array> {
  const { name } = parsePortableSkillMarkdown(markdown);
  const entries = [{ path: markdownPath, bytes: Buffer.from(markdown) }, ...files];
  if (entries.length > MAX_SKILL_BUNDLE_FILES) throw sizeLimit();
  const paths = new ArchivePaths();
  let size = 0;
  for (const entry of entries) {
    if (!skillBundlePathV2Schema.safeParse(entry.path).success) throw invalidPath();
    paths.add(entry.path, false);
    const format = classify(entry.path, entry.bytes);
    const limit = format.encoding === "utf8" ? MAX_SKILL_BUNDLE_TEXT_FILE_BYTES : MAX_SKILL_BUNDLE_ASSET_BYTES;
    size += entry.bytes.byteLength;
    if (size > MAX_SKILL_BUNDLE_BYTES || entry.bytes.byteLength > limit) throw sizeLimit();
  }

  const archive = new ZipFile();
  // Buffer only validated inputs. The output is bounded by the decoded capacity plus ZIP headers.
  const output = buffer(archive.outputStream);
  archive.once("error", () => archive.outputStream.emit("error", invalidZip()));
  for (const { path, bytes } of entries) {
    archive.addBuffer(Buffer.from(bytes), `${name}/${path}`, { mode: 0o100644, mtime: new Date("2000-01-01T00:00:00Z") });
  }
  archive.end();
  const result = await output;
  if (result.byteLength > skillArchiveMaxBytes) throw sizeLimit();
  return result;
}

function readEntries(archive: ReadZipFile): Promise<Entry[]> {
  if (archive.entryCount > maxArchiveEntries) return Promise.reject(sizeLimit());
  return new Promise((resolve, reject) => {
    const paths = new ArchivePaths();
    const entries: Entry[] = [];
    let size = 0;
    archive.once("error", () => reject(invalidZip()));
    archive.once("end", () => resolve(entries));
    archive.on("entry", (entry: Entry) => {
      try {
        const directory = entry.fileName.endsWith("/");
        const path = directory ? entry.fileName.slice(0, -1) : entry.fileName;
        paths.add(path, directory);
        const kind = (entry.externalFileAttributes >>> 16) & 0o170000;
        if ((kind !== 0 && kind !== (directory ? 0o040000 : 0o100000)) ||
            (!directory && (entry.externalFileAttributes & 0x10) !== 0) ||
            entry.isEncrypted() || ![0, 8].includes(entry.compressionMethod) ||
            (directory && entry.uncompressedSize !== 0)) {
          throw new SkillArchiveError("invalid_zip", "Unsupported skill archive entry type");
        }
        size += entry.uncompressedSize;
        if (size > MAX_SKILL_BUNDLE_BYTES || entry.uncompressedSize > MAX_SKILL_BUNDLE_ASSET_BYTES) throw sizeLimit();
        if (!directory && !path.startsWith("__MACOSX/") && path.split("/").at(-1) !== ".DS_Store") {
          if (entries.length >= MAX_SKILL_BUNDLE_FILES) throw sizeLimit();
          entries.push(entry);
        }
        archive.readEntry();
      } catch (error) {
        reject(error instanceof SkillArchiveError ? error : invalidZip());
      }
    });
    archive.readEntry();
  });
}

async function entryBytes(archive: ReadZipFile, entry: Entry): Promise<Buffer> {
  try {
    const stream = await new Promise<NodeJS.ReadableStream>((resolve, reject) => archive.openReadStream(entry, (error, input) => {
      if (error) reject(error);
      else resolve(input);
    }));
    const content = await buffer(stream);
    if (content.byteLength !== entry.uncompressedSize || crc32(content) !== entry.crc32) throw invalidZip();
    return content;
  } catch {
    throw new SkillArchiveError("invalid_zip", "Skill archive entry integrity check failed");
  }
}

class ArchivePaths {
  readonly #paths = new Map<string, { path: string; directory: boolean; explicit: boolean }>();

  add(path: string, directory: boolean): void {
    const parts = path.split("/");
    if (path.length > 1_089 || parts.length > 33 || parts.some(part =>
      !part || part === "." || part === ".." || /[\x00-\x1f\x7f\\:*?"<>|]/u.test(part) || /[. ]$/u.test(part) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part))) throw invalidPath();
    let parent = "";
    for (const part of parts) {
      parent = parent ? `${parent}/${part}` : part;
      const explicit = parent === path;
      const isDirectory = !explicit || directory;
      const key = parent.normalize("NFC").toLowerCase();
      const earlier = this.#paths.get(key);
      if (earlier && (earlier.path !== parent || !earlier.directory || !isDirectory || (earlier.explicit && explicit))) {
        throw invalidPath();
      }
      if (!earlier || explicit) this.#paths.set(key, { path: parent, directory: isDirectory, explicit });
    }
  }
}

const binaryTypes: Readonly<Record<string, string>> = {
  avif: "image/avif", gif: "image/gif", jpeg: "image/jpeg", jpg: "image/jpeg", pdf: "application/pdf", png: "image/png", webp: "image/webp", zip: "application/zip",
};
const textTypes: Readonly<Record<string, string>> = { csv: "text/csv", markdown: "text/markdown", md: "text/markdown" };

function classify(path: string, bytes: Uint8Array): Pick<DecodedSkillArchiveFile, "encoding" | "media_type"> {
  const extension = path.split(".").at(-1)!.toLowerCase();
  if (Object.hasOwn(binaryTypes, extension)) return { encoding: "base64", media_type: binaryTypes[extension]! };
  try {
    if (!utf8.decode(bytes).includes("\0")) return { encoding: "utf8", media_type: Object.hasOwn(textTypes, extension) ? textTypes[extension]! : "text/plain" };
  } catch {
    // Binary files need not be UTF-8.
  }
  return { encoding: "base64", media_type: "application/octet-stream" };
}

const invalidZip = () => new SkillArchiveError("invalid_zip", "Invalid skill ZIP archive");
const invalidRoot = () => new SkillArchiveError("invalid_root", "Skill archive must have one skill root matching its SKILL.md name");
const invalidMarkdown = () => new SkillArchiveError("invalid_markdown", "SKILL.md must contain valid Agent Skills frontmatter");
const invalidPath = () => new SkillArchiveError("invalid_path", "Unsafe or duplicate skill archive path");
const sizeLimit = () => new SkillArchiveError("size_limit", "Skill archive exceeds the supported file count or size limit");
