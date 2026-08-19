import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { afterEach, describe, expect, it } from "vitest";
import { renderStyleRecordSchema } from "@onepix/domain";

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
const tokens = {
  accent: "#FF5A36",
  ink: "#171717",
  muted: "#6B6B6B",
  surface: "#FFFFFF",
  title_size_px: 72,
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
    render_style_id: `render_style_${suffix}`,
    revision: 0,
    schema_version: 1 as const,
    tokens,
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
      schema_version: 1,
      tokens: { ...tokens, title_size_px: 80 },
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
      schema_version: 1,
      tokens: created.tokens,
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
});
