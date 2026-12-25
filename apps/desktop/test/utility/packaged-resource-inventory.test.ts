import { createHash, randomUUID } from "node:crypto";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, it as originalIt, vi } from "vitest";
import { installCleanupNativeEvidence, runCleanupOwnerOperation } from "../../../../tests/support/configuration-cleanup-native-evidence.js";
import { unwrapResource } from "@onepix/application";
import { KnowledgeResourceOwner, knowledgeResourceBodySchema, skillResourceBodySchema, describeResource } from "@onepix/library-management";
import { FileResourceAttachmentStore, FileResourceCatalog, FileResourceIntentAdmissionStore, FileResourceOwnerRepository, FileKnowledgeProjectionStore } from "@onepix/persistence";
import { type ResourceCatalogCursor, type ResourceIdentity } from "@onepix/domain";
import { loadCompiledAgentSkills } from "../../../../packages/node-engine/src/internal/utility/agent/compiled-skills.js";
import { loadPackagedCreationResources } from "../../../../packages/node-engine/src/internal/utility/resources/packaged-inventory.js";
import { canonicalAgentJson } from "../../../../packages/persistence/src/agent-record-file.js";
import { loadPackagedKnowledgeSources, loadPackagedResourceExamples, prepareStyleScene, StyleFontLoader } from "@onepix/resources/node";
import { styleProfileBodySchema, styleSourceBodySchema, styleAssetDependencies, materializeStyleSource } from "@onepix/domain";

let fixtureRoot: string | undefined;
function it(name: string, body: () => Promise<void>): void {
  originalIt(name, async () => {
    let signal: AbortSignal | undefined;
    const evidence = await installCleanupNativeEvidence("retired-packaged-inventory", {
      wrapPort: port => ({
        async acquire(request) {
          signal?.throwIfAborted();
          const guard = await port.acquire(request);
          if (signal?.aborted) {
            await guard.close();
            signal.throwIfAborted();
          }
          return {
            async write(request, prepared) {
              signal?.throwIfAborted();
              return guard.write(request, identity => {
                signal?.throwIfAborted();
                prepared?.(identity);
              });
            },
            async delete(request) {
              signal?.throwIfAborted();
              return guard.delete(request);
            },
            async quarantine(name) {
              signal?.throwIfAborted();
              return guard.quarantine(name);
            },
            close: () => guard.close(),
          };
        },
      }),
    });
    fixtureRoot = evidence.path;
    await runCleanupOwnerOperation(evidence, async originalSignal => {
      signal = originalSignal;
      await body();
    }, { deadline_ms: 120_000, shutdown: () => { fixtureRoot = undefined; } });
  }, 240_000);
}
const scope = { kind: "global" } as const;
const access = { actor: "agent", task_scope: scope, allow_global: true, allow_global_write: true } as const;
const hash = (value: unknown) => createHash("sha256").update(canonicalAgentJson(value)).digest("hex");
const fields = { name: "自定义资源", summary: "当前工作", applicability: { stages: [], tags: [], languages: [], condition: "" } };
const context = (id: string) => ({ ...access, operation_id: `resource_operation_${id}`, timestamp: "2026-09-08T01:00:00Z" });
async function setup() {
  if (!fixtureRoot) throw Error("An original observed fixture is required");
  const root = join(fixtureRoot, `store-${randomUUID()}`);
  await mkdir(root);
  const inventory = await loadPackagedCreationResources({ root, resourcesRoot: resolve("resources") });
  const repository = new FileResourceOwnerRepository({ root, kind: "knowledge", body: knowledgeResourceBodySchema, ...inventory.repositoryOptions("knowledge", knowledgeResourceBodySchema) });
  const knowledge = new KnowledgeResourceOwner({ repository, admissions: new FileResourceIntentAdmissionStore({ root, kind: "knowledge", body: knowledgeResourceBodySchema, isSystemId: inventory.isSystemId }), isSystemId: inventory.isSystemId, digests: { digest: async value => hash(value) }, files: inventory.files, projections: new FileKnowledgeProjectionStore({ root, files: inventory.files }) });
  const catalog = new FileResourceCatalog({ root, system: () => inventory.headers(), describe: describeResource });
  return { root, inventory, repository, knowledge, catalog };
}

