import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { compileSkillBundleV2 } from "../src/index.js";

const digests = {
  digest: async (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex"),
};

function manifest(overrides: Record<string, unknown> = {}) {
  return {
    capabilities: ["research.web"],
    dependencies: { commands: [{ id: "web.search", version: "1.0.0" }], skills: [] },
    description: "Research public sources.",
    execution: {
      completion_artifact_kinds: ["research-dossier"],
      max_retries: 1,
      max_turns: 8,
      worker_role: "web-research-worker",
    },
    id: "web-research",
    permissions: {
      browser: false,
      credential_slots: [],
      network_hosts: [],
      scripts: false,
      workspace_prefixes: ["research/"],
    },
    schema_version: 2,
    version: "1.0.0",
    ...overrides,
  };
}

function skillMarkdown(name: string, description = "Research public sources."): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n# Research\n`;
}

function textFile(path: string, content: string) {
  return { content, encoding: "utf8" as const, media_type: "text/markdown", path };
}

function sourceWithFiles(files: readonly ReturnType<typeof textFile>[]) {
  return { files, manifest: manifest(), schema_version: 2 as const };
}

describe("compileSkillBundleV2", () => {
  it("sorts files and binds every byte into one bundle digest", async () => {
    const compiled = await compileSkillBundleV2(sourceWithFiles([
      textFile("references/z.md", "z"),
      textFile("SKILL.md", skillMarkdown("web-research")),
      textFile("references/a.md", "a"),
    ]), digests);

    expect(compiled.files.map((file) => file.path)).toEqual([
      "SKILL.md",
      "references/a.md",
      "references/z.md",
    ]);
    expect(compiled.bundle_digest).toMatch(/^[a-f0-9]{64}$/u);
    expect(Object.isFrozen(compiled.files)).toBe(true);

    const changed = await compileSkillBundleV2(sourceWithFiles([
      textFile("references/z.md", "changed"),
      textFile("SKILL.md", skillMarkdown("web-research")),
      textFile("references/a.md", "a"),
    ]), digests);
    expect(changed.bundle_digest).not.toBe(compiled.bundle_digest);
  });

  it("rejects undeclared script authority", async () => {
    await expect(compileSkillBundleV2(sourceWithFiles([
      textFile("SKILL.md", skillMarkdown("web-research")),
      textFile("scripts/run.mjs", "export default () => ({ ok: true });"),
    ]), digests)).rejects.toThrow("script");
  });

  it.each(["assets", "references", "scripts", "templates", "tests"])(
    "rejects inventory root-name file %s even when its child path is present",
    async (directory) => {
      await expect(compileSkillBundleV2(sourceWithFiles([
        textFile("SKILL.md", skillMarkdown("web-research")),
        textFile(directory, "not a directory"),
        textFile(`${directory}/example.md`, "a legitimate child"),
      ]), digests)).rejects.toThrow("inventory");
    },
  );

  it("rejects SKILL.md frontmatter that disagrees with machine authority", async () => {
    await expect(compileSkillBundleV2(sourceWithFiles([
      textFile("SKILL.md", skillMarkdown("another-skill")),
    ]), digests)).rejects.toThrow("identity");
  });
});
