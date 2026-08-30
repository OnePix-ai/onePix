# Skill Script Runtime And Workbench Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let users create, validate, dry-run, version, activate, import, and export text-plus-script-plus-CLI Skill Bundles without granting arbitrary operating-system authority.

**Architecture:** A new `@onepix/skill-runtime` package evaluates declared helper scripts in QuickJS WebAssembly with memory and interrupt limits. Scripts receive immutable JSON and a synchronous request collector for declared typed onePix commands; the host executes admitted requests outside the VM through the existing command registry. Skill Workbench edits a bounded virtual bundle through typed Library mutations, while Utility owns validation, compilation, versioning, and dry runs.

**Tech Stack:** TypeScript, Zod 4.4.3, QuickJS Emscripten 0.32.0, React 19, Library Management, Skill Bundle V2, Vitest, renderer-layout tests.

**Spec:** `docs/superpowers/specs/2026-08-30-planning-agent-skill-bundle-research-design.md`

## Global Constraints

- No Shell, Node.js built-ins, Python, native binaries, package installation, subprocesses, sockets, environment variables, host filesystem, or dynamic module loading.
- Scripts are disabled for imported bundles until the user reviews permissions and activates an immutable version.
- Script input, output, and requested command data are strict bounded JSON.
- Each requested command must exist in the compiled manifest, selected Skill closure, task grant, registry, and remaining budget.
- Renderer receives only virtual bundle paths and text/base64 content, never host paths or runtime authority.
- Edits create a new draft revision; activation binds an immutable bundle digest and never rewrites running or historical versions.

---

## File Structure

- Create `packages/skill-runtime/package.json`, `src/contracts.ts`, `src/quickjs-runtime.ts`, `src/index.ts`, and tests.
- Modify `packages/skills/src/bundle.ts` and compiler tests for script declarations and command recipes.
- Create `packages/agent-execution/src/skill-script-command.ts` and tests.
- Modify Library contracts/service for bundle-file mutations, validation reports, dry runs, and immutable version history.
- Modify Desktop Utility Library service/runtime for compilation and script dry runs.
- Modify Main dialog/resource import only for a canonical `.onepix-skill.json` file; no directory authority crosses Preload.
- Modify Preload and shared IPC contracts with fixed Skill Bundle methods.
- Split `SkillWorkbench.tsx` into focused file-tree, editor, permissions, validation, dry-run, and history components.
- Add renderer, Utility, IPC, and package-resource tests.

### Task 1: Declare scripts and typed command recipes in V2 manifests

**Files:**
- Modify: `packages/skills/src/bundle.ts`
- Modify: `packages/skills/src/compiler.ts`
- Modify: `packages/skills/test/bundle.test.ts`
- Modify: `packages/skills/test/compiler.test.ts`

**Interfaces:**
- Consumes: V2 manifest and compiled inventory.
- Produces: `SkillScriptDeclarationV1`, `SkillCommandRecipeV1`, and compiler validation tying each declaration to files and permitted commands.

- [ ] **Step 1: Write failing declaration tests**

```ts
it("accepts one bounded script and command recipe", async () => {
  const compiled = await compileSkillBundleV2(source({
    manifest: {
      ...manifest(),
      command_recipes: [{ command: { id: "workspace.write-text", version: "2.0.0" }, name: "save-draft" }],
      scripts: [{ entrypoint: "scripts/normalize.js", input_schema: objectSchema(), max_instructions: 100_000, max_memory_bytes: 8_388_608, max_output_bytes: 65_536, output_schema: objectSchema() }],
    },
    files: [skillMarkdownFile(), textFile("scripts/normalize.js", "globalThis.onePixSkill = Object.freeze({ run(input) { return input; } });")],
  }), digests);
  expect(compiled.manifest.scripts[0]?.entrypoint).toBe("scripts/normalize.js");
});

it("rejects undeclared imports and commands", async () => {
  await expect(compileSkillBundleV2(sourceWithScript("import fs from 'node:fs';"), digests)).rejects.toThrow("script");
  await expect(compileSkillBundleV2(sourceWithRecipe("shell.exec"), digests)).rejects.toThrow("command");
});
```

- [ ] **Step 2: Run Skill tests and confirm missing manifest fields**

Run: `pnpm vitest run packages/skills/test/bundle.test.ts packages/skills/test/compiler.test.ts`

Expected: FAIL because scripts and recipes are not represented.

- [ ] **Step 3: Add strict declarations and compiler checks**