async function assertJoinedPublications(target?: ResourceIdentity, controller?: AbortController) {
  if (!fixtureRoot) throw Error("An original observed fixture is required");
  const root = join(fixtureRoot, `joined-${randomUUID()}`);
  await mkdir(root);
  let releaseFirst!: () => void, releaseSecond!: () => void, firstEntered!: () => void, firstFailed!: () => void;
  const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });
  const secondGate = new Promise<void>(resolve => { releaseSecond = resolve; });
  const entered = new Promise<void>(resolve => { firstEntered = resolve; });
  const failed = new Promise<void>(resolve => { firstFailed = resolve; });
  const original = FileResourceAttachmentStore.prototype.put;
  const failure = Error("actual packaged publication failed");
  let started = 0, active = 0, sealed = 0, settled = false;
  const spy = vi.spyOn(FileResourceAttachmentStore.prototype, "put").mockImplementation(async function (this: FileResourceAttachmentStore, ...args) {
    if (target && (args[1].kind !== target.kind || args[1].id !== target.id)) return original.apply(this, args);
    const index = started++; active++;
    if (index === 0) firstEntered();
    try {
      if (target && index === 1) expect(JSON.parse(new TextDecoder().decode(args[2].bytes))).toMatchObject({ schema_version: 1, original_skill: { id: target.id }, example_inventory_digest: expect.stringMatching(/^[a-f0-9]{64}$/) });
      await (index === 0 ? firstGate : secondGate);
      const result = await original.apply(this, args);
      unwrapResource(result); sealed++;
      if (index === 0) {
        if (!controller) throw failure;
        controller.abort(failure);
      }
      return result;
    } finally { active--; if (index === 0) firstFailed(); }
  });
  const pending = loadPackagedCreationResources({ root, resourcesRoot: resolve("resources"), ...(controller ? { signal: controller.signal } : {}) });
  const outcome = pending.then(value => { settled = true; return { value }; }, error => { settled = true; return { error }; });
  try {
    await entered; await new Promise<void>(resolve => setImmediate(resolve));
    expect(started).toBe(2);
    releaseFirst(); await failed; await new Promise<void>(resolve => setImmediate(resolve));
    expect(settled).toBe(false); expect(active).toBe(1); expect(started).toBe(2);
  } finally {
    releaseFirst(); releaseSecond();
    const result = await outcome;
    spy.mockRestore();
    expect(result).toHaveProperty("error", failure); expect(active).toBe(0); expect(sealed).toBe(started); expect(started).toBeLessThanOrEqual(2);
  }
}
it("joins both in-flight attachment publications before rejecting a packaged document", () => assertJoinedPublications());
it("joins the admitted attachment pair and starts no further publications after cancellation", () => assertJoinedPublications(undefined, new AbortController()));
it("joins skill content and provenance before rejecting without publishing later batches", async () => {
  const shipped = await loadCompiledAgentSkills(resolve("resources"));
  const bundle = shipped.bundles.find(bundle => bundle.files.filter(file => file.path !== "SKILL.md").length === 1 && bundle.manifest.dependencies.skills.length === 0);
  if (!bundle) throw Error("An actual packaged skill with content is required");
  await assertJoinedPublications({ kind: "skill", id: bundle.manifest.id, scope });
});

