# Workspace Authoring Skill Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give planning runs complete, confined text-file and directory CRUD through typed commands and a default `workspace-authoring` system Skill.

**Architecture:** Extend `AgentWorkspacePort` with preconditioned operations and keep Node filesystem code in Desktop Utility. Commands validate allocated path prefixes before reaching the adapter; the adapter independently rejects traversal, links, stale digests, overwrite-on-move, non-empty directory deletion, and unsupported entries. Existing V1 workspace commands retain their behavior.

**Tech Stack:** TypeScript, Zod 4.4.3, Node.js `fs/promises`, Vitest, Skill Bundle V2 from the foundation plan.

**Spec:** `docs/superpowers/specs/2026-08-30-planning-agent-skill-bundle-research-design.md`

## Global Constraints

- Workspace authority is limited to one trusted Agent run root and allocated relative prefixes.
- Absolute paths, traversal, backslashes, links, devices, hidden temporary names, globs, and recursive deletion fail closed.
- Text remains valid UTF-8 and no file exceeds 256 KiB.
- Existing `workspace.list/read-text/write-text@1.0.0` contracts remain compatible.
- Renderer and model never receive an absolute path or raw filesystem object.
- Creates, replacements, moves, and deletes are keyed and auditable.

---

## File Structure

- Modify `packages/agent-execution/src/workspace-commands.ts`: V2 port methods, schemas, and command definitions.
- Modify `packages/agent-execution/src/contracts.ts`: allocated path-prefix contract.
- Modify `packages/agent-execution/src/command-registry.ts`: distinguish destructive local mutations in metadata and approval.
- Modify `packages/agent-execution/src/index.ts`: exports.
- Modify `packages/agent-execution/test/workspace-commands.test.ts` and `contracts.test.ts`.
- Modify `apps/desktop/src/utility/agent/workspace.ts`: confined Node implementation.
- Modify `apps/desktop/test/utility/agent-workspace.test.ts`.
- Modify `packages/agent-execution/src/managed-start-port.ts`: register commands and pass allocated prefixes.
- Modify packaged command catalogs in `apps/desktop/src/utility/index.ts` and `scripts/compile-agent-skills.mjs`.
- Create `resources/skills-v2/workspace-authoring/SKILL.md` and `skill.json`.

### Task 1: Add allocated path prefixes and CRUD port contracts

**Files:**
- Modify: `packages/agent-execution/src/contracts.ts`
- Modify: `packages/agent-execution/src/workspace-commands.ts`
- Modify: `packages/agent-execution/src/index.ts`
- Test: `packages/agent-execution/test/contracts.test.ts`
- Test: `packages/agent-execution/test/workspace-commands.test.ts`

**Interfaces:**
- Consumes: `relativeWorkspacePathSchema`, `AgentTaskV1`, and current workspace results.
- Produces: `AgentWorkspaceStatResultV1`, `AgentWorkspaceMutationResultV1`, and expanded `AgentWorkspacePort` methods.

- [ ] **Step 1: Write failing contract tests**

```ts
it("admits unique allocated directory prefixes", () => {
  const parsed = agentTaskSchema.parse({
    ...task(),
    allocated_write_paths: [],
    allocated_workspace_prefixes: ["drafts", "plans"],
  });
  expect(parsed.allocated_workspace_prefixes).toEqual(["drafts", "plans"]);
});

it("publishes the complete workspace command family", () => {
  const registry = new AgentCommandRegistry(createWorkspaceCommandDefinitions(workspace().port));
  expect(registry.snapshot().map(({ id, version }) => `${id}@${version}`)).toEqual([
    "workspace.create-directory@1.0.0",
    "workspace.delete@1.0.0",
    "workspace.list@1.0.0",
    "workspace.move@1.0.0",
    "workspace.read-text@1.0.0",
    "workspace.stat@1.0.0",
    "workspace.write-text@1.0.0",
    "workspace.write-text@2.0.0",
  ]);
});
```

- [ ] **Step 2: Run focused tests and confirm missing schemas and commands**

