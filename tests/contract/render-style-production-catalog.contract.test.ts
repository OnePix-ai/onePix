import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { renderStyleAgentCatalogSnapshotSchema } from "@onepix/domain";
import { describe, expect, it } from "vitest";

function manifests(directory: string): readonly string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory()
      ? manifests(path)
      : entry.name === "manifest.json" ? [path] : [];
  });
}

describe("packaged render style Agent catalog", () => {
  it("constructs one bounded snapshot from every production manifest", () => {
    const builtins = manifests(resolve("resources/templates/builtin")).map((path) => {
      const manifest = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
      const metadata = manifest.agentMetadata as Record<string, unknown>;
      return {
        bundle: {
          digest: manifest.digest,
          id: manifest.id,
          version: manifest.version,
        },
        canvas: manifest.canvas,
        category: manifest.category,
        compatible_inputs: metadata.compatibleInputs,
        display_name: manifest.displayName,
        summary: metadata.summary,
        tags: metadata.tags,
        visual_traits: metadata.visualTraits,
      };
    });

    expect(builtins.length).toBeGreaterThan(20);
    expect(renderStyleAgentCatalogSnapshotSchema.safeParse({
      builtins,
      managed: [],
      schema_version: 2,
    }).success).toBe(true);
  });
});