it("loads the actual packaged source inventory with stable exact identities and honest readiness", async () => {
  const { root, inventory } = await setup(); const headers = await inventory.headers();
  const knowledge = await loadPackagedKnowledgeSources(resolve("resources"));
  const knowledgeIds = knowledge.flatMap(({ body }) => [body.collection_id, ...body.documents.map(document => document.document_id)]);
  expect(headers.filter(item => item.metadata.ref.kind === "knowledge").map(item => item.metadata.ref.id).sort()).toEqual(knowledgeIds.sort());
  expect(headers.filter(item => item.metadata.ref.kind === "skill")).toHaveLength(22);
  expect(headers.some(item => item.metadata.ref.kind === "skill" && item.metadata.ref.id === "ffmpeg")).toBe(true);
  expect(headers.filter(item => item.metadata.ref.kind === "style" && item.metadata.style_type === "preset")).toHaveLength(37);
  expect(headers.filter(item => item.metadata.style_type === "layout")).toHaveLength(37);
  expect(headers.filter(item => item.metadata.style_type === "brand")).toHaveLength(37);
  expect(headers.filter(item => item.metadata.style_type === "art")).toHaveLength(3);
  expect(headers.filter(item => item.metadata.style_type === "camera")).toHaveLength(3);
  expect(headers.every(item => ["knowledge", "skill", "style"].includes(item.metadata.ref.kind))).toBe(true);
  const shipped = await loadCompiledAgentSkills(resolve("resources"));
  expect(headers.filter(item => item.metadata.ref.kind === "skill").map(item => item.metadata.ref.id).sort()).toEqual(shipped.bundles.map(bundle => bundle.manifest.id).sort());
  for (const bundle of shipped.bundles) {
    const ref = headers.find(item => item.metadata.ref.kind === "skill" && item.metadata.ref.id === bundle.manifest.id)!.metadata.ref;
    const body = skillResourceBodySchema.parse((await inventory.read(ref))!.content.body);
    expect(body.markdown).toBe(bundle.files.find(file => file.path === "SKILL.md")!.content);
    expect(body.examples.length).toBeGreaterThan(0);
    for (const original of bundle.files.filter(file => file.path !== "SKILL.md")) {
      const file = body.files.find(file => file.path === original.path)!;
      const pages: Uint8Array[] = []; let offset = 0;
      do {
        const page = unwrapResource(await inventory.files.readRange(access, file.ref, { offset, limit: 65_536 }))!;
        pages.push(page.bytes); if (page.next_offset === undefined) break; offset = page.next_offset;
      } while (true);
      const actual = Buffer.concat(pages);
      expect(createHash("sha256").update(actual).digest("hex")).toBe(original.digest);
      expect(actual.equals(original.encoding === "utf8" ? Buffer.from(original.content) : Buffer.from(original.content, "base64"))).toBe(true);
    }
  }
  expect(new Set(headers.map(item => `${item.metadata.ref.kind}:${item.metadata.ref.id}`)).size).toBe(headers.length);
  for (const header of headers) {
    expect(header.metadata.origin).toBe("system"); expect(header.metadata.ref.scope).toEqual(scope);
    expect(header.state.status.effective_ref).toBeNull();
    expect(header.state.status.validation.state).toBe("unverified");
    expect(header.state.status.projection.manifest_ref).toBeUndefined();
  }
  const again = await loadPackagedCreationResources({ root, resourcesRoot: resolve("resources") });
  expect(await again.headers()).toEqual(headers);
  const first = headers[0]!; const mutable = await inventory.read(first.metadata.ref);
  expect(mutable).toBeDefined(); mutable!.content.metadata.name = "篡改临时返回值";
  expect((await inventory.read(first.metadata.ref))!.content.metadata.name).toBe(first.metadata.name);
});

it("keeps other packaged skill refs when a skill's examples change", async () => {
  const { root, inventory } = await setup();
  const resourcesRoot = resolve("resources");
  const editedRoot = join(root, "edited-resources");
  await mkdir(editedRoot);
  const { body } = await loadPackagedResourceExamples(resourcesRoot);
  body.skills.ffmpeg![0]!.input += " Check one more FFmpeg command.";
  await Promise.all([
    cp(join(resourcesRoot, "knowledge"), join(editedRoot, "knowledge"), { recursive: true }),
    cp(join(resourcesRoot, "compiled-skills"), join(editedRoot, "compiled-skills"), { recursive: true }),
    writeFile(join(editedRoot, "agent-resource-examples.v1.json"), `${JSON.stringify(body, null, 2)}\n`),
  ]);
  const edited = await loadPackagedCreationResources({ root, resourcesRoot: editedRoot });
  const skillRefs = async (source: typeof inventory) => (await source.headers())
    .map(({ metadata }) => metadata.ref).filter(ref => ref.kind === "skill");
  const before = await skillRefs(inventory), after = await skillRefs(edited);
  // The long-episode and native-audio guidance changed this source independently of FFmpeg examples.
  const shortDrama = before.find(ref => ref.id === "short-drama")!;
  const skill = skillResourceBodySchema.parse((await inventory.read(shortDrama))!.content.body);
  expect(skill.markdown).toBe(await readFile(join(resourcesRoot, "skills", "short-drama", "SKILL.md"), "utf8"));
  expect(skill.resource_dependencies).toEqual([]);
  expect(shortDrama.digest).toBe("c68c24b03b96801c2f5c3f9086777cb18ceeb5387639be65c38ed758c2e09cac");
  expect(after.filter(ref => ref.id !== "ffmpeg")).toEqual(before.filter(ref => ref.id !== "ffmpeg"));
  expect(after.find(ref => ref.id === "ffmpeg")).not.toEqual(before.find(ref => ref.id === "ffmpeg"));
});