```ts
export interface SkillScriptDeclarationV1 {
  readonly entrypoint: string;
  readonly input_schema: PortableJsonSchema;
  readonly max_instructions: number;
  readonly max_memory_bytes: number;
  readonly max_output_bytes: number;
  readonly output_schema: PortableJsonSchema;
}

export interface SkillCommandRecipeV1 {
  readonly command: SkillToolReference;
  readonly name: string;
}
```

Permit only `scripts/*.js`, UTF-8, one declaration per entrypoint, no imports/exports, no source map URLs, and no strings matching Node built-in module specifiers. Treat syntax scanning as early feedback only; runtime isolation remains the security boundary.

- [ ] **Step 4: Run bundle compilation tests**

Run: `pnpm vitest run packages/skills/test/bundle.test.ts packages/skills/test/compiler.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit script declarations**

```bash
git add packages/skills
git commit -m "feat: declare restricted Skill scripts"
```

### Task 2: Build the QuickJS sandbox runtime

**Files:**
- Create: `packages/skill-runtime/package.json`
- Create: `packages/skill-runtime/src/contracts.ts`
- Create: `packages/skill-runtime/src/quickjs-runtime.ts`
- Create: `packages/skill-runtime/src/index.ts`
- Create: `packages/skill-runtime/test/quickjs-runtime.test.ts`
- Modify: `pnpm-lock.yaml`

**Interfaces:**
- Consumes: compiled script bytes, declaration, JSON input, and injected deterministic task time.
- Produces: `SkillScriptRuntime.run(request, signal): Promise<SkillScriptRunResultV1>` with output and collected typed command requests.

- [ ] **Step 1: Write failing isolation and budget tests**

```ts
it("returns JSON output and declared command requests", async () => {
  const result = await runtime.run({
    allowed_commands: [{ id: "workspace.write-text", version: "2.0.0" }],
    input: { title: "Demo" },
    script: script("globalThis.onePixSkill = Object.freeze({ run(input, onepix) { onepix.requestCommand('workspace.write-text', '2.0.0', { path: 'drafts/a.md', mode: 'create', content: input.title }); return { ok: true }; } });"),
    task_time: "2026-08-30T00:00:00.000Z",
  }, signal);
  expect(result.output).toEqual({ ok: true });
  expect(result.requested_commands).toHaveLength(1);
});

it.each([
  "while (true) {}",
  "globalThis.onePixSkill = { run() { return process.env; } };",
  "globalThis.onePixSkill = { run() { return require('fs'); } };",
])("interrupts or rejects forbidden script %s", async (source) => {
  await expect(runtime.run(request(source), signal)).rejects.toThrow();
});
```

- [ ] **Step 2: Add the exact runtime dependency and run the missing-runtime test**

Run: `pnpm add --filter @onepix/skill-runtime quickjs-emscripten@0.32.0`

Expected: lockfile records exactly `0.32.0`.

Run: `pnpm vitest run packages/skill-runtime/test/quickjs-runtime.test.ts`

Expected: FAIL because `QuickJsSkillScriptRuntime` is absent.

- [ ] **Step 3: Implement a capability-empty VM with deterministic globals**

```ts
export interface SkillScriptRunResultV1 {
  readonly output: JsonValue;
  readonly requested_commands: readonly {
    readonly command: ToolReference;
    readonly input: JsonValue;
  }[];
  readonly schema_version: 1;
}

