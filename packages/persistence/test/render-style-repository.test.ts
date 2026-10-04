import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { afterEach, describe, expect, it } from "vitest";
import {
  defaultRenderStyleIntent,
  defaultRenderStyleSpec,
  renderStyleRecordSchema,
} from "@onepix/domain";

import {
  FsRenderStyleRepository,
} from "../src/index.js";

import { seedOriginalStyleIndex } from "../../../tests/support/configuration-cleanup-source-fixtures.js";

const roots: string[] = [];
const bundle = {
  digest: "a".repeat(64),
  id: "onepix.1080x1920.editorial",
  version: "1.0.0",
};
const spec = {
  ...defaultRenderStyleSpec,
  colors: { ...defaultRenderStyleSpec.colors, accent: "#FF5A36" },
};

async function repository() {
  const root = await mkdtemp(join(tmpdir(), "onepix-render-styles-"));
  roots.push(root);
  return { root, store: new FsRenderStyleRepository(root) };
}

function record(suffix = "b".repeat(26), name = "暖阳") {
  return renderStyleRecordSchema.parse({
    base_bundle: bundle,
    bundle: {
      digest: "c".repeat(64),
      id: `onepix.1080x1920.user-${suffix}`,
      version: "1.0.0",
    },
    created_at: "2026-08-20T00:00:00.000Z",
    description: "暖色标题风格",
    display_name: name,
    intent: defaultRenderStyleIntent,
    render_style_id: `render_style_${suffix}`,
    revision: 0,
    schema_version: 2 as const,
    spec,
    updated_at: "2026-08-20T00:00:00.000Z",
  });
}

afterEach(async (context) => {
  if (context.task.result?.state === "fail") { console.log(`Retained failure fixtures: ${roots.join(", ")}`); roots.length = 0; return; }
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

describe("FsRenderStyleRepository", () => {
  it("reads exact V2 source revisions without exposing writers", async () => {
    const { root, store } = await repository();
    const value = record();
    const path = await seedOriginalStyleIndex(root, [value]);
    const original = await readFile(path);
    expect(await store.get(value.render_style_id)).toEqual(value);
    expect(await store.list()).toEqual([value]);
    expect(await readFile(path)).toEqual(original);
    for (const method of ["create", "update", "remove"]) expect(method in store).toBe(false);
  });

  it("rejects duplicate source identities and names without modifying original bytes", async () => {
    const { root, store } = await repository();
    for (const duplicate of [record(), record("e".repeat(26))]) {
      const path = await seedOriginalStyleIndex(root, [record(), duplicate]);
      const original = await readFile(path);
      await expect(store.list()).rejects.toMatchObject({ code: "RENDER_STYLE_STORAGE_UNAVAILABLE" });
      expect(await readFile(path)).toEqual(original);
    }
  });

  it("decodes V1 active heads to V2 without rewriting the original source", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-render-styles-v1-"));
    roots.push(root);
    const legacy = {
      base_bundle: bundle,
      bundle: { ...bundle, digest: "c".repeat(64), id: `onepix.1080x1920.user-${"b".repeat(26)}` },
      created_at: "2026-08-20T00:00:00.000Z",
      description: "旧样式",
      display_name: "旧暖阳",
      render_style_id: `render_style_${"b".repeat(26)}`,
      revision: 3,
      schema_version: 1,
      tokens: {
        accent: "#AABBCC",
        ink: "#112233",
        muted: "#445566",
        surface: "#F0F0F0",
        title_size_px: 88,
      },
      updated_at: "2026-08-20T00:00:03.000Z",
    } as const;
    const original = `${JSON.stringify({ styles: [legacy], version: "1.0" })}\n`;
    const path = join(root, "render-styles.json");
    await writeFile(path, original, { mode: 0o600 });
    const store = new FsRenderStyleRepository(root);

    const [migrated] = await store.list();
    expect(migrated).toMatchObject({
      intent: defaultRenderStyleIntent,
      revision: 3,
      schema_version: 2,
      spec: {
        ...defaultRenderStyleSpec,
        colors: {
          accent: legacy.tokens.accent,
          ink: legacy.tokens.ink,
          muted: legacy.tokens.muted,
          surface: legacy.tokens.surface,
        },
        typography: {
          ...defaultRenderStyleSpec.typography,
          title_size_px: 88,
        },
      },
    });
    expect(await readFile(path, "utf8")).toBe(original);


  });
});