it("keeps packaged knowledge readable and cloneable without permitting builtin writes or shadow IDs", async () => {
  const { inventory, repository, knowledge } = await setup();
  const rows = await inventory.headers();
  const document = rows.find(item => item.metadata.ref.kind === "knowledge" && item.metadata.ref.id === "brief.outcome")!;
  const identity = { id: document.metadata.ref.id, kind: "knowledge", scope } as const;
  const current = unwrapResource(await repository.get(access, identity))!;
  expect(current.content.body.subtype).toBe("document");
  if (current.content.body.subtype !== "document") throw new Error("expected actual packaged document");
  const section = current.content.body.sections[0]!;
  const full = unwrapResource(await knowledge.readSection(access, document.metadata.ref, section.id, { offset: 0, limit: 65_536 }));
  expect(full.text).toContain("第一次手冲咖啡"); expect(full.next_offset).toBeUndefined();
  expect(current.content.body.source.usage).toEqual({ state: "unknown" });
  expect(current.content.body.evidence.authority.level).toBe("unassessed");
  expect(unwrapResource(await repository.history(access, identity, { limit: 64 })).items).toEqual([document.metadata.ref]);
  expect(await inventory.files.put(access, identity, { media_type: "text/plain", bytes: new TextEncoder().encode("修改内置内容") })).toMatchObject({ status: "error", error: { code: "protected_resource" } });
  expect(await knowledge.mutate(context("overwrite"), { schema_version: 1, action: "update", identity, expected_revision: 0, fields, body: current.content.body, reason: "禁止修改包内置源" })).toMatchObject({ status: "error", error: { code: "protected_resource" } });
  const cloneIdentity = { ...identity, id: "knowledge.custom-copy" };
  unwrapResource(await knowledge.mutate(context("clone"), { schema_version: 1, action: "clone", identity: cloneIdentity, source: document.metadata.ref, reason: "作为可编辑的研究资料副本" }));
  const clone = unwrapResource(await repository.get(access, cloneIdentity))!;
  expect(clone.content.metadata.derived_from).toEqual(document.metadata.ref);
  if (clone.content.body.subtype !== "document") throw new Error("expected cloned document");
  expect(clone.content.body.sections[0]!.content.owner).toEqual(cloneIdentity);
  expect(clone.content.body.sections[0]!.content.digest).toBe(section.content.digest);
  expect(unwrapResource(await knowledge.readSection(access, clone.content.metadata.ref, section.id, { offset: 0, limit: 65_536 })).text).toBe(full.text);
  const foreign = { actor: "agent", task_scope: { kind: "project", project_id: `project_${"x".repeat(26)}` }, allow_global: false } as const;
  expect(await repository.get(foreign, identity)).toMatchObject({ status: "error", error: { code: "scope_denied" } });
});

it("pages one combined inventory and invalidates continuation on builtin state or custom changes", async () => {
  const { root, inventory, knowledge, catalog } = await setup();
  const query = { scope, kinds: [], query: "", lifecycle: "all", defaults_only: false, limit: 7 } as const;
  const headers = await inventory.headers();
  const expectedIds = headers.map(({ metadata: { ref } }) => `${ref.kind}:${ref.id}`).sort();
  const first = unwrapResource(await catalog.list(access, { ...query, kinds: [] }));
  expect(first.total_count).toBe(expectedIds.length); expect(first.items).toHaveLength(7);
  expect(first.system_inventory_digest).toMatch(/^[a-f0-9]{64}$/);
  const ids: string[] = []; let cursor: ResourceCatalogCursor | undefined;
  do {
    const page = unwrapResource(await catalog.list(access, { ...query, kinds: [], ...(cursor ? { cursor } : {}) }));
    ids.push(...page.items.map(item => `${item.ref.kind}:${item.ref.id}`)); cursor = page.next_cursor;
  } while (cursor);
  expect(ids.sort()).toEqual(expectedIds);
  headers[0] = { ...headers[0]!, state: { ...headers[0]!.state, state_revision: headers[0]!.state.state_revision + 1 } };
  const changed = new FileResourceCatalog({ root, system: async () => headers, describe: describeResource });
  expect(await changed.list(access, { ...query, kinds: [], cursor: first.next_cursor! })).toMatchObject({ status: "error", error: { code: "cursor_invalid" } });
  const before = unwrapResource(await catalog.changes(access, { scope, after_revision: 0, limit: 64 }));
  const after = unwrapResource(await changed.changes(access, { scope, after_revision: 0, limit: 64 }));
  expect(after.catalog_revision).toBe(before.catalog_revision); expect(after.items).toEqual([]); expect(after.system_inventory_digest).not.toBe(before.system_inventory_digest);
  unwrapResource(await knowledge.mutate(context("custom"), { schema_version: 1, action: "create", identity: { kind: "knowledge", id: "knowledge.custom", scope }, fields, body: { schema_version: 1, subtype: "collection", description: "自定义" }, reason: "增加实际自定义资料" }));
  expect(await catalog.list(access, { ...query, kinds: [], cursor: first.next_cursor! })).toMatchObject({ status: "error", error: { code: "cursor_invalid" } });
  expect(unwrapResource(await catalog.list(access, { ...query, kinds: [] })).total_count).toBe(first.total_count + 1);
});