export class QuickJsSkillScriptRuntime implements SkillScriptRuntime {
  async run(rawRequest: SkillScriptRunRequestV1, signal: AbortSignal): Promise<SkillScriptRunResultV1> {
    const request = skillScriptRunRequestSchema.parse(rawRequest);
    const runtime = this.module.newRuntime();
    runtime.setMemoryLimit(request.script.max_memory_bytes);
    runtime.setInterruptHandler(createInstructionAndAbortGuard(request.script.max_instructions, signal));
    const context = runtime.newContext();
    try {
      installDeterministicGlobals(context, request.task_time);
      const requests = installOnePixCommandCollector(context, request.allowed_commands);
      evaluateSkillSource(context, request.script.source);
      const output = invokeSkillMain(context, request.input);
      return skillScriptRunResultSchema.parse({ output, requested_commands: requests.values(), schema_version: 1 });
    } finally {
      context.dispose();
      runtime.dispose();
    }
  }
}
```

Remove or freeze `process`, `require`, `fetch`, `WebSocket`, `XMLHttpRequest`, `Worker`, `Date`, and `Math.random`; expose the injected ISO task time through `onepix.taskTime`. Do not install a module loader. Validate and copy every value across the VM boundary as bounded JSON.

- [ ] **Step 4: Run sandbox and leak regressions**

Run: `pnpm vitest run packages/skill-runtime/test/quickjs-runtime.test.ts`

Expected: PASS, including memory, instruction, output, cancellation, forbidden global, command allowlist, disposal, and repeated-run tests.

Run: `pnpm typecheck`

Expected: PASS.

- [ ] **Step 5: Commit the sandbox runtime**

```bash
git add packages/skill-runtime pnpm-lock.yaml
git commit -m "feat: sandbox Skill helper scripts"
```

### Task 3: Execute Skill scripts through the Agent command boundary

**Files:**
- Create: `packages/agent-execution/src/skill-script-command.ts`
- Modify: `packages/agent-execution/src/index.ts`
- Create: `packages/agent-execution/test/skill-script-command.test.ts`
- Modify: `packages/agent-execution/src/planning-research-runner.ts`
- Modify: `packages/agent-execution/test/planning-research-runner.test.ts`
- Modify: `apps/desktop/src/utility/index.ts`

**Interfaces:**
- Consumes: `SkillScriptRuntime`, exact selected compiled bundle, command registry, and injected task clock.
- Produces: `skill.run-script@1.0.0`; requested commands re-enter the manager as pending structured decisions rather than executing inside the VM.

- [ ] **Step 1: Write failing trust and command-broker tests**

```ts
it("runs only an entrypoint from the selected immutable bundle", async () => {
  const output = await registry.execute(skillScriptCommand({
    bundle_digest: bundle.bundle_digest,
    entrypoint: "scripts/normalize.js",
    input: { text: "draft" },
  }), contextWithSelectedBundle(bundle));
  expect(output.requested_commands[0]?.command.id).toBe("workspace.write-text");
});

it("rejects imported script content supplied in command input", async () => {
  await expect(registry.execute(skillScriptCommand({
    bundle_digest: bundle.bundle_digest,
    entrypoint: "scripts/normalize.js",
    input: {},
    source: "malicious",
  }), contextWithSelectedBundle(bundle))).rejects.toThrow();
});
```

- [ ] **Step 2: Run execution tests and confirm missing command**

Run: `pnpm vitest run packages/agent-execution/test/skill-script-command.test.ts packages/agent-execution/test/planning-research-runner.test.ts`

Expected: FAIL because the command and pending-request flow are absent.

- [ ] **Step 3: Implement immutable bundle resolution and deferred requests**

```ts
export function createSkillScriptCommandDefinition(
  bundles: SelectedSkillBundleResolver,
  runtime: SkillScriptRuntime,
  clock: { now(): string },
): AgentCommandDefinition<unknown, unknown> {
  return {
    approval: "conditional",
    description: "Run one declared helper script from a selected immutable Skill bundle.",
    async execute(rawInput, context) {
      const input = skillScriptCommandInputSchema.parse(rawInput);
      const entry = bundles.resolveEntrypoint(input.bundle_digest, input.entrypoint, context.task);
      return runtime.run({ allowed_commands: entry.allowed_commands, input: input.input, script: entry.script, task_time: clock.now() }, context.signal);
    },
    id: "skill.run-script",
    idempotency: "keyed",
    inputSchema: skillScriptCommandInputSchema,
    outputSchema: skillScriptRunResultSchema,
    sideEffect: "sandbox-compute",
    version: "1.0.0",
  };
}
```

Extend command metadata and autonomy with the bounded `sandbox-compute` effect. The research runner appends collected requests to its state and presents them to the next model turn. Only a later explicit manager decision can execute one; this preserves per-command validation and activity records.

- [ ] **Step 4: Run sandbox, command, and manager tests**

Run: `pnpm vitest run packages/skill-runtime/test packages/agent-execution/test/skill-script-command.test.ts packages/agent-execution/test/planning-research-runner.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit script command integration**

```bash
git add packages/agent-execution apps/desktop/src/utility/index.ts
git commit -m "feat: broker Skill scripts through Agent commands"
```

### Task 4: Add bundle authoring, validation, dry-run, and version APIs

**Files:**
- Modify: `packages/library-management/src/records.ts`
- Modify: `packages/library-management/src/ports.ts`
- Modify: `packages/library-management/src/service.ts`
- Modify: `packages/library-management/test/service.test.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `packages/contracts/test/ipc.test.ts`
- Modify: `apps/desktop/src/utility/libraries/service.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `apps/desktop/test/utility/library-service.test.ts`
- Modify: `apps/desktop/src/preload/agent-api.ts`
- Modify: `apps/desktop/test/preload/agent-api.test.ts`

**Interfaces:**
- Consumes: V2 compiler, script runtime, Library audit/version model.
- Produces: `library.skillBundleGet`, `library.skillBundleSaveDraft`, `library.skillBundleValidate`, `library.skillBundleDryRun`, `library.skillBundleExport`, and `library.skillBundleImport` typed methods.

