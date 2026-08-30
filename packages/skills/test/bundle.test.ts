import { describe, expect, it } from "vitest";

import {
  parseSkillMarkdownV1,
  skillBundleSourceV2Schema,
} from "../src/index.js";

function validManifest() {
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
  };
}

describe("Skill Bundle V2 ingress", () => {
  it("accepts one strict text bundle and freezes it", () => {
    const source = skillBundleSourceV2Schema.parse({
      files: [{ content: "# Research\n", encoding: "utf8", media_type: "text/markdown", path: "SKILL.md" }],
      manifest: validManifest(),
      schema_version: 2,
    });
    expect(Object.isFrozen(source)).toBe(true);
  });

  it.each(["../SKILL.md", "/tmp/SKILL.md", "references\\a.md"])("rejects unsafe path %s", (path) => {
    expect(() => skillBundleSourceV2Schema.parse({
      files: [{ content: "x", encoding: "utf8", media_type: "text/plain", path }],
      manifest: validManifest(),
      schema_version: 2,
    })).toThrow();
  });

  it("parses only name and description frontmatter", () => {
    expect(parseSkillMarkdownV1("---\nname: research\ndescription: Find sources.\n---\n# Steps\n")).toEqual({
      body: "# Steps\n",
      description: "Find sources.",
      name: "research",
    });
  });

  it("rejects frontmatter directives", () => {
    expect(() => parseSkillMarkdownV1("---\n%TAG !e! tag:example.com,2026:\n---\nname: research\ndescription: Find sources.\n---\n# Steps\n"))
      .toThrow("Invalid SKILL.md frontmatter");
  });
});