it("computes protected action restrictions without treating readable sources as enabled", async () => {
  const { catalog, inventory } = await setup();
  const page = unwrapResource(await catalog.list(access, { scope, kinds: ["skill"], query: "", lifecycle: "live", defaults_only: false, limit: 64 }));
  for (const item of page.items) {
    expect(item.system_protected).toBe(true); expect(item.allowed_operations).toContain("read"); expect(item.allowed_operations).toContain("clone");
    expect(item.allowed_operations).not.toContain("update"); expect(item.allowed_operations).not.toContain("set_enabled");
    expect(item.allowed_operations).not.toContain("set_default");
    expect(item.restrictions.find(rule => rule.operation === "update")?.code).toBe("protected_resource");
  }
  const styles = (await inventory.headers()).filter(item => item.metadata.ref.kind === "style");
  for (const style of styles) {
    const actual = await inventory.read(style.metadata.ref);
    const body = actual!.content.body as Record<string, unknown>;
    expect(body).not.toHaveProperty("template"); expect(body).not.toHaveProperty("canvas");
    expect(body).not.toHaveProperty("visual_strategy");
  }
});

it("rejects duplicated system headers and custom shadow identities while retaining original custom content", async () => {
  const { root, inventory } = await setup(), headers = await inventory.headers();
  const query = { scope, kinds: [], query: "", lifecycle: "all", defaults_only: false, limit: 64 } as const;
  const duplicate = new FileResourceCatalog({ root, system: async () => [...headers, headers[0]!], describe: describeResource });
  expect(await duplicate.list(access, { ...query, kinds: [] })).toMatchObject({ status: "error", error: { code: "validation_failed" } });
  const unprotectedRepository = new FileResourceOwnerRepository({ root, kind: "knowledge", body: knowledgeResourceBodySchema, isSystemId: () => false });
  const unprotectedOwner = new KnowledgeResourceOwner({ repository: unprotectedRepository, admissions: new FileResourceIntentAdmissionStore({ root, kind: "knowledge", body: knowledgeResourceBodySchema, isSystemId: () => false }), isSystemId: () => false, digests: { digest: async value => hash(value) }, files: inventory.files, projections: new FileKnowledgeProjectionStore({ root, files: inventory.files }) });
  const original = unwrapResource(await unprotectedOwner.mutate(context("preexisting-custom"), { schema_version: 1, action: "create", identity: { id: "creative-briefing", kind: "knowledge", scope }, fields, body: { schema_version: 1, subtype: "collection", description: "Preserve this preexisting user source" }, reason: "Preexisting custom source before system registration" }));
  const catalog = new FileResourceCatalog({ root, system: () => inventory.headers(), describe: describeResource });
  expect(await catalog.list(access, { ...query, kinds: [] })).toMatchObject({ status: "error", error: { code: "protected_resource" } });
  expect(await unprotectedRepository.readRevision(access, original.receipt.resource_ref!)).toMatchObject({ status: "ok", value: { body: { description: "Preserve this preexisting user source" } } });
});

