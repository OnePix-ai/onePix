import { describe, expect, it } from "vitest";

import {
  compiledSkillBundleV2Schema,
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

  it.each(["C:/bundle/SKILL.md", "//server/share/SKILL.md"])("rejects rooted Windows path %s", (path) => {
    expect(() => skillBundleSourceV2Schema.parse({
      files: [{ content: "x", encoding: "utf8", media_type: "text/plain", path }],
      manifest: validManifest(),
      schema_version: 2,
    })).toThrow();
  });

  it("rejects normalized duplicate paths", () => {
    expect(() => skillBundleSourceV2Schema.parse({
      files: [
        { content: "a", encoding: "utf8", media_type: "text/plain", path: "references/café.md" },
        { content: "b", encoding: "utf8", media_type: "text/plain", path: "references/café.md" },
      ],
      manifest: validManifest(),
      schema_version: 2,
    })).toThrow();
  });

  it("rejects invalid and oversized Base64 using decoded bytes", () => {
    expect(() => skillBundleSourceV2Schema.parse({
      files: [{ content: "not-base64", encoding: "base64", media_type: "application/octet-stream", path: "assets/data.bin" }],
      manifest: validManifest(),
      schema_version: 2,
    })).toThrow();
    expect(() => skillBundleSourceV2Schema.parse({
      files: [{
        content: Buffer.alloc(1_024 * 1_024 + 1).toString("base64"),
        encoding: "base64",
        media_type: "application/octet-stream",
        path: "assets/data.bin",
      }],
      manifest: validManifest(),
      schema_version: 2,
    })).toThrow();
  });

  it("enforces text and total decoded-byte limits", () => {
    expect(() => skillBundleSourceV2Schema.parse({
      files: [{ content: "a".repeat(256 * 1_024 + 1), encoding: "utf8", media_type: "text/plain", path: "references/large.txt" }],
      manifest: validManifest(),
      schema_version: 2,
    })).toThrow();
    expect(() => skillBundleSourceV2Schema.parse({
      files: Array.from({ length: 5 }, (_, index) => ({
        content: Buffer.alloc(1_024 * 1_024).toString("base64"),
        encoding: "base64" as const,
        media_type: "application/octet-stream",
        path: `assets/${index}.bin`,
      })),
      manifest: validManifest(),
      schema_version: 2,
    })).toThrow();
  });

  it("rejects secret-bearing Base64-decoded content", () => {
    expect(() => skillBundleSourceV2Schema.parse({
      files: [{
        content: Buffer.from("Authorization: Bearer skill-secret").toString("base64"),
        encoding: "base64",
        media_type: "text/plain",
        path: "references/secret.txt",
      }],
      manifest: validManifest(),
      schema_version: 2,
    })).toThrow();
  });

  it("rejects compiled files whose declared size is not their decoded byte length", () => {
    expect(() => compiledSkillBundleV2Schema.parse({
      bundle_digest: "a".repeat(64),
      files: [{
        content: "eA==",
        digest: "b".repeat(64),
        encoding: "base64",
        media_type: "application/octet-stream",
        path: "assets/data.bin",
        size_bytes: 2,
      }],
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

  it("parses quoted scalar frontmatter without enabling general YAML features", () => {
    expect(parseSkillMarkdownV1("---\nname: 'research'\ndescription: \"Find \\u0073ources.\"\n---\n# Steps\n")).toEqual({
      body: "# Steps\n",
      description: "Find sources.",
      name: "research",
    });
  });

  it.each([
    "name: &skill research\ndescription: Find sources.",
    "name: *skill\ndescription: Find sources.",
    "name: research\ndescription: !custom Find sources.",
    "name: research\ndescription: |\n  Find sources.",
    "name: research\nname: duplicate\ndescription: Find sources.",
  ])("rejects non-scalar or duplicate frontmatter: %s", (frontmatter) => {
    expect(() => parseSkillMarkdownV1(`---\n${frontmatter}\n---\n# Steps\n`))
      .toThrow("Invalid SKILL.md frontmatter");
  });

  it("rejects frontmatter directives", () => {
    expect(() => parseSkillMarkdownV1("---\n%TAG !e! tag:example.com,2026:\n---\nname: research\ndescription: Find sources.\n---\n# Steps\n"))
      .toThrow("Invalid SKILL.md frontmatter");
  });
});
