import { Buffer } from "node:buffer";
import { buffer } from "node:stream/consumers";
import { describe, expect, it } from "vitest";
import { ZipFile } from "yazl";
import {
  composePortableSkillMarkdown,
  parsePortableSkillMarkdown,
  readSkillArchive,
  writeSkillArchive,
} from "../src/internal/utility/resources/skill-archive.js";

const markdown = `---
name: 2d-animation
description: >-
  Prepare a shot: from reference to key frames.
license: LICENSE.txt
compatibility: Requires a drawing tool.
metadata:
  publisher: onePix
  version: "1.0"
allowed-tools: Read
---
# Animation

See [the shot guide](references/shot.md).
`;

async function zip(entries: Array<{ path: string; contents: Buffer | string; mode?: number }>): Promise<Buffer> {
  const archive = new ZipFile();
  const result = buffer(archive.outputStream);
  for (const { path, contents, mode } of entries) {
    archive.addBuffer(Buffer.from(contents), path, { compress: false, ...(mode === undefined ? {} : { mode }) });
  }
  archive.end();
  return result;
}

describe("Agent Skills ZIP archives", () => {
  it("reads a named skill, preserving YAML and arbitrary portable files", async () => {
    const png = Buffer.from([137, 80, 78, 71, 0, 130]);
    const archive = await zip([
      { path: "__MACOSX/._2d-animation", contents: "Finder metadata" },
      { path: "2d-animation/SKILL.md", contents: markdown },
      { path: "2d-animation/LICENSE.txt", contents: "license terms" },
      { path: "2d-animation/references/shot.md", contents: "Reference text" },
      { path: "2d-animation/assets/光.png", contents: png },
      { path: "2d-animation/scripts/__init__.py", contents: "" },
    ]);
    const parsed = await readSkillArchive(archive);
    expect(parsed).toMatchObject({ name: "2d-animation", description: "Prepare a shot: from reference to key frames.", markdown });
    expect(parsed.files.map(({ path, encoding }) => [path, encoding])).toEqual([
      ["LICENSE.txt", "utf8"], ["references/shot.md", "utf8"], ["assets/光.png", "base64"], ["scripts/__init__.py", "utf8"],
    ]);
    expect(Buffer.from(parsed.files[2]!.bytes)).toEqual(png);
    expect(parsed.files[3]!.bytes.byteLength).toBe(0);
    const exported = await writeSkillArchive(parsed.markdown, parsed.files);
    expect(Buffer.from(exported).includes(Buffer.from("2d-animation/SKILL.md"))).toBe(true);
    expect(await readSkillArchive(exported)).toEqual(parsed);
  });

  it("accepts a flat archive and retains exact UTF-8 BOM and line endings", async () => {
    const source = "\ufeff" + markdown.replaceAll("\n", "\r\n");
    expect((await readSkillArchive(await zip([{ path: "SKILL.md", contents: source }]))).markdown).toBe(source);
  });

  it("accepts a lowercase skill.md and writes the canonical uppercase filename", async () => {
    const parsed = await readSkillArchive(await zip([{ path: "2d-animation/skill.md", contents: markdown }]));
    expect(parsed.name).toBe("2d-animation");
    const exported = Buffer.from(await writeSkillArchive(parsed.markdown, parsed.files));
    expect(exported.includes(Buffer.from("2d-animation/SKILL.md"))).toBe(true);
    expect(exported.includes(Buffer.from("2d-animation/skill.md"))).toBe(false);
  });

  it("keeps original Markdown when unchanged and retains optional metadata across an edit", () => {
    const original = parsePortableSkillMarkdown(markdown);
    expect(composePortableSkillMarkdown({ ...original, original: markdown })).toBe(markdown);
    const updated = composePortableSkillMarkdown({ ...original, original: markdown, description: "Prepare 2D scenes.", body: "# New guide\n" });
    expect(parsePortableSkillMarkdown(updated)).toMatchObject({ name: "2d-animation", description: "Prepare 2D scenes.", body: "# New guide\n",
      frontmatter: { license: "LICENSE.txt", compatibility: "Requires a drawing tool.", metadata: { publisher: "onePix", version: "1.0" }, "allowed-tools": "Read" } });
  });

  it("rejects a missing skill, a mismatched folder and multiple skill roots", async () => {
    for (const entries of [[{ path: "references/readme.md", contents: "only reference" }],
      [{ path: "other/SKILL.md", contents: markdown }],
      [{ path: "SKILL.md", contents: markdown }, { path: "other/SKILL.md", contents: markdown }]]) {
      await expect(readSkillArchive(await zip(entries))).rejects.toThrow(/skill root/i);
    }
  });

  it("rejects path traversal, file and folder collisions, duplicates and symlinks", async () => {
    const good = { path: "SKILL.md", contents: markdown };
    const traversal = await zip([good, { path: "aa/unsafe", contents: "marker" }]);
    const filename = Buffer.from("aa/unsafe");
    Buffer.from("../unsafe").copy(traversal, traversal.indexOf(filename));
    Buffer.from("../unsafe").copy(traversal, traversal.indexOf(filename));
    await expect(readSkillArchive(traversal)).rejects.toThrow();
    for (const entries of [[{ path: "reference/x.txt", contents: "first" }, { path: "reference/X.txt", contents: "second" }],
      [{ path: "reference/x", contents: "file" }, { path: "reference/x/y.txt", contents: "subfile" }],
      [{ path: "reference/link", contents: "relative-target", mode: 0o120777 }]]) {
      await expect(readSkillArchive(await zip([good, ...entries]))).rejects.toThrow(/path|entry type/i);
    }
  });

  it("rejects corrupt streams and oversized uncompressed content", async () => {
    const corrupt = await zip([{ path: "SKILL.md", contents: markdown }, { path: "references/readme.md", contents: "integrity marker" }]);
    corrupt[corrupt.indexOf("integrity marker")] = 88;
    await expect(readSkillArchive(corrupt)).rejects.toThrow(/integrity/i);

    const compressed = new ZipFile();
    const result = buffer(compressed.outputStream);
    compressed.addBuffer(Buffer.from(markdown), "SKILL.md");
    compressed.addBuffer(Buffer.alloc(2 * 1024 * 1024), "assets/oversized.dat");
    compressed.end();
    await expect(readSkillArchive(await result)).rejects.toThrow(/size limit/i);
  });
});
