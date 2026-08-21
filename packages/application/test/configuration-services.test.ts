import { describe, expect, it, vi } from "vitest";

import {
  defaultRenderStyleIntent,
  defaultRenderStyleSpec,
  templateBundleRefSchema,
  type RenderStyleRecordV2,
} from "@onepix/domain";
import {
  RenderStyleService,
  type RenderStyleRepositoryPort,
} from "../src/index.js";

const timestamp = "2026-08-20T00:00:00.000Z";
const renderStyleId = `render_style_${"c".repeat(26)}`;
const base = Object.freeze({
  agentMetadata: {
    compatibleInputs: ["image"] as const,
    summary: "Editorial style",
    tags: ["editorial"] as const,
    visualTraits: ["warm"] as const,
  },
  caller_owned: "retained",
  canvas: { dpr: 1 as const, height: 1920, width: 1080 },
  category: "image" as const,
  digest: "a".repeat(64),
  displayName: "Editorial",
  hidden: false,
  id: "onepix.1080x1920.editorial",
  parameters: {},
  version: "1.0.0",
});
const baseBundle = templateBundleRefSchema.parse({
  digest: base.digest,
  id: base.id,
  version: base.version,
});
const spec = defaultRenderStyleSpec;
const intent = defaultRenderStyleIntent;

function renderStyleHarness() {
  const records: RenderStyleRecordV2[] = [];
  const compiler = vi.fn(async ({ revision }: { readonly revision: number }) =>
    templateBundleRefSchema.parse({
      digest: revision === 0 ? "d".repeat(64) : "e".repeat(64),
      id: `onepix.1080x1920.user-${"c".repeat(26)}`,
      version: `1.0.${revision}`,
    })
  );
  const styles: RenderStyleRepositoryPort = {
    create: vi.fn(async (record) => {
      records.push(record);
      return record;
    }),
    async get(id) {
      return records.find((record) => record.render_style_id === id);
    },
    async list() {
      return Object.freeze([...records]);
    },
    async remove(id, revision) {
      const index = records.findIndex((record) =>
        record.render_style_id === id && record.revision === revision
      );
      if (index < 0) return false;
      records.splice(index, 1);
      return true;
    },
    async update(id, revision, replacement) {
      const index = records.findIndex((record) =>
        record.render_style_id === id && record.revision === revision
      );
      if (index < 0) {
        throw Object.assign(new Error(), { code: "RENDER_STYLE_CONFLICT" });
      }
      const updated = {
        ...records[index]!,
        ...replacement,
        revision: revision + 1,
      };
      records[index] = updated;
      return updated;
    },
  };
  return {
    compiler,
    records,
    service: new RenderStyleService({
      builtins: { async list() { return [base]; } },
      clock: { now: () => new Date(timestamp) },
      compiler: { compile: compiler },
      nextRenderStyleId: () => renderStyleId,
      styles,
    }),
    styles,
  };
}

const createInput = Object.freeze({
  base_bundle: baseBundle,
  description: "Warm",
  display_name: "Sun",
  intent,
  spec,
});

describe("process-neutral RenderStyleService", () => {
  it("retains the caller's complete builtin type and compiles a V2 managed style", async () => {
    const { compiler, service, styles } = renderStyleHarness();
    expect((await service.list()).builtins[0]?.caller_owned).toBe("retained");
    const created = await service.create(createInput);
    expect(created).toMatchObject({
      intent,
      render_style_id: renderStyleId,
      revision: 0,
      schema_version: 2,
      spec,
    });
    expect(compiler).toHaveBeenCalledBefore(vi.mocked(styles.create));
    expect(compiler).toHaveBeenCalledWith(expect.objectContaining({
      base_bundle: baseBundle,
      render_style_id: renderStyleId,
      spec,
    }), undefined);
  });

  it("rejects a forged base identity", async () => {
    const { service } = renderStyleHarness();
    await expect(service.create({
      ...createInput,
      base_bundle: templateBundleRefSchema.parse({
        digest: "f".repeat(64),
        id: base.id,
        version: base.version,
      }),
    })).rejects.toMatchObject({ code: "RENDER_STYLE_BASE_NOT_FOUND" });
  });

  it("updates spec and intent into a new immutable revision then removes the active head", async () => {
    const { compiler, service } = renderStyleHarness();
    const created = await service.create(createInput);
    const updated = await service.update({
      description: "Brighter",
      display_name: "Sun",
      expected_revision: 0,
      intent: { content_focus: "visual", moods: ["warm"], use_cases: ["launch"] },
      render_style_id: created.render_style_id,
      spec: { ...spec, typography: { ...spec.typography, title_size_px: 90 } },
    });
    expect(updated.bundle.version).toBe("1.0.1");
    expect(updated.intent.content_focus).toBe("visual");
    expect(updated.spec.typography.title_size_px).toBe(90);
    expect(compiler).toHaveBeenLastCalledWith(expect.objectContaining({
      revision: 1,
    }), undefined);
    await expect(service.remove({
      expected_revision: 1,
      render_style_id: updated.render_style_id,
    })).resolves.toEqual({ removed: true });
  });

  it.each(["create", "update", "remove"] as const)(
    "returns a committed %s receipt when cancellation arrives during persistence",
    async (operation) => {
      const controller = new AbortController();
      const current: RenderStyleRecordV2 = {
        ...createInput,
        bundle: templateBundleRefSchema.parse({
          digest: "d".repeat(64),
          id: `onepix.1080x1920.user-${"c".repeat(26)}`,
          version: "1.0.0",
        }),
        created_at: timestamp,
        render_style_id: renderStyleId,
        revision: 0,
        schema_version: 2,
        updated_at: timestamp,
      };
      const styles: RenderStyleRepositoryPort = {
        async create(record) {
          controller.abort();
          return record;
        },
        async get(id) {
          return id === renderStyleId ? current : undefined;
        },
        async list() {
          return [current];
        },
        async remove() {
          controller.abort();
          return true;
        },
        async update(_id, _revision, replacement) {
          controller.abort();
          return { ...current, ...replacement, revision: 1 };
        },
      };
      const service = new RenderStyleService({
        builtins: { async list() { return [base]; } },
        clock: { now: () => new Date(timestamp) },
        compiler: {
          async compile({ revision }) {
            return templateBundleRefSchema.parse({
              digest: revision === 0 ? "d".repeat(64) : "e".repeat(64),
              id: `onepix.1080x1920.user-${"c".repeat(26)}`,
              version: `1.0.${revision}`,
            });
          },
        },
        nextRenderStyleId: () => renderStyleId,
        styles,
      });
      const result = operation === "create"
        ? service.create(createInput, controller.signal)
        : operation === "update"
        ? service.update({
          description: "Updated",
          display_name: "Updated",
          expected_revision: 0,
          intent,
          render_style_id: renderStyleId,
          spec,
        }, controller.signal)
        : service.remove({
          expected_revision: 0,
          render_style_id: renderStyleId,
        }, controller.signal);
      if (operation === "create") {
        await expect(result).resolves.toMatchObject({ revision: 0 });
      } else if (operation === "update") {
        await expect(result).resolves.toMatchObject({ revision: 1 });
      } else {
        await expect(result).resolves.toEqual({ removed: true });
      }
      expect(controller.signal.aborted).toBe(true);
    },
  );
});