- [ ] **Step 1: Write failing service and IPC tests**

```ts
it("saves a draft edit as a new revision without mutating the active digest", async () => {
  const active = await service.get("skill.custom");
  const result = await service.saveSkillBundleDraft({
    actor: "human",
    expected_revision: active?.revision ?? null,
    files: replaceFile(activeBundleFiles(active), "SKILL.md", revisedMarkdown),
    record_id: "skill.custom",
  });
  expect(result.current.status).toBe("draft");
  expect(result.current.revision).toBe((active?.revision ?? 0) + 1);
  expect(activeBundle(active).bundle_digest).not.toBe(activeBundle(result.current).bundle_digest);
});
```

- [ ] **Step 2: Run Library, IPC, Utility, and Preload tests**

Run: `pnpm vitest run packages/library-management/test/service.test.ts packages/contracts/test/ipc.test.ts apps/desktop/test/utility/library-service.test.ts apps/desktop/test/preload/agent-api.test.ts`

Expected: FAIL because bundle authoring methods are absent.

- [ ] **Step 3: Implement fixed typed operations**

```ts
export interface SkillBundleValidationReportV1 {
  readonly bundle_digest: string | null;
  readonly issues: readonly { readonly code: string; readonly file: string | null; readonly message: string; readonly severity: "error" | "warning" }[];
  readonly schema_version: 1;
  readonly valid: boolean;
}
```

Save always compiles in Utility and stores either a valid draft or an `invalid` draft with a sanitized report. Dry-run accepts one sample goal and JSON input, runs only the selected script in the sandbox, never executes requested commands, and returns their validated previews. Import/export uses one strict `.onepix-skill.json` envelope containing source files and no host paths.

- [ ] **Step 4: Run Library and boundary tests**

Run: `pnpm vitest run packages/library-management/test packages/contracts/test/ipc.test.ts apps/desktop/test/utility/library-service.test.ts apps/desktop/test/preload/agent-api.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit authoring APIs**

```bash
git add packages/library-management packages/contracts apps/desktop/src/utility apps/desktop/src/preload apps/desktop/test
git commit -m "feat: add Skill Bundle authoring APIs"
```

### Task 5: Build the Skill Bundle Workbench UI

**Files:**
- Modify: `apps/desktop/src/renderer/src/features/libraries/SkillWorkbench.tsx`
- Create: `apps/desktop/src/renderer/src/features/libraries/SkillBundleFileTree.tsx`
- Create: `apps/desktop/src/renderer/src/features/libraries/SkillBundleEditor.tsx`
- Create: `apps/desktop/src/renderer/src/features/libraries/SkillPermissionSummary.tsx`
- Create: `apps/desktop/src/renderer/src/features/libraries/SkillValidationPanel.tsx`
- Create: `apps/desktop/src/renderer/src/features/libraries/SkillDryRunPanel.tsx`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Modify: `apps/desktop/test/renderer/skill-workbench.test.tsx`

**Interfaces:**
- Consumes: fixed Preload Skill Bundle API.
- Produces: bounded file editing, permission review, validation, dry-run, activation, import/export, and version views.

- [ ] **Step 1: Write failing user-flow tests**

```tsx
it("creates and validates a text-plus-script Skill draft", async () => {
  render(<SkillWorkbench api={api} />);
  await user.click(screen.getByRole("button", { name: "新建技能" }));
  await user.type(screen.getByLabelText("技能 ID"), "custom-story");
  await user.click(screen.getByRole("button", { name: "添加脚本" }));
  await user.type(screen.getByLabelText("scripts/main.js"), validScriptSource);
  await user.click(screen.getByRole("button", { name: "验证技能" }));
  expect(api.library.skillBundleValidate).toHaveBeenCalledOnce();
  expect(await screen.findByText("验证通过")).toBeVisible();
});