it("uses explicit identity protection instead of inferring it from author provenance", async () => {
  const { inventory } = await setup(), header = (await inventory.headers())[0]!;
  const custom = { ...header, defaults: [] };
  const editable = describeResource(custom, access, { system_protected: false });
  expect(editable.allowed_operations).toContain("update");
  const protectedUser = describeResource({ ...custom, metadata: { ...custom.metadata, origin: "user" } }, access, { system_protected: true });
  expect(protectedUser.allowed_operations).not.toContain("update");
  expect(protectedUser.restrictions.find(item => item.operation === "update")?.code).toBe("protected_resource");
});

it("registers a visible neutral semantic style with exact system identity and no template media strategy", async () => {
  const f = await setup(), headers = await f.inventory.headers();
  const header = headers.find(item => item.metadata.ref.kind === "style" && item.metadata.ref.id === "onepix-neutral");
  expect(header).toBeDefined(); expect(header?.metadata.origin).toBe("system");
  const source = await f.inventory.read(header!.metadata.ref);
  expect(source?.content.body).toMatchObject({ schema_version: 2, style_type: "preset", spec: { art: null, camera: null } });
  expect(f.inventory.isSystemId("style", "onepix-neutral")).toBe(true);
  expect(source?.state.status.effective_ref).toBeNull();
});

it("ships clean short-drama presets and the same adaptive system fallback for both orientations", async () => {
  const { inventory } = await setup(), headers = await inventory.headers();
  const fonts = new StyleFontLoader({ packagedRoot: resolve("resources"), files: inventory.files });
  const media = { schema_version: 1 as const, id: `art_${"s".repeat(26)}`, task_id: "task_short_drama_style", kind: "video" as const, digest: "a".repeat(64) };
  for (const id of ["onepix.short-drama.portrait", "onepix.short-drama.landscape", "onepix-neutral"]) {
    const header = headers.find(item => item.metadata.ref.id === id);
    expect(header, id).toBeDefined();
    const source = (await inventory.read(header!.metadata.ref))!.content, body = styleSourceBodySchema.parse(source.body);
    const components = await Promise.all(styleAssetDependencies(body).map(async ref => (await inventory.read(ref))!.content));
    for (const output of [{ width: 720, height: 1280 }, { width: 1280, height: 720 }]) {
      const input = { schema_version: 1, task_id: media.task_id, shot_id: "dialogue", output, media, title: null, caption: "你终于来了。", layout: { kind: "short-drama" }, style_sources: components };
      const prepared = await prepareStyleScene(access, { metadata: source.metadata, body }, input, fonts);
      expect(prepared.layers, id).toEqual([{ kind: "media" }, { kind: "text", role: "caption" }]);
      expect(prepared.media.rect).toEqual({ x: 0, y: 0, ...output });
      const caption = prepared.text_planes[0]!;
      const css = new TextDecoder().decode(caption.files.find(file => file.record.path === "styles/text.css")!.bytes);
      expect(css).toContain("color:#FFFFFF");
      expect(css).toContain("background:transparent");
      expect(css).toContain("-webkit-text-stroke:3px #000000");
      expect(css).toContain("paint-order:stroke fill");
      expect(css).toContain("height:auto");
      expect(css).toContain("text-align:center");
      expect(caption.max_lines).toBe(2);
      const automatic = await prepareStyleScene(access, { metadata: source.metadata, body }, { ...input, title: "不应常驻的标题", layout: { kind: "automatic" } }, fonts);
      expect(automatic.layers, id).toEqual([{ kind: "media" }, { kind: "text", role: "caption" }]);
      const originalCss = new TextDecoder().decode(automatic.text_planes[0]!.files.find(file => file.record.path === "styles/text.css")!.bytes);
      expect(originalCss).toContain("background:#171717");
      expect(originalCss).not.toContain("-webkit-text-stroke");
    }
  }
});

