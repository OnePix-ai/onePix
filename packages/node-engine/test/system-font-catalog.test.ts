import { createHash } from "node:crypto";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SystemFontCatalog } from "../src/internal/utility/fonts/system-font-catalog.js";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "onepix-system-fonts-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("system font catalog", () => {
  it("selects a TTC face by its localized family and packs only that face's tables", async () => {
    await writeFile(join(root, "collection.ttc"), collection([
      { family: "Example Sans", localized: "示例黑体", style: "Bold", weight: 700, glyphs: "bold-face" },
      { family: "Example Song", localized: "示例宋体", style: "Regular", weight: 400, glyphs: "regular-face" },
    ]));
    const catalog = new SystemFontCatalog({ roots: [root] });

    const matches = await catalog.list({ query: "宋体" });
    expect(matches).toHaveLength(1);
    expect(matches[0]).toEqual({
      id: expect.stringMatching(/^system-font-[a-f0-9]{64}$/u),
      family: "Example Song",
      aliases: ["示例宋体"],
      style: "Regular",
      weight: 400,
    });

    const loaded = await catalog.load(matches[0]!.id);
    const woff = Buffer.from(loaded.bytes);
    expect(loaded).toMatchObject({ face: matches[0], media_type: "font/woff" });
    expect(loaded.digest).toBe(createHash("sha256").update(woff).digest("hex"));
    expect(woff.toString("ascii", 0, 4)).toBe("wOFF");
    expect(woff.readUInt32BE(8)).toBe(woff.length);
    expect(woffTable(woff, "glyf")).toEqual(Buffer.from("regular-face"));
    expect(await new SystemFontCatalog({ roots: [root] }).load(matches[0]!.id)).toEqual(loaded);
  });

  it("rejects an old identifier after the selected file is replaced", async () => {
    const file = join(root, "font.ttf");
    const face = { family: "Example", localized: "示例", style: "Regular", weight: 400, glyphs: "version 1" };
    await writeFile(file, standalone(face));
    const catalog = new SystemFontCatalog({ roots: [root] });
    const [original] = await catalog.list();
    await writeFile(file, standalone({ ...face, glyphs: "version 2 and more" }));

    await expect(catalog.load(original!.id)).rejects.toThrow("System font is unavailable");
    const [updated] = await catalog.list();
    expect(updated?.id).not.toBe(original?.id);
    expect(await catalog.load(updated!.id)).toMatchObject({ face: updated });
  });

  it("ignores unreadable font formats and symlinked files outside configured directories", async () => {
    const outside = await mkdtemp(join(tmpdir(), "onepix-system-fonts-outside-"));
    try {
      const file = join(outside, "outside.ttf");
      await writeFile(file, standalone({ family: "Outside", localized: "外部", style: "Regular", weight: 400, glyphs: "outside" }));
      if (process.platform !== "win32") {
        await symlink(file, join(root, "symlink.ttf"));
        await symlink(outside, join(root, "symlink-directory"));
      }
      await writeFile(join(root, "spoofed.ttf"), "arbitrary file data");
      const malformed = standalone({ family: "Malformed", localized: "错误", style: "Regular", weight: 400, glyphs: "malformed" });
      malformed.writeUInt32BE(0xffff_fff0, 20);
      await writeFile(join(root, "malformed.ttf"), malformed);
      const catalog = new SystemFontCatalog({ roots: [root] });

      await expect(catalog.list()).resolves.toEqual([]);
      await expect(catalog.load(file)).rejects.toThrow("System font is unavailable");
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});

type FaceFixture = { family: string; localized: string; style: string; weight: number; glyphs: string };

function collection(faces: readonly FaceFixture[]): Buffer {
  const directorySize = 12 + faces.length * 4;
  const header = Buffer.alloc(directorySize);
  header.write("ttcf");
  header.writeUInt32BE(0x0001_0000, 4);
  header.writeUInt32BE(faces.length, 8);
  let offset = directorySize;
  const buffers = faces.map((face, index) => {
    header.writeUInt32BE(offset, 12 + index * 4);
    const buffer = standalone(face, offset);
    offset += buffer.length;
    return buffer;
  });
  return Buffer.concat([header, ...buffers]);
}

function standalone(face: FaceFixture, base = 0): Buffer {
  const os2 = Buffer.alloc(96);
  os2.writeUInt16BE(face.weight, 4);
  const head = Buffer.alloc(54);
  head.writeUInt32BE(0x0001_0000);
  head.writeUInt32BE(0x0001_0000, 4);
  head.writeUInt32BE(0x5f0f_3cf5, 12);
  const tables = {
    "OS/2": os2,
    cmap: Buffer.alloc(4),
    glyf: Buffer.from(face.glyphs),
    head,
    name: names(face),
  };
  const entries = Object.entries(tables);
  const directory = Buffer.alloc(12 + entries.length * 16);
  directory.writeUInt32BE(0x0001_0000);
  directory.writeUInt16BE(entries.length, 4);
  let offset = directory.length;
  const tableBuffers = entries.map(([tag, table], index) => {
    const entry = 12 + index * 16;
    directory.write(tag, entry);
    directory.writeUInt32BE(base + offset, entry + 8);
    directory.writeUInt32BE(table.length, entry + 12);
    const padded = Buffer.alloc(Math.ceil(table.length / 4) * 4);
    table.copy(padded);
    offset += padded.length;
    return padded;
  });
  return Buffer.concat([directory, ...tableBuffers]);
}

function names(face: FaceFixture): Buffer {
  const entries = [
    { id: 1, language: 1033, name: face.family },
    { id: 1, language: 2052, name: face.localized },
    { id: 2, language: 1033, name: face.style },
  ];
  const header = Buffer.alloc(6 + entries.length * 12);
  header.writeUInt16BE(entries.length, 2);
  header.writeUInt16BE(header.length, 4);
  let offset = 0;
  const strings = entries.map(({ id, language, name }, index) => {
    const entry = 6 + index * 12;
    const bytes = Buffer.from(name, "utf16le").swap16();
    header.writeUInt16BE(3, entry);
    header.writeUInt16BE(1, entry + 2);
    header.writeUInt16BE(language, entry + 4);
    header.writeUInt16BE(id, entry + 6);
    header.writeUInt16BE(bytes.length, entry + 8);
    header.writeUInt16BE(offset, entry + 10);
    offset += bytes.length;
    return bytes;
  });
  return Buffer.concat([header, ...strings]);
}

function woffTable(woff: Buffer, tag: string): Buffer | undefined {
  for (let index = 0; index < woff.readUInt16BE(12); index += 1) {
    const entry = 44 + index * 20;
    if (woff.toString("ascii", entry, entry + 4) !== tag) continue;
    const offset = woff.readUInt32BE(entry + 4);
    const length = woff.readUInt32BE(entry + 8);
    const data = woff.subarray(offset, offset + length);
    return length === woff.readUInt32BE(entry + 12) ? data : inflateSync(data);
  }
  return undefined;
}