Run: `pnpm vitest run packages/agent-execution/test/contracts.test.ts packages/agent-execution/test/workspace-commands.test.ts`

Expected: FAIL because `allocated_workspace_prefixes` and the V2 commands do not exist.

- [ ] **Step 3: Define exact port and task contracts**

```ts
export interface AgentWorkspaceStatResultV1 {
  readonly digest?: string;
  readonly kind: "directory" | "file";
  readonly modification_token: string;
  readonly path: string;
  readonly size_bytes: number;
}

export interface AgentWorkspaceMutationResultV1 {
  readonly kind: "directory" | "file";
  readonly path: string;
  readonly status: "created" | "deleted" | "moved" | "replaced";
}

export interface AgentWorkspacePort {
  createDirectory(path: string, signal: AbortSignal): Promise<AgentWorkspaceMutationResultV1>;
  deleteEntry(path: string, expectedDigest: string | undefined, signal: AbortSignal): Promise<AgentWorkspaceMutationResultV1>;
  list(path: string | undefined, signal: AbortSignal): Promise<readonly AgentWorkspaceEntryV1[]>;
  move(source: string, destination: string, expectedDigest: string | undefined, signal: AbortSignal): Promise<AgentWorkspaceMutationResultV1>;
  readText(path: string, maxBytes: number, signal: AbortSignal): Promise<AgentWorkspaceReadResultV1>;
  stat(path: string, signal: AbortSignal): Promise<AgentWorkspaceStatResultV1>;
  writeText(path: string, content: string, signal: AbortSignal, options?: { readonly expected_digest?: string; readonly mode?: "create" | "replace" | "upsert" }): Promise<AgentWorkspaceWriteResultV1>;
}
```

Add `allocated_workspace_prefixes: z.array(relativeWorkspacePathSchema).max(16)` to `AgentTaskV1`, requiring unique, non-overlapping normalized prefixes.

- [ ] **Step 4: Run contract and command tests**

Run: `pnpm vitest run packages/agent-execution/test/contracts.test.ts packages/agent-execution/test/workspace-commands.test.ts`

Expected: PASS for parsing and command catalog tests; adapter execution tests remain to be added in Task 2.

- [ ] **Step 5: Commit the contracts**

```bash
git add packages/agent-execution
git commit -m "feat: define confined workspace CRUD commands"
```

### Task 2: Enforce allocation, preconditions, and mutation approval

**Files:**
- Modify: `packages/agent-execution/src/workspace-commands.ts`
- Modify: `packages/agent-execution/src/command-registry.ts`
- Create: `packages/agent-execution/test/command-registry.test.ts`
- Test: `packages/agent-execution/test/workspace-commands.test.ts`
- Test: `packages/agent-execution/test/orchestrator.test.ts`

**Interfaces:**
- Consumes: expanded `AgentWorkspacePort` and `allocated_workspace_prefixes`.
- Produces: validated definitions for stat, create-directory, write-text V2, move, and delete.

- [ ] **Step 1: Write failing authorization tests**

```ts
it("rejects mutation outside allocated prefixes before calling the adapter", async () => {
  const harness = workspace();
  const registry = new AgentCommandRegistry(createWorkspaceCommandDefinitions(harness.port));
  await expect(registry.execute(commandRequest("workspace.delete", {
    path: "private/secret.md",
  }), context(task({ allocated_workspace_prefixes: ["drafts"] })))).rejects.toThrow("allocated");
  expect(harness.calls).toEqual([]);
});

it("requires expected digest for replacing and deleting files", async () => {
  const registry = new AgentCommandRegistry(createWorkspaceCommandDefinitions(workspace().port));
  await expect(registry.execute(commandRequest("workspace.write-text", {
    content: "changed",
    mode: "replace",
    path: "drafts/script.md",
  }, "2.0.0"), context())).rejects.toThrow("expected_digest");
});
```

- [ ] **Step 2: Run tests and verify unguarded mutations fail the assertions**

Run: `pnpm vitest run packages/agent-execution/test/workspace-commands.test.ts`

Expected: FAIL because mutation commands and prefix checks are not implemented.

- [ ] **Step 3: Implement command admission helpers**