it("renders the shipped film and wellness profiles with their authored colors and typography", async () => {
  const { inventory } = await setup();
  const headers = await inventory.headers();
  const fonts = new StyleFontLoader({ packagedRoot: resolve("resources"), files: inventory.files });
  const compiled: Awaited<ReturnType<typeof prepareStyleScene>>[] = [];
  for (const id of ["onepix.1920x1080.image-film", "onepix.1080x1920.image-healing"]) {
    const ref = headers.find(item => item.metadata.ref.id === id)!.metadata.ref;
    const source = (await inventory.read(ref))!.content;
    compiled.push(await prepareStyleScene(access, { metadata: source.metadata, body: styleSourceBodySchema.parse(source.body) }, {
      schema_version: 1, task_id: `task_${"s".repeat(26)}`, shot_id: "preview",
      style_sources: await Promise.all(styleAssetDependencies(styleSourceBodySchema.parse(source.body)).map(async ref => (await inventory.read(ref))!.content)),
      output: { width: 1080, height: 1920 },
      media: { schema_version: 1, id: `art_${"s".repeat(26)}`, task_id: `task_${"s".repeat(26)}`, kind: "image", digest: "a".repeat(64) },
      title: "山河 · 一素", caption: "光影之间，看见故事。", layout: { kind: "automatic" },
    }, fonts));
  }
  const css = (index: number, role: "title" | "caption") => new TextDecoder().decode(compiled[index]!.text_planes.find(plane => plane.role === role)!.files.find(file => file.record.path === "styles/text.css")!.bytes);
  expect(compiled[0]!.background).toBe("#111716");
  expect(css(0, "title")).toContain("color:#F8F9F7");
  expect(css(0, "title")).toContain("font-size:68px");
  expect(compiled[1]!.background).toBe("#F7F8F5");
  expect(css(1, "title")).toContain("text-align:center");
  expect(css(1, "title")).toContain("font-size:70px");
  expect(css(0, "title")).not.toBe(css(1, "title"));
});

it("keeps the original named style source readable when its corrected current profile is selected", async () => {
  const { inventory } = await setup();
  const oldRef = { id: "onepix.1920x1080.image-film", kind: "style", scope, revision: 0,
    digest: "cb0becf697670c2cf93c3946c6d118ec5026ef930025992a396f2cbc4310bcc3" } as const;
  const current = (await inventory.headers()).find(item => item.metadata.ref.id === oldRef.id)!;
  expect(current.metadata.ref.revision).toBe(3);
  expect(current.metadata.ref.digest).not.toBe(oldRef.digest);
  const original = await inventory.read(oldRef);
  expect(original?.content.metadata.ref).toEqual(oldRef);
  expect(styleProfileBodySchema.parse(original?.content.body).rules.colors.surface).toBe("#FFFFFF");
  expect(original?.state.status.effective_ref).toBeNull();
  expect(await inventory.read({ ...oldRef, digest: "f".repeat(64) })).toBeUndefined();
});

it("compiles every named packaged style to a usable and visually distinct scene", async () => {
  const { inventory } = await setup();
  const headers = (await inventory.headers()).filter(item => item.metadata.ref.kind === "style" && item.metadata.style_type === "preset" && item.metadata.ref.id !== "onepix-neutral");
  const fonts = new StyleFontLoader({ packagedRoot: resolve("resources"), files: inventory.files });
  const signatures = new Set<string>();
  for (const header of headers) {
    const source = (await inventory.read(header.metadata.ref))!.content;
    const prepared = await prepareStyleScene(access, { metadata: source.metadata, body: styleSourceBodySchema.parse(source.body) }, {
      schema_version: 1, task_id: `task_${"s".repeat(26)}`, shot_id: "preview",
      style_sources: await Promise.all(styleAssetDependencies(styleSourceBodySchema.parse(source.body)).map(async ref => (await inventory.read(ref))!.content)),
      output: { width: 1080, height: 1920 },
      media: { schema_version: 1, id: `art_${"s".repeat(26)}`, task_id: `task_${"s".repeat(26)}`, kind: "image", digest: "a".repeat(64) },
      title: "山河 · 一素", caption: "光影之间，看见故事。", layout: { kind: "automatic" },
    }, fonts);
    expect(prepared.text_planes.map(plane => plane.role)).toEqual(header.metadata.ref.id.startsWith("onepix.short-drama.") ? ["caption"] : ["title", "caption"]);
    expect(prepared.layers.some(layer => layer.kind === "shape"), header.metadata.name).toBe(false);
    const signature = hash({ background: prepared.background, media: prepared.media.rect,
      text: prepared.text_planes.map(plane => new TextDecoder().decode(plane.files.find(file => file.record.path === "styles/text.css")!.bytes)),
    });
    expect(signatures.has(signature), header.metadata.name).toBe(false);
    signatures.add(signature);
  }
  expect(signatures.size).toBe(headers.length);
});
it("ships readable neutral captions for portrait video without changing custom typography",async()=>{
 const {inventory}=await setup();
 const header=(await inventory.headers()).find(item=>item.metadata.ref.id==="onepix-neutral")!;
 const body=await inventory.read(header.metadata.ref);
 const {defaultRenderStyleSpec}=await import("@onepix/domain");
 const components=await Promise.all(styleAssetDependencies(styleSourceBodySchema.parse(body!.content.body)).map(async ref => (await inventory.read(ref))!.content));
 expect(materializeStyleSource(styleSourceBodySchema.parse(body!.content.body),components.map(source=>({ref:source.metadata.ref,body:styleSourceBodySchema.parse(source.body)})),body!.content.metadata.ref).rules.typography.body_size_px).toBe(48);
 expect(defaultRenderStyleSpec.typography.body_size_px).toBe(28);
});

