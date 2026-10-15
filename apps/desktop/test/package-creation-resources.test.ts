import { cp, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { loadPackagedKnowledgeSources, loadPackagedResourceExamples } from "@onepix/resources/node";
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
      expect(knowledge.map(source => source.body.collection_id)).toEqual(["creative-briefing", "video-storytelling"]);
      const examples = await loadPackagedResourceExamples(root);
      expect(Object.keys(examples.body.skills).length).toBeGreaterThan(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
