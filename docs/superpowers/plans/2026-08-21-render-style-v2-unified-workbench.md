# Render Style V2 Unified Workbench Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upgrade custom styles to a safe Agent-friendly V2 specification and present system and custom styles in one integrated management workbench.

**Architecture:** `RenderStyleRecordV2` separates semantic intent from a strictly bounded visual specification. The repository migrates V1 active heads, the compiler emits only fixed safe CSS selectors/properties, and the existing service remains the single manual/Agent command boundary. The renderer uses one mixed catalog with an integrated selected-style preview instead of embedding a second template catalog.

**Tech Stack:** TypeScript 7, Zod 4, React 19, Electron IPC/preload, immutable content-addressed template bundles, OpenAI Agents structured output, Vitest, Testing Library, Playwright.

**Spec:** `docs/superpowers/specs/2026-08-21-task-reuse-and-render-style-v2-design.md`

## Global Constraints

- Built-in styles remain immutable and read-only.
- Custom style changes compile a new immutable revision before publishing the active head.
- Agent capability remains available without a dedicated style-Agent button.
- Neither UI nor Agent can provide CSS, selectors, HTML, JavaScript, URLs, paths, fonts, assets, or arbitrary property names.
- Existing V1 custom styles migrate on read; historical compiled bundles remain loadable.
- Renderer code receives only strict contracts and opaque bundle identities.
- All behavior changes follow a witnessed red-green-refactor cycle.

---

### Task 1: Render style V2 schemas and repository migration

**Files:**
- Modify: `packages/domain/src/render-style.ts`
- Modify: `packages/domain/test/render-style.test.ts`
- Modify: `packages/persistence/src/render-style-repository.ts`
- Modify: `packages/persistence/test/render-style-repository.test.ts`
- Modify: `apps/desktop/src/main/render-style-service.ts`
- Modify: `apps/desktop/test/main/render-style-service.test.ts`

**Interfaces:**
- Produces: `renderStyleSpecSchema`, `renderStyleIntentSchema`, `RenderStyleRecordV2`, `defaultRenderStyleSpec`, and `defaultRenderStyleIntent`.
- Preserves: create/update/remove optimistic concurrency and immutable base/bundle identities.

- [ ] **Step 1: Write failing schema tests**

```ts
it("accepts a complete bounded V2 style and rejects arbitrary visual keys", () => {
  expect(renderStyleSpecSchema.parse(DEFAULT_SPEC)).toEqual(DEFAULT_SPEC);
  expect(() => renderStyleSpecSchema.parse({
    ...DEFAULT_SPEC,
    css: ".onepix-canvas{display:none}",
  })).toThrow();
  expect(() => renderStyleIntentSchema.parse({
    content_focus: "balanced",
    moods: ["warm", "warm"],
    use_cases: [],
  })).toThrow();
});
```

Add literal boundary cases for all numeric ranges, enums, tag counts, duplicate moods/use cases, unsafe text, unknown keys, and base-bundle immutability.

- [ ] **Step 2: Run domain tests and witness schema failure**

Run: `pnpm vitest run packages/domain/test/render-style.test.ts`

Expected: FAIL because V2 schemas are absent.

- [ ] **Step 3: Implement strict V2 schemas and defaults**

Implement exactly the `RenderStyleSpecV2` and `RenderStyleIntentV2` fields from the design spec. Create/update inputs require complete `spec` and `intent`; the active record uses `schema_version: 2`. Keep separate private V1 schemas only for repository migration.

```ts
export const renderStyleRecordSchema = z.object({
  base_bundle: templateBundleRefSchema,
  bundle: templateBundleRefSchema,
  created_at: isoDateTimeSchema,
  description: safeDescriptionSchema,
  display_name: safeNameSchema,
  intent: renderStyleIntentSchema,
  render_style_id: renderStyleIdSchema,
  revision: revisionSchema,
  schema_version: z.literal(2),
  spec: renderStyleSpecSchema,
  updated_at: isoDateTimeSchema,
}).strict();
```

- [ ] **Step 4: Write the failing V1 migration test**

Seed a canonical V1 active index with the five legacy tokens, load it through `FsRenderStyleRepository`, and assert the exact V2 defaults plus the preserved color/title values. Assert the on-disk file remains unchanged after read and becomes V2 after a successful update.

- [ ] **Step 5: Run migration test and witness parse failure**

Run: `pnpm vitest run packages/persistence/test/render-style-repository.test.ts`

Expected: FAIL because the repository cannot project V1 into V2.

- [ ] **Step 6: Implement read migration and V2 persistence**