it("keeps the original neutral source readable only by exact ref while selecting its new current revision", async () => {
  const { inventory } = await setup();
  const oldRef = {"id": "onepix-neutral", "kind": "style", "scope": {"kind": "global"}, "revision": 0, "digest": "6bdd69461d3db64545fb2780f5941846b5c89320b19019d6621f73638cbfe0db"} as const;
  const headers = await inventory.headers();
  const current = headers.find(item => item.metadata.ref.id === "onepix-neutral")!;
  expect(current.metadata.ref.revision).toBe(3);
  expect(current.metadata.ref.digest).not.toBe(oldRef.digest);
  const original = await inventory.read(oldRef);
  expect(original?.content.metadata.ref).toEqual(oldRef);
  expect(original?.state.status.effective_ref).toBeNull();
  expect(original?.state.status.requested_enabled).toBe(false);
  expect(await inventory.read({ ...oldRef, digest: "f".repeat(64) })).toBeUndefined();
  expect(await inventory.read({ ...oldRef, scope: { kind: "project", project_id: `project_${"p".repeat(26)}` } })).toBeUndefined();
  expect(headers.filter(item => item.metadata.ref.id === oldRef.id)).toHaveLength(1);
});


it("retains the exact dirty-before neutral source independently of the later revision-zero source", async () => {
  const { inventory } = await setup();
  const ref = { id: "onepix-neutral", kind: "style", scope: { kind: "global" }, revision: 0, digest: "c495e53a71a468cf7c7023168a306cf5884de609dce84d6e44e9c10971873968" } as const;
  const original = await inventory.read(ref);
  expect(original?.content.metadata.ref).toEqual(ref);
  expect(original?.content.body).toMatchObject({ rules: { typography: { body_size_px: 28 } } });
  expect(original?.state.status.effective_ref).toBeNull();
  expect((await inventory.headers()).filter(item => item.metadata.ref.id === ref.id)).toHaveLength(1);
});

it("ships three visibly distinct layout examples on the same source input while retaining the original packaged identities",async()=>{
 const {inventory}=await setup(),headers=await inventory.headers(),loader=new StyleFontLoader({packagedRoot:resolve("resources"),files:inventory.files});
 const media={schema_version:1 as const,id:`art_${"m".repeat(26)}`,task_id:"task_style_examples",kind:"image" as const,digest:"a".repeat(64)};
 const scenes=[];
 for(const suffix of ["full-bleed","stacked","split"]){
  const header=headers.find(value=>value.metadata.ref.id===`onepix.000.${suffix}`);expect(header,`packaged ${suffix}`).toBeDefined();
  const root=(await inventory.read(header!.metadata.ref))!.content,body=styleSourceBodySchema.parse(root.body);
  const components=await Promise.all(styleAssetDependencies(body).map(async ref=>(await inventory.read(ref))!.content));
  scenes.push(await prepareStyleScene(access,{metadata:root.metadata,body},{schema_version:1,task_id:media.task_id,shot_id:"same",output:{width:1080,height:1920},media,title:"同一主题",caption:"同一图像、文字与画幅，用实际区域和品牌颜色比较排版。",layout:{kind:"automatic"},style_sources:components},loader));
 }
 expect(new Set(scenes.map(scene=>JSON.stringify(scene.media.rect))).size).toBe(3);
 expect(new Set(scenes.map(scene=>scene.background)).size).toBe(3);
 expect(scenes.every(scene=>scene.layers.every(layer=>layer.kind!=="shape"))).toBe(true);
 expect(headers.some(value=>value.metadata.ref.id==="onepix.1080x1920.image-default")).toBe(true);
});
