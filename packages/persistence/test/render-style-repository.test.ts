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
  RenderStyleRepositoryError,
} from "../src/index.js";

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

async function repository(): Promise<FsRenderStyleRepository> {
  const root = await mkdtemp(join(tmpdir(), "onepix-render-styles-"));
  roots.push(root);
  return new FsRenderStyleRepository(root);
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

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

describe("FsRenderStyleRepository", () => {
  it("creates, lists, gets, updates, and removes revision-aware records", async () => {
    const store = await repository();
    expect(await store.list()).toEqual([]);
    const created = await store.create(record());
    expect(await store.get(created.render_style_id)).toEqual(created);
    expect(await store.list()).toEqual([created]);
    const updated = await store.update(created.render_style_id, 0, {
      bundle: { ...created.bundle, digest: "d".repeat(64), version: "1.0.1" },
      description: "更新",
      display_name: "暖阳二",
      intent: { content_focus: "visual", moods: ["warm"], use_cases: ["launch"] },
      schema_version: 2,
      spec: {
        ...spec,
        typography: { ...spec.typography, title_size_px: 80 },
      },
      updated_at: "2026-08-20T00:00:01.000Z",
    });
    expect(updated.revision).toBe(1);
    expect(updated.base_bundle).toEqual(bundle);
    expect(await store.remove(updated.render_style_id, 1)).toBe(true);
    expect(await store.list()).toEqual([]);
  });

  it("rejects duplicate names and stale revisions", async () => {
    const store = await repository();
    const created = await store.create(record());
    await expect(store.create(record("e".repeat(26)))).rejects.toMatchObject({
      code: "RENDER_STYLE_NAME_CONFLICT",
    });
    await expect(store.update(created.render_style_id, 1, {
      bundle: created.bundle,
      description: created.description,
      display_name: created.display_name,
      intent: created.intent,
      schema_version: 2,
      spec: created.spec,
      updated_at: created.updated_at,
    })).rejects.toBeInstanceOf(RenderStyleRepositoryError);
  });

  it("serializes concurrent creates and keeps one unique name", async () => {
    const store = await repository();
    const outcomes = await Promise.allSettled([
      store.create(record("b".repeat(26), "同名")),
      store.create(record("e".repeat(26), "同名")),
    ]);
    expect(outcomes.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    expect(await store.list()).toHaveLength(1);
  });

  it("projects V1 active heads to V2 without rewriting until a successful update", async () => {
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

    await store.update(migrated!.render_style_id, 3, {
      bundle: migrated!.bundle,
      description: migrated!.description,
      display_name: migrated!.display_name,
      intent: migrated!.intent,
      schema_version: 2,
      spec: migrated!.spec,
      updated_at: "2026-08-20T00:00:04.000Z",
    });
    expect(JSON.parse(await readFile(path, "utf8")).styles[0]).toMatchObject({
      schema_version: 2,
      spec: migrated!.spec,
    });
  });
});