```ts
function assertAllocatedPath(task: AgentTaskV1, path: string): void {
  const admitted = task.allocated_workspace_prefixes.some((prefix) =>
    path === prefix || path.startsWith(`${prefix}/`)
  );
  if (!admitted) throw new Error("Agent workspace path is outside allocated prefixes");
}

function assertWritePrecondition(input: WorkspaceWriteTextV2Input): void {
  if (input.mode === "replace" && input.expected_digest === undefined) {
    throw new Error("Agent workspace replacement requires expected_digest");
  }
  if (input.mode === "create" && input.expected_digest !== undefined) {
    throw new Error("Agent workspace create cannot carry expected_digest");
  }
}
```

Classify `workspace.delete` as `local-delete`; extend the registry metadata and autonomy policy with `allow_safe_local_deletes`. Require `approval: "conditional"`, a keyed idempotency value, and exact presence in the root command grant.

- [ ] **Step 4: Run command registry and workspace command tests**

Run: `pnpm vitest run packages/agent-execution/test/command-registry.test.ts packages/agent-execution/test/workspace-commands.test.ts packages/agent-execution/test/orchestrator.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit command authorization**

```bash
git add packages/agent-execution
git commit -m "feat: authorize bounded workspace mutations"
```

### Task 3: Implement race-resistant Node workspace CRUD

**Files:**
- Modify: `apps/desktop/src/utility/agent/workspace.ts`
- Test: `apps/desktop/test/utility/agent-workspace.test.ts`

**Interfaces:**
- Consumes: expanded `AgentWorkspacePort`.
- Produces: `NodeAgentWorkspace` implementations for explicit directory creation, stat, compare-and-swap writes, move, and non-recursive delete.

- [ ] **Step 1: Write failing filesystem behavior tests**

```ts
it("creates, stats, moves, replaces, and deletes a text draft", async () => {
  const root = await temporaryRoot("crud");
  const workspace = new NodeAgentWorkspace(root);
  const signal = new AbortController().signal;
  await workspace.createDirectory("drafts", signal);
  const created = await workspace.writeText("drafts/a.md", "a", signal, { mode: "create" });
  const stat = await workspace.stat("drafts/a.md", signal);
  await workspace.move("drafts/a.md", "drafts/b.md", stat.digest, signal);
  const replaced = await workspace.writeText("drafts/b.md", "b", signal, { expected_digest: created.digest, mode: "replace" });
  await workspace.deleteEntry("drafts/b.md", replaced.digest, signal);
  await workspace.deleteEntry("drafts", undefined, signal);
  expect(await readdir(root)).toEqual([]);
});