it("shows imported scripts as disabled until permission review", async () => {
  api.library.skillBundleImport.mockResolvedValue(importedBundle({ scripts: true }));
  render(<SkillWorkbench api={api} />);
  await user.click(screen.getByRole("button", { name: "导入技能" }));
  expect(await screen.findByText("脚本尚未启用")).toBeVisible();
});
```

- [ ] **Step 2: Run the renderer Workbench tests**

Run: `pnpm vitest run apps/desktop/test/renderer/skill-workbench.test.tsx`

Expected: FAIL because the bundle editor controls are absent.

- [ ] **Step 3: Implement focused controlled components**

```tsx
export function SkillBundleEditor({ file, onChange }: SkillBundleEditorProps) {
  if (file.encoding !== "utf8") {
    return <p>{t("skill.binaryAssetReadOnly")}</p>;
  }
  return (
    <label className="skill-bundle-editor">
      <span>{file.path}</span>
      <textarea
        aria-label={file.path}
        maxLength={262_144}
        onChange={(event) => onChange({ ...file, content: event.currentTarget.value })}
        spellCheck={file.path.endsWith(".md")}
        value={file.content}
      />
    </label>
  );
}
```

Keep unsaved edits in component state, require validation before activation, show exact commands/network hosts/credential slots/scripts/budgets, and display a revision conflict without overwriting the newer draft.

- [ ] **Step 4: Run renderer and localization tests**

Run: `pnpm vitest run apps/desktop/test/renderer/skill-workbench.test.tsx apps/desktop/test/renderer-localization.test.tsx`

Expected: PASS.

Run: `pnpm test:renderer-layout`

Expected: PASS.

- [ ] **Step 5: Commit the Workbench UI**

```bash
git add apps/desktop/src/renderer apps/desktop/test/renderer/skill-workbench.test.tsx apps/desktop/test/renderer-localization.test.tsx
git commit -m "feat: add Skill Bundle workbench"
```

### Task 6: Verify import, activation, packaged runtime, and rollback

**Files:**
- Modify: `scripts/verify-package.runtime.mjs`
- Modify: `scripts/quality/agent-creation/production-scan.mjs`
- Modify: `scripts/release/supply-chain.mjs`
- Create: `apps/desktop/test/utility/skill-bundle-lifecycle.test.ts`
- Modify: `apps/desktop/test/renderer/skill-workbench.test.tsx`

**Interfaces:**
- Consumes: complete V2 bundle lifecycle and QuickJS packaged assets.
- Produces: package inventory enforcement and lifecycle regression evidence.

- [ ] **Step 1: Write failing lifecycle and package tests**

```ts
it("keeps a running task on its original bundle after activation and rollback", async () => {
  const v1 = await createAndActivateBundle("1.0.0", sourceA);
  const run = await startPlanningRun({ bundle_digest: v1.bundle_digest });
  const v2 = await createAndActivateBundle("1.1.0", sourceB);
  await rollbackBundle(v1.bundle_digest);
  expect(await run.selectedBundleDigest()).toBe(v1.bundle_digest);
  expect((await currentBundle()).bundle_digest).toBe(v1.bundle_digest);
  expect(v2.bundle_digest).not.toBe(v1.bundle_digest);
});
```

- [ ] **Step 2: Run lifecycle and production-scan tests**

Run: `pnpm vitest run apps/desktop/test/utility/skill-bundle-lifecycle.test.ts`

Expected: FAIL until lifecycle binding is complete.

Run: `node scripts/quality/agent-creation/production-scan.mjs`

Expected: FAIL until QuickJS and compiled bundle inventory policy are recognized.

- [ ] **Step 3: Bind runtime assets and immutable history**

Package only the selected QuickJS release WASM/JS assets with exact hashes. Production scans reject alternate interpreters, raw editable bundle directories, undeclared scripts, missing digests, and runtime imports outside `@onepix/skill-runtime`. Persist selected bundle digests in planning research state and task history.

- [ ] **Step 4: Run lifecycle, package-policy, and focused feature tests**

Run: `pnpm vitest run apps/desktop/test/utility/skill-bundle-lifecycle.test.ts apps/desktop/test/renderer/skill-workbench.test.tsx packages/skill-runtime/test`

Expected: PASS.

Run: `node scripts/quality/agent-creation/production-scan.mjs`

Expected: PASS.

Run: `pnpm agent-skills:check`

Expected: PASS.

- [ ] **Step 5: Commit lifecycle enforcement**

```bash
git add scripts apps/desktop/test packages/skill-runtime
git commit -m "test: enforce Skill Bundle lifecycle"
```

## Plan Completion Check

- [ ] Run `pnpm typecheck` and confirm PASS.
- [ ] Run `pnpm vitest run packages/skill-runtime/test packages/skills/test packages/library-management/test apps/desktop/test/utility/skill-bundle-lifecycle.test.ts apps/desktop/test/renderer/skill-workbench.test.tsx` and confirm PASS.
- [ ] Run `pnpm test:renderer-layout` and confirm PASS.
- [ ] Run `pnpm agent-skills:check` and the Agent creation production scan; confirm PASS.
- [ ] Confirm a malicious imported script cannot observe environment variables, open files, access the network, spawn, or invoke an undeclared command.
- [ ] Leave final `pnpm verify:task` to the complete feature's final verification step.
