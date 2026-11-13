import { cp, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { FileResourceAttachmentStore } from "@onepix/persistence";
import { loadPackagedKnowledgeSources, loadPackagedResourceExamples, StyleFontLoader } from "@onepix/resources/node";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const repositoryRoot = fileURLToPath(new URL("../../../", import.meta.url));

describe("packaged creation boot resources", () => {
  it("loads the knowledge and skill examples copied by the installer configuration", async () => {
    const config = parse(await readFile(join(repositoryRoot, "electron-builder.yml"), "utf8")) as {
      extraResources: Array<{ from: string; to: string }>;
    };
    const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-package-creation-")));
    try {
      for (const resource of config.extraResources) {
        if (!["knowledge", "agent-resource-examples.v1.json"].includes(resource.to)) continue;
        await cp(resolve(repositoryRoot, "apps/desktop", resource.from), join(root, resource.to), { recursive: true });
      }
      const knowledge = await loadPackagedKnowledgeSources(root);
      expect(knowledge.map(source => source.body.collection_id)).toEqual([
        "creative-briefing", "video-storytelling", "production-common-sense", "production-repair",
        "source-material-editing", "production-templates",
      ]);
      for (const source of knowledge) {
        expect(source.body.display_name).toMatch(/^\p{Script=Han}.* · [A-Za-z]/u);
        for (const document of source.body.documents) {
          expect(document.display_name).toMatch(/^\p{Script=Han}.* · [A-Za-z]/u);
          expect(document.display_name).not.toMatch(/\.md$/iu);
          expect(document.content).toMatch(/^# [^\n]+\n[A-Za-z][^\n]+\n\n[\s\S]+/u);
          expect(document.content.startsWith(`# ${document.display_name}\n`)).toBe(true);
        }
      }
      const examples = await loadPackagedResourceExamples(root);
      expect(Object.keys(examples.body.skills).length).toBeGreaterThan(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each([
    ["noto-sans", "086bfcad0e112af1c9ac0cdea1744dfb11dfdda61906ceee1b32439437096add"],
    ["noto-sans-sc", "a5822f9d6ef83d113dd94741221c16ba7a321f63033a02bd164968188995d547"],
  ] as const)("loads the protected %s font copied by the installer configuration", async (id, digest) => {
    const config = parse(await readFile(join(repositoryRoot, "electron-builder.yml"), "utf8")) as {
      extraResources: Array<{ from: string; to: string; filter?: string[] }>;
    };
    const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-package-font-")));
    try {
      for (const resource of config.extraResources) {
        if (resource.to !== "fonts") continue;
        const sourceRoot = resolve(repositoryRoot, "apps/desktop", resource.from);
        await cp(sourceRoot, join(root, resource.to), {
          recursive: true,
          filter: source => source === sourceRoot || resource.filter === undefined || resource.filter.includes(basename(source)),
        });
      }
      const loader = new StyleFontLoader({
        packagedRoot: root,
        files: new FileResourceAttachmentStore({ root: join(root, "files"), isSystemId: () => false }),
      });
      const scope = { kind: "global" } as const;
      const font = await loader.load(
        { actor: "agent", task_scope: scope, allow_global: true },
        { id: "onepix-neutral.brand", kind: "style", scope },
        { kind: "packaged", id, digest },
      );
      expect(font).toMatchObject({ digest, media_type: "font/woff2", license: "OFL-1.1" });
      expect(new TextDecoder().decode(font.bytes.subarray(0, 4))).toBe("wOF2");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