Parse the active index as a union of V1 and V2 records. Map V1 tokens field-by-field to `defaultRenderStyleSpec`, set default intent, preserve IDs/revision/timestamps/bundles, and expose only frozen V2 records. Do not rewrite on list/get. Create/update persist schema version 2.

- [ ] **Step 7: Run domain, persistence, and service tests**

Run: `pnpm vitest run packages/domain/test/render-style.test.ts packages/persistence/test/render-style-repository.test.ts apps/desktop/test/main/render-style-service.test.ts`

Expected: PASS.

- [ ] **Step 8: Commit V2 domain and persistence**

```bash
git add packages/domain/src/render-style.ts packages/domain/test/render-style.test.ts packages/persistence/src/render-style-repository.ts packages/persistence/test/render-style-repository.test.ts apps/desktop/src/main/render-style-service.ts apps/desktop/test/main/render-style-service.test.ts
git commit -m "feat: define render style v2 specifications"
```

### Task 2: Safe V2 immutable compiler

**Files:**
- Modify: `packages/resources/src/node/managed-render-style.ts`
- Modify: `packages/resources/test/managed-render-style.test.ts`
- Modify: `packages/resources/src/node/index.ts`

**Interfaces:**
- Consumes: complete validated `RenderStyleSpecV2` values.
- Produces: deterministic immutable bundles whose generated CSS uses a fixed selector/property allowlist.

- [ ] **Step 1: Write the failing compiler behavior test**

```ts
const css = new TextDecoder().decode(
  bundle.files.find(({ path }) => path === "styles/variant.css")!.readBytes(),
);
expect(css).toContain("--accent: #FF5A36");
expect(css).toContain("font-weight: 750");
expect(css).toContain("line-height: 1.12");
expect(css).toContain("object-fit: contain");
expect(css).toContain("object-position: top");
expect(css).toContain("border-radius: 18px");
expect(css).not.toMatch(/url\(|@import|javascript:|position:\s*fixed/u);
```

Compile the same input twice and assert identical refs and bytes. Compile one changed spec at the next revision and assert a different digest while the earlier ref remains loadable.

- [ ] **Step 2: Run resource test and witness missing V2 input**

Run: `pnpm vitest run packages/resources/test/managed-render-style.test.ts`

Expected: FAIL because the compiler still accepts only five flat tokens.

- [ ] **Step 3: Implement fixed V2 CSS generation**

Replace `ManagedRenderStyleTokens` with the shared structural shape or an equivalent narrow resource-port interface. Generate only compiler-owned declarations:

```ts
const generated = [
  ".onepix-canvas {",
  `  --accent: ${spec.colors.accent};`,
  `  --ink: ${spec.colors.ink};`,
  `  --muted: ${spec.colors.muted};`,
  `  --surface: ${spec.colors.surface};`,
  `  --title-size: ${spec.typography.title_size_px}px;`,
  `  letter-spacing: ${formatNumber(spec.typography.letter_spacing_em)}em;`,
  "}",
  ".onepix-copy {",
  `  text-align: ${spec.composition.text_align};`,
  "}",
  ".onepix-copy h1 {",
  `  font-weight: ${spec.typography.title_weight};`,
  `  line-height: ${formatNumber(spec.typography.title_line_height)};`,
  "}",
  ".onepix-text {",
  `  font-size: ${spec.typography.body_size_px}px;`,
  `  line-height: ${formatNumber(spec.typography.body_line_height)};`,
  "}",
  ".onepix-visual, .onepix-visual img {",
  `  border-radius: ${spec.media.corner_radius_px}px;`,
  "}",
  ".onepix-visual img {",
  `  object-fit: ${spec.media.fit};`,
  `  object-position: ${spec.media.position};`,
  "}",
];
```

Map density through a closed compiler table to kicker/text spacing declarations. `formatNumber` must reject non-finite numbers even though domain validation already rejects them.

- [ ] **Step 4: Run resource and template compatibility tests**

Run: `pnpm vitest run packages/resources/test/managed-render-style.test.ts packages/resources/test/bundle-loader.test.ts tests/contract/production-templates.test.ts`

Expected: PASS without changing packaged built-in bundle identities.

- [ ] **Step 5: Commit compiler changes**

```bash
git add packages/resources/src/node packages/resources/test/managed-render-style.test.ts
git commit -m "feat: compile bounded render style v2 css"
```

### Task 3: Agent-ready V2 catalog and proposals

