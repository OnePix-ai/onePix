import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  defaultRenderStyleIntent,
  defaultRenderStyleSpec,
  renderStyleRecordSchema,
  templateBundleRefSchema,
  type RenderStyleRecordV2,
} from "@onepix/domain";
import {
  CompositeTemplateBundleLoader,
  CompositeTemplateCatalog,
  ImmutableTemplateCatalog,
  ManagedRenderStyleBundleCompiler,
} from "../src/node/index.js";

const roots: string[] = [];
const packagedRoot = resolve("resources");
const styleId = `render_style_${"b".repeat(26)}` as const;
const spec = {
  colors: { ...defaultRenderStyleSpec.colors, accent: "#FF5A36" },
  composition: { density: "compact" as const, text_align: "center" as const },
  media: { corner_radius_px: 18, fit: "contain" as const, position: "top" as const },
  typography: {
    ...defaultRenderStyleSpec.typography,
    body_line_height: 1.4,
    body_size_px: 30,
    letter_spacing_em: 0.02,
    title_line_height: 1.12,
    title_size_px: 80,
    title_weight: 750,
  },
};

async function managedRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "onepix-style-resources-"));
  const canonical = await realpath(root);
  roots.push(canonical);
  return canonical;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

describe("managed render style bundles", () => {
  it("deterministically compiles safe tokens into a verified immutable bundle", async () => {
    const root = await managedRoot();
    const base = (await new ImmutableTemplateCatalog(packagedRoot).list())
      .find(({ hidden }) => !hidden)!;
    const compiler = new ManagedRenderStyleBundleCompiler(packagedRoot, root);
    const baseRef = templateBundleRefSchema.parse({
      digest: base.digest,
      id: base.id,
      version: base.version,
    });
    const first = await compiler.compile({
      base_bundle: baseRef,
      display_name: "暖阳",
      render_style_id: styleId,
      revision: 0,
      spec,
    });
    const second = await compiler.compile({
      base_bundle: baseRef,
      display_name: "暖阳",
      render_style_id: styleId,
      revision: 0,
      spec,
    });
    expect(second).toEqual(first);
    expect(first.id).toMatch(/^onepix\.[1-9][0-9]*x[1-9][0-9]*\.user-[a-z0-9]{26}$/u);
    const bundle = await new CompositeTemplateBundleLoader(packagedRoot, root)
      .load(first.id, first.version, first.digest);
    const css = bundle.files.find(({ path }) => path === "styles/variant.css")!;
    expect(new TextDecoder().decode(css.readBytes())).toContain("--accent: #FF5A36");
    expect(new TextDecoder().decode(css.readBytes())).toContain("--title-size: 80px");
    expect(new TextDecoder().decode(css.readBytes())).toContain("font-weight: 750");
    expect(new TextDecoder().decode(css.readBytes())).toContain("line-height: 1.12");
    expect(new TextDecoder().decode(css.readBytes())).toContain("object-fit: contain");
    expect(new TextDecoder().decode(css.readBytes())).toContain("object-position: top");
    expect(new TextDecoder().decode(css.readBytes())).toContain("border-radius: 18px");
    expect(new TextDecoder().decode(css.readBytes())).not.toContain("url(");
  }, 15_000);

  it("keeps earlier revisions loadable while cataloging only active records", async () => {
    const root = await managedRoot();
    const base = (await new ImmutableTemplateCatalog(packagedRoot).list())
      .find(({ hidden }) => !hidden)!;
    const compiler = new ManagedRenderStyleBundleCompiler(packagedRoot, root);
    const baseRef = templateBundleRefSchema.parse({
      digest: base.digest,
      id: base.id,
      version: base.version,
    });
    const first = await compiler.compile({
      base_bundle: baseRef,
      display_name: "暖阳",
      render_style_id: styleId,
      revision: 0,
      spec,
    });
    const second = await compiler.compile({
      base_bundle: baseRef,
      display_name: "暖阳二",
      render_style_id: styleId,
      revision: 1,
      spec: {
        ...spec,
        typography: { ...spec.typography, title_size_px: 90 },
      },
    });
    const record = renderStyleRecordSchema.parse({
      base_bundle: baseRef,
      bundle: second,
      created_at: "2026-08-20T00:00:00.000Z",
      description: "",
      display_name: "暖阳二",
      intent: defaultRenderStyleIntent,
      render_style_id: styleId,
      revision: 1,
      schema_version: 2,
      spec: {
        ...spec,
        typography: { ...spec.typography, title_size_px: 90 },
      },
      updated_at: "2026-08-20T00:00:01.000Z",
    }) as RenderStyleRecordV2;
    const loader = new CompositeTemplateBundleLoader(packagedRoot, root);
    await expect(loader.load(first.id, first.version, first.digest)).resolves.toBeDefined();
    const catalog = new CompositeTemplateCatalog(packagedRoot, root, {
      list: async () => [record],
    });
    const listed = await catalog.list();
    expect(listed.filter(({ id }) => id === second.id)).toHaveLength(1);
    expect(listed.some(({ digest }) => digest === first.digest)).toBe(false);
  }, 15_000);
});
