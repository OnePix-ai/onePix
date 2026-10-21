import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { afterEach, describe, expect, it } from "vitest";

import { loadCompiledAgentSkills } from "../../src/utility/agent/compiled-skills.js";

const temporaryRoots: string[] = [];

afterEach(async context => {
  const roots = temporaryRoots.splice(0);
  if (context.task.result?.state !== "pass") {
    console.error("Retained failed compiled-skill fixtures", roots);
    return;
  }
  await Promise.all(roots.map(root => rm(root, { force: true, recursive: true })));
});

describe("compiled built-in Agent Skills", () => {
  it("covers every shipped skill with its exact packaged example", async () => {
    const { loadPackagedResourceExamples } = await import("@onepix/resources/node");
    const root = join(process.cwd(), "resources"), loaded = await loadCompiledAgentSkills(root), examples = await loadPackagedResourceExamples(root);
    expect(Object.keys(examples.body.skills).sort()).toEqual(loaded.bundles.map(bundle => bundle.manifest.id).sort());
  });
  it("loads primary planning policy directly from the current skill package", async () => {
    const loaded = await loadCompiledAgentSkills(join(process.cwd(), "resources"));
    const primary = loaded.bundles.find(bundle => bundle.manifest.id === "script-to-video");
    expect(primary?.manifest).toMatchObject({
      planning: {
        pipeline: { id: "standard", version: "1.0.0" },
        allowed_tools: expect.arrayContaining([{ id: "media.render", version: "1.0.0" }]),
        input_schema: { type: "object" },
        output_schema: { type: "object" },
      },
    });
  });
  it("restores V1 compatibility manifests and verified V2 runtime bundles", async () => {
    const loaded = await loadCompiledAgentSkills(join(process.cwd(), "resources"));

    expect(loaded.manifests).toHaveLength(10);
    expect(loaded.bundles).toHaveLength(18);
    expect(loaded.bundles.find(({ manifest }) => manifest.id === "web-research"))
      .toMatchObject({ manifest: { schema_version: 2, version: "1.0.0" } });
    expect(loaded.bundles.find(({ manifest }) => manifest.id === "browser-research"))
      .toMatchObject({
        manifest: {
          dependencies: {
            commands: expect.arrayContaining([
              { id: "browser.open", version: "1.0.0" },
              { id: "browser.follow", version: "1.0.0" },
            ]),
          },
          permissions: { browser: true },
        },
      });
    expect(loaded.bundles.filter(({ manifest }) =>
      manifest.id === "exa-search-connector" || manifest.id === "tavily-search-connector"
    )).toEqual(expect.arrayContaining([
      expect.objectContaining({
        manifest: expect.objectContaining({
          permissions: expect.objectContaining({ browser: false }),
        }),
      }),
    ]));
  });

  it("rejects bundle byte drift before registration", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-compiled-skills-"));
    temporaryRoots.push(root);
    await cp(join(process.cwd(), "resources", "compiled-skills"), join(root, "compiled-skills"), {
      recursive: true,
    });
    const index = JSON.parse(await readFile(join(root, "compiled-skills", "index.v2.json"), "utf8")) as {
      entries: Array<{ path: string }>;
    };
    const path = join(root, "compiled-skills", index.entries[0]!.path);
    await writeFile(path, `${await readFile(path, "utf8")}\n`, "utf8");

    await expect(loadCompiledAgentSkills(root)).rejects.toThrow("invalid");
  });
});