**Files:**
- Modify: `packages/domain/src/render-style.ts`
- Modify: `packages/agent-runtime/src/render-style-agent-adapter.ts`
- Modify: `packages/agent-runtime/test/render-style-agent-adapter.test.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/test/ipc-handlers.test.ts`
- Modify: `apps/desktop/src/utility/agent/render-style-planner.ts`
- Modify: `apps/desktop/src/utility/agent/service.ts`
- Modify: focused utility tests for render-style proposals.

**Interfaces:**
- Consumes: rich trusted snapshot with system bundle metadata and custom V2 records.
- Produces: query matches for system and custom identities plus complete V2 create/update/remove proposals.
- Preserves: proposal-only behavior and exact revision/bundle trust checks.

- [ ] **Step 1: Write failing Agent adapter tests**

Use a structured model fixture to return:

```ts
{
  explanation: "适合科技产品发布",
  kind: "query",
  matches: [
    { kind: "system", bundle: SYSTEM_BUNDLE },
    { kind: "custom", render_style_id: CUSTOM_ID },
  ],
}
```

Assert both trusted matches pass. Assert an unknown system digest, unknown custom ID, stale update revision, missing V2 spec, duplicate mood, and raw CSS field each fail before any mutation call.

- [ ] **Step 2: Run Agent tests and witness schema/trust failures**

Run: `pnpm vitest run packages/agent-runtime/test/render-style-agent-adapter.test.ts`

Expected: FAIL because query cannot return system identities and proposals still use V1 tokens.

- [ ] **Step 3: Implement V2 snapshot, output schema, prompt, and trust checks**

Include system canvas/category/compatible inputs/tags/visual traits in the trusted snapshot. Update the structured-output JSON schema to complete V2 inputs. Validate query matches by exact bundle triple or exact custom style ID. Keep tools, handoffs, sessions, MCP, filesystem, and direct mutations disabled.

Update main snapshot construction and the Utility transport without exposing a renderer Agent button.

- [ ] **Step 4: Run Agent, IPC, and Utility tests**

