import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

interface CatalogEntry {
  readonly availability: "mapping-required" | "ready" | "unsupported-output";
  readonly descriptor: {
    readonly provider_id: string;
    readonly supports_cancel: boolean;
    readonly workflow_id: string;
  };
}

function containsSensitiveMaterial(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsSensitiveMaterial);
  if (value === null || typeof value !== "object") return false;
  return Object.entries(value).some(([key, child]) =>
    [
      "credential_ref",
      "graph",
      "nodeInfoList",
      "remote_workflow_ref",
      "source",
    ].includes(key) || containsSensitiveMaterial(child));
}

describe("offline workflow provider smoke", () => {
  it("loads all safe descriptors without executable or secret material", async () => {
    const catalog = JSON.parse(await readFile(
      new URL("../../resources/workflows/compiled/catalog.json", import.meta.url),
      "utf8",
    )) as { entries: CatalogEntry[]; schema_version: number };
    expect(catalog.schema_version).toBe(1);
    expect(catalog.entries).toHaveLength(29);
    expect(containsSensitiveMaterial(catalog)).toBe(false);
    expect(new Set(catalog.entries.map(({ descriptor }) =>
      `${descriptor.provider_id}:${descriptor.workflow_id}`)).size).toBe(29);
  });

  it("reports the reviewed 6/21/2 availability and honest cancellation split", async () => {
    const catalog = JSON.parse(await readFile(
      new URL("../../resources/workflows/compiled/catalog.json", import.meta.url),
      "utf8",
    )) as { entries: CatalogEntry[] };
    expect(Object.fromEntries([
      "ready",
      "mapping-required",
      "unsupported-output",
    ].map((availability) => [
      availability,
      catalog.entries.filter((entry) => entry.availability === availability).length,
    ]))).toEqual({
      "mapping-required": 21,
      ready: 6,
      "unsupported-output": 2,
    });
    expect(catalog.entries.filter(({ descriptor }) =>
      descriptor.provider_id === "comfyui.local").every(({ descriptor }) =>
      descriptor.supports_cancel)).toBe(true);
    expect(catalog.entries.filter(({ descriptor }) =>
      descriptor.provider_id === "runninghub").every(({ descriptor }) =>
      !descriptor.supports_cancel)).toBe(true);
  });
});