it("rejects stale replacement, destination overwrite, and non-empty directory deletion", async () => {
  const workspace = await populatedWorkspace();
  await expect(workspace.writeText("drafts/a.md", "b", signal(), { expected_digest: "0".repeat(64), mode: "replace" })).rejects.toThrow("changed");
  await expect(workspace.move("drafts/a.md", "drafts/existing.md", undefined, signal())).rejects.toThrow("exists");
  await expect(workspace.deleteEntry("drafts", undefined, signal())).rejects.toThrow("empty");
});
```

- [ ] **Step 2: Run Utility workspace tests and confirm missing methods**

Run: `pnpm vitest run apps/desktop/test/utility/agent-workspace.test.ts`

Expected: FAIL because `NodeAgentWorkspace` lacks the CRUD methods.

- [ ] **Step 3: Implement operations using handles and no-follow checks**

```ts
async stat(path: string, signal: AbortSignal): Promise<AgentWorkspaceStatResultV1> {
  signal.throwIfAborted();
  const relative = parseRelativePath(path);
  const target = join(this.#root, relative);
  await assertPathHasNoSymlink(this.#root, relative);
  const metadata = await lstat(target);
  if (!metadata.isFile() && !metadata.isDirectory()) throw new Error("Agent workspace entry type is unsupported");
  const digest = metadata.isFile() ? await digestConfinedFile(target) : undefined;
  return Object.freeze({
    ...(digest === undefined ? {} : { digest }),
    kind: metadata.isFile() ? "file" : "directory",
    modification_token: `${metadata.dev}:${metadata.ino}:${metadata.mtimeMs}:${metadata.size}`,
    path: relative,
    size_bytes: metadata.isFile() ? metadata.size : 0,
  });
}
```

Use `mkdir` without `recursive` for explicit creation, `rename` only after source identity and destination absence checks, and `unlink`/`rmdir` only after digest or empty-directory preconditions. Re-run confinement and identity checks immediately before the effect.

- [ ] **Step 4: Run Utility and command tests**

Run: `pnpm vitest run apps/desktop/test/utility/agent-workspace.test.ts packages/agent-execution/test/workspace-commands.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit the Node adapter**

```bash
git add apps/desktop/src/utility/agent/workspace.ts apps/desktop/test/utility/agent-workspace.test.ts
git commit -m "feat: implement confined workspace CRUD"
```

### Task 4: Register workspace CRUD and package the supporting Skill

**Files:**
- Modify: `packages/agent-execution/src/managed-start-port.ts`
- Modify: `packages/agent-execution/test/managed-start-port.test.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Create: `resources/skills-v2/workspace-authoring/SKILL.md`
- Create: `resources/skills-v2/workspace-authoring/skill.json`
- Create: `resources/skills-v2/workspace-authoring/tests/authoring-cases.json`
- Modify: `scripts/compile-agent-skills.mjs`

**Interfaces:**
- Consumes: Skill Bundle V2 compiler and workspace command catalog.
- Produces: packaged `workspace-authoring@1.0.0` and managed-run prefix allocation.

- [ ] **Step 1: Add failing packaged-Skill and managed-run tests**

```ts
it("allocates only research, drafts, and plans prefixes for planning authoring", async () => {
  const run = await startPlanningRun();
  expect(run.tasks[0]?.allocated_workspace_prefixes).toEqual(["drafts", "plans", "research"]);
});
```

```js
assert.deepEqual(compiled("workspace-authoring").manifest.dependencies.commands.map(({ id }) => id), [
  "workspace.create-directory",
  "workspace.delete",
  "workspace.list",
  "workspace.move",
  "workspace.read-text",
  "workspace.stat",
  "workspace.write-text",
]);
```

- [ ] **Step 2: Run focused tests and compiler check**

Run: `pnpm vitest run packages/agent-execution/test/managed-start-port.test.ts`

Expected: FAIL because prefix allocation is absent.

Run: `pnpm agent-skills:check`

Expected: FAIL because the reviewed V2 bundle output has not been generated.

- [ ] **Step 3: Add the system Skill and composition policy**

```markdown
---
name: workspace-authoring
description: Organize research, screenplay, and planning text artifacts inside the current onePix Agent run workspace.
---

# Workspace authoring

Use only allocated `research/`, `drafts/`, and `plans/` paths. Read before replacing an existing file, pass its digest as the write precondition, never delete recursively, and preserve validated JSON artifacts as the source of truth.
```

Declare all seven command IDs in `skill.json`, `scripts: false`, no network or credential permission, and completion kinds `research-dossier`, `screenplay`, `shot-plan`, and `generation-plan`.

- [ ] **Step 4: Compile resources and run targeted regressions**

Run: `pnpm agent-skills:check`

Expected: PASS after generating reviewed compiled output with the repository command.

Run: `pnpm vitest run packages/agent-execution/test apps/desktop/test/utility/agent-workspace.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit the supporting Skill**

```bash
git add packages/agent-execution apps/desktop/src/utility/index.ts resources scripts
git commit -m "feat: add workspace authoring system Skill"
```

## Plan Completion Check

- [ ] Run `pnpm typecheck` and confirm PASS.
- [ ] Run `pnpm vitest run packages/agent-execution/test apps/desktop/test/utility/agent-workspace.test.ts` and confirm PASS.
- [ ] Run `pnpm agent-skills:check` and confirm PASS.
- [ ] Confirm no test or public contract contains an absolute workspace path.
- [ ] Do not run `pnpm verify:task` until the final feature code change.