Run: `pnpm vitest run packages/agent-runtime/test/render-style-agent-adapter.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/utility-agent-service.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit Agent capability changes**

```bash
git add packages/domain/src/render-style.ts packages/agent-runtime/src/render-style-agent-adapter.ts packages/agent-runtime/test/render-style-agent-adapter.test.ts apps/desktop/src/main/ipc-handlers.ts apps/desktop/src/utility/agent apps/desktop/test
git commit -m "feat: expose agent-ready render style v2 proposals"
```

### Task 4: One mixed style catalog with integrated preview

**Files:**
- Create: `apps/desktop/src/renderer/src/features/render-styles/render-style-catalog.ts`
- Create: `apps/desktop/src/renderer/src/features/render-styles/RenderStylePreview.tsx`
- Modify: `apps/desktop/src/renderer/src/features/render-styles/RenderStyleWorkbench.tsx`
- Modify: `apps/desktop/src/renderer/src/features/render-styles/render-style.css`
- Modify: `apps/desktop/src/renderer/src/features/templates/TemplatePreview.tsx`
- Modify: `apps/desktop/src/renderer/src/features/templates/template-entry.ts`
- Modify: `apps/desktop/src/renderer/src/features/tasks/QuickCreateForm.tsx`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Test: `apps/desktop/test/renderer/render-style-workbench.test.tsx`
- Test: `apps/desktop/test/renderer/new-task-workspace.test.tsx`
- Test: `apps/desktop/test/renderer-layout-runtime.test.ts`
- Test: `apps/desktop/test/renderer-layout.electron.spec.ts`

**Interfaces:**
- Produces: normalized `RenderStyleCatalogItem` union for system/custom cards.
- Produces: focused `RenderStylePreview` for one exact selected bundle.
- Changes: `TemplateEntryRequest` also carries validated parameter values.

- [ ] **Step 1: Write failing unified-workbench tests**

Assert the real workbench contains one catalog list with both cards and no old section headings:

```ts
expect(await screen.findAllByRole("list", { name: "样式目录" })).toHaveLength(1);
expect(screen.getByText("杂志")).toBeVisible();
expect(screen.getByText("暖阳")).toBeVisible();
expect(screen.queryByRole("heading", { name: "系统样式" })).toBeNull();
expect(screen.queryByRole("heading", { name: "自定义样式" })).toBeNull();
expect(screen.queryByRole("heading", { name: "样式预览" })).toBeNull();
expect(screen.queryByRole("button", { name: "Agent 管理" })).toBeNull();
```

Select system and custom cards and assert the same integrated detail pane updates preview identity and action set. Exercise search and source filters against name, summary, moods, and use cases.

- [ ] **Step 2: Run renderer test and witness old three-area layout**

Run: `pnpm vitest run apps/desktop/test/renderer/render-style-workbench.test.tsx`

Expected: FAIL because the current page renders two sections plus nested template preview.

- [ ] **Step 3: Implement normalized catalog and master-detail workbench**

Normalize built-ins and custom records into a discriminated catalog union with stable exact keys. Render one filter toolbar, one mixed responsive list, and one selected-style detail pane. System cards expose use/copy; custom cards expose use/edit/delete. Keep source badges and accessible action names.

`RenderStylePreview` calls the existing preview API for only the selected item using default validated parameters. It owns loading/error/retry state and never renders a catalog selector.

- [ ] **Step 4: Upgrade the editor to complete V2 values**

Organize fields into identity/base, colors, typography, composition/media, and Agent semantics. Use bounded number inputs/selects and mood/use-case controls that construct complete strict objects. Preserve editor state after service failure and show a specific stale-revision message when the error code is a conflict.

- [ ] **Step 5: Write and witness the template-parameter handoff test**

```ts
fireEvent.change(screen.getByLabelText("author"), { target: { value: "@launch" } });
fireEvent.click(screen.getByRole("button", { name: "用于任务" }));
expect(screen.getByLabelText("渲染参数 author")).toHaveValue("@launch");
```

Run: `pnpm vitest run apps/desktop/test/renderer/new-task-workspace.test.tsx`

Expected: FAIL because `TemplateEntryRequest` currently drops parameters.

- [ ] **Step 6: Carry validated parameters into task creation**

Change the handoff shape:

```ts
export interface TemplateEntryRequest {
  readonly digest: string;
  readonly id: string;
  readonly parameters: Readonly<Record<string, boolean | number | string>>;
  readonly requestId: number;
  readonly version: string;
}
```

Validate parameters against the selected template schemas before constructing the entry. Initialize QuickCreate `template_params` from the entry and keep them tied to the exact selected bundle identity.

- [ ] **Step 7: Run renderer and Electron layout verification**

Run: `pnpm vitest run apps/desktop/test/renderer/render-style-workbench.test.tsx apps/desktop/test/renderer/new-task-workspace.test.tsx apps/desktop/test/renderer-layout-runtime.test.ts`

Run: `pnpm playwright test apps/desktop/test/renderer-layout.electron.spec.ts`

Expected: PASS with one workbench, no overflow, and no dedicated Agent button.

- [ ] **Step 8: Commit unified UI**

```bash
git add apps/desktop/src/renderer/src apps/desktop/test/renderer apps/desktop/test/renderer-layout-runtime.test.ts apps/desktop/test/renderer-layout.electron.spec.ts
git commit -m "feat: unify render style management workbench"
```

### Task 5: Full verification and review handoff

**Files:**
- Modify only files required by failures attributable to this feature.

**Interfaces:**
- Consumes: completed task-reuse and render-style commits.
- Produces: verified build and reviewable final Git range.

- [ ] **Step 1: Run static and focused verification**

Run: `pnpm typecheck`

Run: `pnpm vitest run packages/domain/test packages/contracts/test packages/persistence/test/render-style-repository.test.ts packages/resources/test/managed-render-style.test.ts packages/agent-runtime/test/render-style-agent-adapter.test.ts apps/desktop/test/renderer/render-style-workbench.test.tsx apps/desktop/test/renderer/new-task-workspace.test.tsx apps/desktop/test/renderer-app.test.tsx apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts`

Expected: both commands exit 0.

- [ ] **Step 2: Run full test and build gates**

Run: `pnpm test`

Run: `pnpm build`

Run: `pnpm templates:check`

Expected: all commands exit 0 with zero test failures and unchanged packaged built-in template identities.

- [ ] **Step 3: Run final layout verification**

Run: `pnpm test:renderer-layout`

Expected: exit 0.

- [ ] **Step 4: Request independent read-only code review**

Provide the reviewer the base SHA `edc2783f^`, final HEAD, this plan, the task-reuse plan, and the design spec. Fix every critical and important finding through a new failing test followed by the minimal implementation.

- [ ] **Step 5: Re-run affected focused tests and full gates after review fixes**

Run: `pnpm typecheck && pnpm test && pnpm build && pnpm templates:check`

Expected: exit 0.

- [ ] **Step 6: Commit final review fixes**

```bash
git add -A
git commit -m "fix: address task reuse and style review"
```

- [ ] **Step 7: Push the completed branch to main**

```bash
git push origin HEAD:main
```

Expected: remote `main` advances to the verified final commit.

