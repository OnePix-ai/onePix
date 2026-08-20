import { describe, expect, it, vi } from "vitest";

import {
  defaultRenderStyleIntent,
  defaultRenderStyleSpec,
  templateBundleRefSchema,
  type RenderStyleRecordV2,
} from "@onepix/domain";
import { RenderStyleService } from "../../src/main/render-style-service.js";

const base = {
  agentMetadata: {
    compatibleInputs: ["image"] as const,
    summary: "编辑风格",
    tags: ["editorial"],
    visualTraits: ["warm"],
  },
  canvas: { dpr: 1 as const, height: 1920, width: 1080 },
  category: "image" as const,
  digest: "a".repeat(64),
  displayName: "杂志",
  hidden: false,
  id: "onepix.1080x1920.editorial",
  parameters: {},
  version: "1.0.0",
};
const spec = defaultRenderStyleSpec;
const intent = defaultRenderStyleIntent;
const baseRef = templateBundleRefSchema.parse({
  digest: base.digest,
  id: base.id,
  version: base.version,
});

function harness() {
  const records: RenderStyleRecordV2[] = [];
  const compiler = {
    compile: vi.fn(async ({ render_style_id, revision }: {
      render_style_id: string;
      revision: number;
    }) => templateBundleRefSchema.parse({
      digest: revision === 0 ? "b".repeat(64) : "c".repeat(64),
      id: `onepix.1080x1920.user-${render_style_id.slice("render_style_".length)}`,
      version: `1.0.${revision}`,
    })),
  };
  const repository = {
    create: vi.fn(async (record: RenderStyleRecordV2) => {
      records.push(record);
      return record;
    }),
    get: vi.fn(async (id: string) => records.find(({ render_style_id }) => render_style_id === id)),
    list: vi.fn(async () => Object.freeze([...records])),
    remove: vi.fn(async (id: string, revision: number) => {
      const index = records.findIndex((record) => record.render_style_id === id && record.revision === revision);
      if (index < 0) return false;
      records.splice(index, 1);
      return true;
    }),
    update: vi.fn(async (id: string, revision: number, replacement: Record<string, unknown>) => {
      const index = records.findIndex((record) => record.render_style_id === id && record.revision === revision);
      if (index < 0) throw Object.assign(new Error(), { code: "RENDER_STYLE_CONFLICT" });
      const current = records[index]!;
      const updated = { ...current, ...replacement, revision: revision + 1 } as RenderStyleRecordV2;
      records[index] = updated;
      return updated;
    }),
  };
  const service = new RenderStyleService({
    builtins: { list: async () => [base] },
    clock: { now: () => new Date("2026-08-20T00:00:00.000Z") },
    compiler,
    nextRenderStyleId: () => `render_style_${"d".repeat(26)}`,
    styles: repository,
  });
  return { compiler, records, repository, service };
}

describe("RenderStyleService", () => {
  it("creates and lists a compiled style from an exact trusted base", async () => {
    const { compiler, repository, service } = harness();
    const created = await service.create({
      base_bundle: baseRef,
      description: "暖色",
      display_name: "暖阳",
      intent,
      spec,
    });
    expect(compiler.compile).toHaveBeenCalledBefore(repository.create);
    expect(created.revision).toBe(0);
    expect((await service.list()).managed).toEqual([created]);
  });

  it("rejects a base identity that is not in the trusted catalog", async () => {
    const { service } = harness();
    await expect(service.create({
      base_bundle: templateBundleRefSchema.parse({
        digest: "f".repeat(64),
        id: base.id,
        version: base.version,
      }),
      description: "",
      display_name: "伪造",
      intent,
      spec,
    })).rejects.toMatchObject({ code: "RENDER_STYLE_BASE_NOT_FOUND" });
  });

  it("updates to a new immutable revision and removes only the active head", async () => {
    const { compiler, service } = harness();
    const created = await service.create({
      base_bundle: baseRef,
      description: "",
      display_name: "暖阳",
      intent,
      spec,
    });
    const updated = await service.update({
      description: "更醒目",
      display_name: "暖阳",
      expected_revision: 0,
      intent: { content_focus: "visual", moods: ["warm"], use_cases: ["launch"] },
      render_style_id: created.render_style_id,
      spec: { ...spec, typography: { ...spec.typography, title_size_px: 90 } },
    });
    expect(updated.bundle.version).toBe("1.0.1");
    expect(compiler.compile).toHaveBeenLastCalledWith(expect.objectContaining({ revision: 1 }), undefined);
    await expect(service.remove({
      expected_revision: 1,
      render_style_id: updated.render_style_id,
    })).resolves.toEqual({ removed: true });
  });
});
