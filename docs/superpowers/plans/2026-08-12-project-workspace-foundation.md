# Project Workspace Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add persisted folder-backed projects, immutable task workspace bindings, safe project file projection, project-aware history grouping, and managed project output without exposing filesystem authority to the Renderer.

**Architecture:** Main owns native folder selection, closed folder-open operations, and the bounded project file projection. Repository-owned persistence stores canonical project roots and per-task workspace JSON outside the Renderer; Utility reads the same versioned records to filter History and publish completed artifacts into a derived `生成结果/<task_id>` directory. Renderer access is restricted to strict IPC schemas carrying project summaries, relative labels, opaque node IDs, and existing `ResourceRef` values.

**Tech Stack:** Node.js 24, pnpm 11 workspaces, strict TypeScript 7, Zod 4, Electron 43 Main/Preload/Utility boundaries, Vitest 4, repository atomic JSON helpers.

## Global Constraints

- Product-facing copy uses exactly `onePix` and `一素`; do not introduce alternate spellings.
- The legacy source remains read-only and the released application must not bundle or invoke the legacy runtime.
- Domain, application, Pipeline, model-port, and Agent contracts must not depend on Electron, React, Provider SDKs, or concrete storage implementations.
- Renderer code must not access Node.js, arbitrary IPC channels, Provider secrets, FFmpeg, raw directory handles, absolute paths, or unrestricted filesystem APIs.
- Agent planning, Memory, Retrieval, Tools, and Skills remain above the deterministic Pipeline kernel and cannot bypass it.
- JSON task artifacts remain the first-release source of truth.
- Project output is confined to the internally derived `生成结果/<task_id>` path; no caller-controlled absolute output path is accepted.
- Project removal changes only repository-owned indexes and never moves, renames, overwrites, or deletes the bound user folder.
- A task workspace binding is immutable after direct execution or Agent planning starts.
- Follow test-first development and keep package exports narrow.

---

## Delivery Boundary and File Map

This plan deliberately stops at a fully tested API foundation. The adaptive Renderer shell consumes these APIs in `2026-08-12-project-workspace-renderer.md`.

### Files to create

- `packages/domain/src/project-workspace.ts` — opaque project ID, output policy, and versioned per-task workspace artifact schemas.
- `packages/contracts/src/project.ts` — Renderer-safe project, file-node, preview, and task-group projections.
- `packages/application/src/task-completion.ts` — optional post-completion port used without coupling the coordinator to filesystem storage.
- `packages/persistence/src/project-repository.ts` — atomic project index containing trusted canonical roots.
- `packages/persistence/src/task-workspace-store.ts` — atomic `workspace.json` task artifacts and immutable-create semantics.
- `apps/desktop/src/main/project-file-service.ts` — confined lazy project/global directory listing, safe preview grants, resource import, and closed folder-open operation.
- `apps/desktop/src/main/project-preview-protocol.ts` — expiring `onepix-project://` media grants with digest and node ownership checks.
- `apps/desktop/src/main/project-service.ts` — native folder creation/relocation plus project and task management orchestration.
- `apps/desktop/src/utility/project-output-publisher.ts` — validates repository-owned artifacts and durable publication intent before delegating managed project output to the packaged native guard.
- Tests matching each file under `packages/*/test` and `apps/desktop/test`.

### Files to modify

- `packages/domain/src/index.ts` — export project workspace schemas and types.
- `packages/application/src/index.ts`, `packages/application/src/task-coordinator.ts` — export and call the completion port only after a completed outcome.
- `packages/persistence/src/index.ts` — export the two new repositories.
- `packages/contracts/src/history.ts`, `packages/contracts/src/ipc.ts`, `packages/contracts/src/index.ts`, `packages/contracts/src/utility.ts` — add group-aware History and closed project/task IPC contracts.
- `apps/desktop/src/main/ipc-handlers.ts`, `apps/desktop/src/main/index.ts` — inject and route the project service and bind task context before Utility execution.
- `apps/desktop/src/preload/api.ts`, `apps/desktop/src/preload/global.d.ts` — expose only the typed `project` API and workspace-aware start signatures.
- `apps/desktop/src/utility/history/services.ts`, `apps/desktop/src/utility/history/project-history.ts`, `apps/desktop/src/utility/index.ts`, `apps/desktop/src/utility/agent/execution-start-port.ts` — join task workspace records into History, publish project output, and bind Agent-started tasks before execution.

## Task 1: Domain workspace artifact

**Files:**
- Create: `packages/domain/src/project-workspace.ts`
- Modify: `packages/domain/src/index.ts`
- Test: `packages/domain/test/project-workspace.test.ts`

**Interfaces:**
- Consumes: existing `isoDateTimeSchema` and `taskIdSchema` from `packages/domain/src/ids.ts`.
- Produces: `projectIdSchema`, `taskDisplayTitleSchema`, `taskOutputPolicySchema`, `taskWorkspaceRecordSchema`, `ProjectId`, `TaskOutputPolicy`, and `TaskWorkspaceRecordV1`.

- [ ] **Step 1: Write the failing strict-schema tests**

```ts
import { describe, expect, test } from "vitest";
import {
  projectIdSchema,
  taskWorkspaceRecordSchema,
} from "@onepix/domain";

const base = {
  created_at: "2026-08-12T09:00:00.000Z",
  display_title: "春季新品短片",
  output_policy: "global" as const,
  schema_version: 1 as const,
  task_id: "task_01k00000000000000000000000",
  updated_at: "2026-08-12T09:00:00.000Z",
};

describe("TaskWorkspaceRecordV1", () => {
  test("accepts legacy-compatible project-less tasks", () => {
    expect(taskWorkspaceRecordSchema.parse(base)).toEqual(base);
  });

  test("requires a project for project output", () => {
    expect(() => taskWorkspaceRecordSchema.parse({
      ...base,
      output_policy: "project",
    })).toThrow();
  });

  test("accepts a bound project without an absolute path", () => {
    const parsed = taskWorkspaceRecordSchema.parse({
      ...base,
      output_policy: "project",
      project_id: "project_01k00000000000000000000000",
    });
    expect(parsed.project_id).toBe("project_01k00000000000000000000000");
    expect(parsed).not.toHaveProperty("root_path");
  });

  test("rejects unknown keys and invalid opaque IDs", () => {
    expect(() => projectIdSchema.parse("/Users/person/project")).toThrow();
    expect(() => taskWorkspaceRecordSchema.parse({ ...base, root_path: "/tmp/x" })).toThrow();
  });
});
```

- [ ] **Step 2: Run the test and verify the missing export failure**

Run: `pnpm vitest run packages/domain/test/project-workspace.test.ts`

Expected: FAIL because `projectIdSchema` and `taskWorkspaceRecordSchema` are not exported.

- [ ] **Step 3: Implement the versioned task workspace schema**

```ts
import { z } from "zod";

import { isoDateTimeSchema, taskIdSchema } from "./ids.js";

export const projectIdSchema = z.string().regex(/^project_[a-z0-9]{26}$/u);
export const taskDisplayTitleSchema = z.string().trim().min(1).max(256)
  .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value));
export const taskOutputPolicySchema = z.enum(["global", "project"]);

export const taskWorkspaceRecordSchema = z.object({
  created_at: isoDateTimeSchema,
  display_title: taskDisplayTitleSchema,
  output_policy: taskOutputPolicySchema,
  project_id: projectIdSchema.optional(),
  schema_version: z.literal(1),
  task_id: taskIdSchema,
  updated_at: isoDateTimeSchema,
}).strict().superRefine((record, context) => {
  if (record.output_policy === "project" && record.project_id === undefined) {
    context.addIssue({
      code: "custom",
      message: "Project output requires a project binding",
      path: ["project_id"],
    });
  }
  if (Date.parse(record.updated_at) < Date.parse(record.created_at)) {
    context.addIssue({
      code: "custom",
      message: "Workspace update cannot precede creation",
      path: ["updated_at"],
    });
  }
});

export type ProjectId = z.infer<typeof projectIdSchema>;
export type TaskDisplayTitle = z.infer<typeof taskDisplayTitleSchema>;
export type TaskOutputPolicy = z.infer<typeof taskOutputPolicySchema>;
export type TaskWorkspaceRecordV1 = z.infer<typeof taskWorkspaceRecordSchema>;
```

Export the six symbols from `packages/domain/src/index.ts`.

- [ ] **Step 4: Run the domain tests and typecheck the package graph**

Run: `pnpm vitest run packages/domain/test/project-workspace.test.ts && pnpm typecheck`

Expected: PASS; TypeScript reports no errors.

- [ ] **Step 5: Commit the domain contract**

```bash
git add packages/domain/src/project-workspace.ts packages/domain/src/index.ts packages/domain/test/project-workspace.test.ts
git commit -m "feat: add task workspace domain artifact"
```

## Task 2: Renderer-safe project and group contracts

**Files:**
- Create: `packages/contracts/src/project.ts`
- Modify: `packages/contracts/src/history.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `packages/contracts/src/index.ts`
- Test: `packages/contracts/test/project.test.ts`
- Test: `packages/contracts/test/history.test.ts`
- Test: `packages/contracts/test/ipc.test.ts`

**Interfaces:**
- Consumes: `ProjectId`, `projectIdSchema`, `taskDisplayTitleSchema`, `taskOutputPolicySchema`, `resourceRefSchema`, and the current IPC response envelope.
- Produces: `RendererProjectSummaryV1`, `ProjectFolderSelectionV1`, `WorkspaceFileScopeV1`, `ProjectFileNodeV1`, `ProjectFilePageV1`, `ProjectFilePreviewV1`, `TaskWorkspaceSelectionV1`, `HistoryProjectGroupV1`, and closed project/task IPC channels.

- [ ] **Step 1: Add failing contract tests for safe projections**

```ts
import { describe, expect, test } from "vitest";
import {
  historyListQuerySchema,
  projectFileNodeSchema,
  rendererProjectSummarySchema,
  taskWorkspaceSelectionSchema,
} from "@onepix/contracts";

describe("project Renderer contracts", () => {
  test("contains no project root path", () => {
    const value = rendererProjectSummarySchema.parse({
      availability: "available",
      display_name: "春季新品",
      project_id: "project_01k00000000000000000000000",
      revision: 3,
      schema_version: 1,
    });
    expect(value).not.toHaveProperty("root_path");
  });

  test("uses opaque file IDs and relative labels", () => {
    expect(projectFileNodeSchema.parse({
      expandable: true,
      kind: "directory",
      label: "素材",
      node_id: "project_node_01k00000000000000000000000",
      relative_path: "素材",
      schema_version: 1,
    })).toBeDefined();
    expect(() => projectFileNodeSchema.parse({
      expandable: false,
      kind: "file",
      label: "secret.txt",
      node_id: "project_node_01k00000000000000000000000",
      relative_path: "/Users/person/secret.txt",
      schema_version: 1,
    })).toThrow();
  });

  test("represents project and Other history groups explicitly", () => {
    expect(historyListQuerySchema.parse({
      group: { kind: "other" },
      page: 1,
      page_size: 20,
      schema_version: 1,
      sort: "created_desc",
    }).group).toEqual({ kind: "other" });
  });

  test("does not allow project output without a project", () => {
    expect(() => taskWorkspaceSelectionSchema.parse({
      display_title: "新任务",
      output_policy: "project",
    })).toThrow();
  });
});
```

- [ ] **Step 2: Run the contract tests and confirm the missing schemas**

Run: `pnpm vitest run packages/contracts/test/project.test.ts packages/contracts/test/history.test.ts packages/contracts/test/ipc.test.ts`

Expected: FAIL because the project contracts and channels do not exist.

- [ ] **Step 3: Define bounded project projections and IPC requests**

Implement `packages/contracts/src/project.ts` around these exact public shapes:

```ts
import { z } from "zod";
import {
  projectIdSchema,
  resourceRefSchema,
  taskDisplayTitleSchema,
  taskIdSchema,
  taskOutputPolicySchema,
} from "@onepix/domain";

const displayNameSchema = z.string().trim().min(1).max(128)
  .refine((value) => !/[\u0000-\u001f\u007f/\\]/u.test(value));
const relativeProjectPathSchema = z.string().min(1).max(1_024)
  .refine((value) => !value.startsWith("/") && !value.includes("\\"))
  .refine((value) => value.split("/").every((segment) => segment !== "" && segment !== "." && segment !== ".."));
const projectNodeIdSchema = z.string().regex(/^project_node_[a-z0-9]{26}$/u);

export const rendererProjectSummarySchema = z.object({
  availability: z.enum(["available", "missing", "unreadable"]),
  display_name: displayNameSchema,
  project_id: projectIdSchema,
  revision: z.number().int().safe().nonnegative(),
  schema_version: z.literal(1),
}).strict();

export const projectFolderSelectionSchema = z.object({
  derived_display_name: displayNameSchema,
  expires_at: z.iso.datetime({ offset: true }),
  selection_id: z.string().regex(/^project_selection_[a-z0-9]{26}$/u),
}).strict();

export const taskWorkspaceSelectionSchema = z.object({
  display_title: taskDisplayTitleSchema,
  output_policy: taskOutputPolicySchema,
  project_id: projectIdSchema.optional(),
}).strict().superRefine((value, context) => {
  if (value.output_policy === "project" && value.project_id === undefined) {
    context.addIssue({ code: "custom", message: "Project output requires a project", path: ["project_id"] });
  }
});

export const workspaceFileScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("global") }).strict(),
  z.object({ kind: z.literal("project"), project_id: projectIdSchema }).strict(),
]);

export const projectFileNodeSchema = z.object({
  expandable: z.boolean(),
  kind: z.enum(["directory", "file"]),
  label: z.string().min(1).max(255),
  media_type: z.string().min(1).max(127).optional(),
  node_id: projectNodeIdSchema,
  relative_path: relativeProjectPathSchema,
  schema_version: z.literal(1),
  size: z.number().int().safe().nonnegative().optional(),
}).strict();

export const projectFilePageSchema = z.object({
  cursor: z.string().min(1).max(256).nullable(),
  items: z.array(projectFileNodeSchema).max(200),
  scope: workspaceFileScopeSchema,
  scope_revision: z.number().int().safe().nonnegative(),
  schema_version: z.literal(1),
}).strict();

export const projectFilePreviewSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("text"),
    label: z.string().min(1).max(255),
    node_id: projectNodeIdSchema,
    schema_version: z.literal(1),
    text: z.string().max(65_536),
  }).strict(),
  z.object({
    digest: z.string().regex(/^[a-f0-9]{64}$/u),
    expires_at: z.iso.datetime({ offset: true }),
    kind: z.literal("media"),
    label: z.string().min(1).max(255),
    media_type: z.enum(["image/jpeg", "image/png", "image/webp", "video/mp4"]),
    node_id: projectNodeIdSchema,
    preview_id: z.string().regex(/^project_preview_[a-z0-9]{26}$/u),
    schema_version: z.literal(1),
    size: z.number().int().safe().nonnegative(),
    url: z.string().regex(/^onepix-project:\/\/project_preview_[a-z0-9]{26}\/[a-f0-9]{64}\.(?:jpg|png|webp|mp4)$/u),
  }).strict(),
  z.object({
    kind: z.literal("unsupported"),
    label: z.string().min(1).max(255),
    node_id: projectNodeIdSchema,
    schema_version: z.literal(1),
  }).strict(),
]);

export const projectResourceValueSchema = z.object({
  display_name: z.string().min(1).max(255),
  resource: resourceRefSchema,
}).strict();

export const historyProjectGroupSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("other") }).strict(),
  z.object({ kind: z.literal("project"), project_id: projectIdSchema }).strict(),
]);

export type RendererProjectSummaryV1 = z.infer<typeof rendererProjectSummarySchema>;
export type ProjectFolderSelectionV1 = z.infer<typeof projectFolderSelectionSchema>;
export type TaskWorkspaceSelectionV1 = z.infer<typeof taskWorkspaceSelectionSchema>;
export type WorkspaceFileScopeV1 = z.infer<typeof workspaceFileScopeSchema>;
export type ProjectFileNodeV1 = z.infer<typeof projectFileNodeSchema>;
export type ProjectFilePageV1 = z.infer<typeof projectFilePageSchema>;
export type ProjectFilePreviewV1 = z.infer<typeof projectFilePreviewSchema>;
export type HistoryProjectGroupV1 = z.infer<typeof historyProjectGroupSchema>;
```

Add optional `group: historyProjectGroupSchema` to `historyListQuerySchema` and optional `project_id: projectIdSchema` to `historyTaskSummarySchema`. Add these exact channel names to `ipcChannels` and strict request/response entries to `ipcContract`:

```ts
projectCreate: "project:create",
projectPickFolder: "project:pick-folder",
projectList: "project:list",
projectRelocate: "project:relocate",
projectRemove: "project:remove",
projectRename: "project:rename",
projectFilesList: "project-files:list",
projectFilePreview: "project-files:preview",
projectFileReference: "project-files:reference",
projectFileAgentReference: "project-files:agent-reference",
projectFolderOpen: "project-folder:open",
taskRename: "task:rename",
```

File requests use `scope: workspaceFileScopeSchema` rather than accepting a root or path. Other requests use only `project_id`, `task_id`, `node_id`, `cursor`, `display_name`, `selection_id`, and `expected_revision`. `project:pick-folder` takes no path and returns a 5-minute `ProjectFolderSelectionV1`; Main retains the selected canonical path behind the opaque selection ID. `project:create` accepts only that selection ID plus the confirmed display name and consumes the grant exactly once. `project:relocate` takes no path and opens its own trusted picker. `project-files:reference` also takes a prepared `task_id` and returns `projectResourceValueSchema`. Add `project-files:agent-reference`, which takes a scope plus node ID and returns the existing safe `AgentDocumentViewV1` after bounded ingestion.

- [ ] **Step 4: Run focused contracts and the IPC boundary contract**

Run: `pnpm vitest run packages/contracts/test/project.test.ts packages/contracts/test/history.test.ts packages/contracts/test/ipc.test.ts tests/contract/ipc.contract.test.ts`

Expected: PASS with strict unknown-key rejection and no absolute path in successful Renderer values.

- [ ] **Step 5: Commit the public contracts**

```bash
git add packages/contracts/src/project.ts packages/contracts/src/history.ts packages/contracts/src/ipc.ts packages/contracts/src/index.ts packages/contracts/test/project.test.ts packages/contracts/test/history.test.ts packages/contracts/test/ipc.test.ts
git commit -m "feat: add project workspace IPC contracts"
```

## Task 3: Atomic project and task-workspace persistence

**Files:**
- Create: `packages/persistence/src/project-repository.ts`
- Create: `packages/persistence/src/task-workspace-store.ts`
- Modify: `packages/persistence/src/index.ts`
- Test: `packages/persistence/test/project-repository.test.ts`
- Test: `packages/persistence/test/task-workspace-store.test.ts`

**Interfaces:**
- Consumes: `ProjectId`, `TaskId`, `TaskWorkspaceRecordV1`, `taskWorkspaceRecordSchema`, and existing atomic JSON helpers.
- Produces: `ProjectRecordV1`, `ProjectRepository`, `FsProjectRepository`, `TaskWorkspaceStore`, and `FsTaskWorkspaceStore`.

- [ ] **Step 1: Write failing persistence lifecycle tests**

```ts
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, test } from "vitest";
import { FsProjectRepository, FsTaskWorkspaceStore } from "@onepix/persistence";

test("removing a project preserves every user file", async () => {
  const root = await mkdtemp(join(tmpdir(), "onepix-project-root-"));
  const data = await mkdtemp(join(tmpdir(), "onepix-project-data-"));
  await writeFile(join(root, "keep.txt"), "keep", "utf8");
  const repository = new FsProjectRepository(join(data, "projects"));
  await repository.create({
    created_at: "2026-08-12T09:00:00.000Z",
    display_name: "春季新品",
    project_id: "project_01k00000000000000000000000",
    root_path: root,
    schema_version: 1,
    updated_at: "2026-08-12T09:00:00.000Z",
  });
  await repository.remove("project_01k00000000000000000000000", 0);
  expect(await readFile(join(root, "keep.txt"), "utf8")).toBe("keep");
});

test("creates one immutable task workspace artifact", async () => {
  const data = await mkdtemp(join(tmpdir(), "onepix-task-workspace-"));
  const store = new FsTaskWorkspaceStore(join(data, "tasks"));
  const record = {
    created_at: "2026-08-12T09:00:00.000Z",
    display_title: "春季新品短片",
    output_policy: "global" as const,
    schema_version: 1 as const,
    task_id: "task_01k00000000000000000000000",
    updated_at: "2026-08-12T09:00:00.000Z",
  };
  await store.create(record);
  await expect(store.create({ ...record, display_title: "替换" })).rejects.toMatchObject({
    name: "StorageFailure",
  });
  expect(await store.load(record.task_id)).toEqual(record);
});
```

Add a second-project case whose display name differs only by Unicode normalization or surrounding whitespace and assert `create`/`rename` fails with a stable `PROJECT_NAME_CONFLICT` without changing the current record.

- [ ] **Step 2: Run the persistence tests and verify missing classes**

Run: `pnpm vitest run packages/persistence/test/project-repository.test.ts packages/persistence/test/task-workspace-store.test.ts`

Expected: FAIL because both repositories are absent.

- [ ] **Step 3: Implement atomic records with revision guards**

Use this trusted record shape only inside Persistence, Main, and Utility:

```ts
export interface ProjectRecordV1 {
  readonly created_at: string;
  readonly display_name: string;
  readonly project_id: ProjectId;
  readonly root_path: string;
  readonly schema_version: 1;
  readonly updated_at: string;
}

export interface StoredProjectV1 extends ProjectRecordV1 {
  readonly revision: number;
}

export interface ProjectRepository {
  create(record: ProjectRecordV1): Promise<StoredProjectV1>;
  get(projectId: ProjectId): Promise<StoredProjectV1 | undefined>;
  list(): Promise<readonly StoredProjectV1[]>;
  relocate(projectId: ProjectId, rootPath: string, expectedRevision: number, at: string): Promise<StoredProjectV1>;
  remove(projectId: ProjectId, expectedRevision: number): Promise<boolean>;
  rename(projectId: ProjectId, displayName: string, expectedRevision: number, at: string): Promise<StoredProjectV1>;
}

export interface TaskWorkspaceStore {
  create(record: TaskWorkspaceRecordV1): Promise<void>;
  delete(taskId: TaskId): Promise<boolean>;
  load(taskId: TaskId): Promise<TaskWorkspaceRecordV1 | undefined>;
  rename(taskId: TaskId, displayTitle: string, at: string): Promise<TaskWorkspaceRecordV1>;
}
```

Store the project index as a strict `ProjectIndexFile` with `projects: readonly StoredProjectV1[]` and `version: "1.0"` beneath the repository root. Normalize and require absolute `root_path` values at the trusted persistence ingress; reject duplicate IDs, duplicate canonical roots, and duplicate display names after trim plus Unicode NFC normalization. Surface a closed `PROJECT_NAME_CONFLICT` without paths or conflicting record content. Sort by `project_id`, serialize mutations through one promise queue, and use `writeAtomicCanonicalJson`. Store task workspace records at the same owned task directory convention as `FsTaskStore`, under `<tasksRoot>/<task_id>/workspace.json`. `rename` may change only `display_title` and `updated_at`; `project_id` and `output_policy` remain unchanged.

- [ ] **Step 4: Verify round-trip, conflict, malformed JSON, and non-deletion behavior**

Run: `pnpm vitest run packages/persistence/test/project-repository.test.ts packages/persistence/test/task-workspace-store.test.ts packages/persistence/test/task-store.test.ts packages/persistence/test/task-index.test.ts`

Expected: PASS; the existing task persistence tests remain unchanged.

- [ ] **Step 5: Commit persistence**

```bash
git add packages/persistence/src/project-repository.ts packages/persistence/src/task-workspace-store.ts packages/persistence/src/index.ts packages/persistence/test/project-repository.test.ts packages/persistence/test/task-workspace-store.test.ts
git commit -m "feat: persist projects and task workspaces"
```

## Task 4: Confined project/global file service and preview protocol

**Files:**
- Create: `apps/desktop/src/main/project-file-service.ts`
- Create: `apps/desktop/src/main/project-preview-protocol.ts`
- Test: `apps/desktop/test/project-file-service.test.ts`
- Test: `apps/desktop/test/project-preview-protocol.test.ts`

**Interfaces:**
- Consumes: `ProjectRepository`, one trusted onePix global-workspace root, `TaskResourceStore`-compatible import port, bounded Agent document ingestion port, native `shell.openPath`, cryptographic opaque-ID source, and the file projection schemas.
- Produces: `ProjectFileService.list`, `preview`, `reference`, `referenceForAgent`, `openFolder`, `invalidateScope`, and expiring `onepix-project://` preview grants.

- [ ] **Step 1: Write adversarial failing tests**

Create fixtures for a normal file, hidden file, `.onepix` directory, nested directory, symlink to a file outside the root, FIFO/device substitute where supported, a page with 201 entries, and an oversized text file. Assert:

```ts
expect((await service.list({
  cursor: null,
  parent_node_id: null,
  scope: { kind: "project", project_id: project.project_id },
})).items.map(({ relative_path }) => relative_path)).toEqual([
  "brief.txt",
  "素材",
]);
await expect(service.preview(outsideSymlinkNode)).rejects.toMatchObject({
  code: "PROJECT_FILE_UNAVAILABLE",
});
await expect(service.list({
  cursor: null,
  parent_node_id: "project_node_01k00000000000000000000000",
  scope: { kind: "project", project_id: project.project_id },
})).rejects.toMatchObject({ code: "PROJECT_FILE_INVALID_NODE" });
expect((await service.preview(largeTextNode))).toMatchObject({ kind: "unsupported" });
expect(openPath).toHaveBeenCalledWith(canonicalRoot);
```

Repeat the safe listing assertions with `{ kind: "global" }` and prove it resolves only beneath the injected onePix global-workspace root. For a supported image, assert the returned URL uses `onepix-project://`, the protocol returns the granted bytes and media type, a wrong digest or expired grant fails, and no response contains a path. For Agent reference, assert text ingestion uses the selected global/project scope and returns `AgentDocumentViewV1`.

- [ ] **Step 2: Run the adversarial service test**

Run: `pnpm vitest run apps/desktop/test/project-file-service.test.ts apps/desktop/test/project-preview-protocol.test.ts`

Expected: FAIL because `ProjectFileService` does not exist.

- [ ] **Step 3: Implement lazy scans and opaque node grants**

Use these hard limits:

```ts
const MAX_PAGE_SIZE = 200;
const MAX_INDEXED_NODES_PER_PROJECT = 5_000;
const MAX_TEXT_PREVIEW_BYTES = 65_536;
const PRIVATE_NAMES = new Set([".onepix", ".onepix.json"]);
const TEXT_EXTENSIONS = new Set([".json", ".md", ".txt", ".yaml", ".yml"]);
```

For each request, resolve the scope: load the current project revision for a project or use revision 0 for the configured global root, obtain `realpath(root)`, and compare it with the trusted normalized root. Resolve child nodes only from an in-memory grant keyed by `{ scope, scope_revision, node_id }`; never accept a relative path from the Renderer. Use `lstat` before `realpath`, exclude all symbolic links from the projection, permit only regular files and directories, and re-check that `relative(canonicalRoot, candidate)` neither starts with `..` nor becomes absolute. Sort directories before files and then by Unicode label. Encode cursors as an opaque random token mapped to the last emitted sort key and expire grants when the scope revision changes. `reference` opens the already-authorized regular file and streams it into the existing task resource import port. `referenceForAgent` sends supported text/document bytes through the existing bounded Agent ingestion service with `user:global` or `project:<project_id>` scope. `openFolder` calls `shell.openPath(canonicalRoot)` and returns no path.

For supported media, `preview` hashes the authorized file, creates a 5-minute opaque grant, and returns a schema-validated `onepix-project://` URL. `ProjectPreviewProtocol` revalidates preview ID, digest, expiry, current scope revision, file identity, regular-file type, allowed media type, and confinement before opening a bounded read stream. Register the scheme with the same privilege restrictions and response headers used by current preview/history media protocols; never enable generic navigation or arbitrary origins.

Use a closed error type whose messages never contain candidate paths:

```ts
export class ProjectFileServiceError extends Error {
  constructor(
    readonly code:
      | "PROJECT_FILE_INVALID_NODE"
      | "PROJECT_FILE_SCAN_LIMIT"
      | "PROJECT_FILE_UNAVAILABLE",
  ) {
    super("Project file operation failed");
    this.name = "ProjectFileServiceError";
  }
}
```

- [ ] **Step 4: Run service, resource, and security tests**

Run: `pnpm vitest run apps/desktop/test/project-file-service.test.ts apps/desktop/test/project-preview-protocol.test.ts apps/desktop/test/resource-import-service.test.ts apps/desktop/test/security-policy.test.ts`

Expected: PASS; no successful value or error contains an absolute path.

- [ ] **Step 5: Commit the safe file projection**

```bash
git add apps/desktop/src/main/project-file-service.ts apps/desktop/src/main/project-preview-protocol.ts apps/desktop/test/project-file-service.test.ts apps/desktop/test/project-preview-protocol.test.ts
git commit -m "feat: add confined project file projection"
```

## Task 5: Project orchestration, IPC, and Preload API

**Files:**
- Create: `apps/desktop/src/main/project-service.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Test: `apps/desktop/test/project-service.test.ts`
- Test: `apps/desktop/test/ipc-handlers.test.ts`
- Test: `apps/desktop/test/preload-api.test.ts`

**Interfaces:**
- Consumes: `ProjectRepository`, `TaskWorkspaceStore`, `ProjectFileService`, native folder picker, ID/clock sources, and Task 2 IPC schemas.
- Produces: `OnePixApi["project"]`, workspace-aware `task.start`, workspace-aware `batch.start`, and project/task rename methods.

- [ ] **Step 1: Add failing service and boundary tests**

Assert that `pickFolder` opens one native directory picker, derives the folder basename, returns an opaque expiring selection with no path, and treats cancellation as an empty successful value. Assert that `create` consumes that selection exactly once, rejects expiry/replay, canonicalizes the retained root, and persists only after the confirmed display name arrives. Assert that relocate increments the revision, rename does not rename the folder, remove preserves disk contents, and stale `expected_revision` fails with `PROJECT_CONFLICT`. Add Preload tests showing unknown fields are rejected before invoke.

- [ ] **Step 2: Run focused Main and Preload tests**

Run: `pnpm vitest run apps/desktop/test/project-service.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts`

Expected: FAIL because the new dependencies and `OnePixApi.project` are missing.

- [ ] **Step 3: Implement the closed project service and API surface**

Expose exactly this Preload shape:

```ts
project: {
  pickFolder(): Promise<ProjectFolderSelectionV1 | undefined>;
  create(selectionId: string, displayName: string): Promise<RendererProjectSummaryV1>;
  list(): Promise<readonly RendererProjectSummaryV1[]>;
  relocate(projectId: ProjectId, expectedRevision: number): Promise<RendererProjectSummaryV1 | undefined>;
  remove(projectId: ProjectId, expectedRevision: number): Promise<{ readonly removed: boolean }>;
  rename(projectId: ProjectId, displayName: string, expectedRevision: number): Promise<RendererProjectSummaryV1>;
  listFiles(scope: WorkspaceFileScopeV1, parentNodeId: string | null, cursor: string | null): Promise<ProjectFilePageV1>;
  previewFile(scope: WorkspaceFileScopeV1, nodeId: string): Promise<ProjectFilePreviewV1>;
  referenceFile(scope: WorkspaceFileScopeV1, nodeId: string, taskId: TaskId): Promise<{ readonly display_name: string; readonly resource: ResourceRef }>;
  referenceFileForAgent(scope: WorkspaceFileScopeV1, nodeId: string): Promise<AgentDocumentViewV1>;
  openFolder(scope: WorkspaceFileScopeV1): Promise<void>;
  renameTask(taskId: TaskId, displayTitle: string): Promise<TaskWorkspaceRecordV1>;
};
```

Change direct and batch starts to accept the last argument `workspace: TaskWorkspaceSelectionV1`; keep the existing call sites compiling by making the argument optional only during this foundation plan and defaulting it to `{ display_title: "新任务", output_policy: "global" }` inside Preload. The Renderer plan removes this temporary optionality after every creation surface supplies an explicit selection.

Before sending `task.start` or `batch.start` to Utility, resolve the selected project, reject unavailable project output, and create immutable task workspace records. Batch start creates the same binding for the batch root and each child ID. On a synchronous Utility request failure before ownership transfer, delete only the just-created workspace artifacts. Do not delete them after Utility accepts execution.

- [ ] **Step 4: Verify IPC sender policy and API serialization**

Run: `pnpm vitest run apps/desktop/test/project-service.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts apps/desktop/test/sender-policy.test.ts tests/contract/ipc.contract.test.ts`

Expected: PASS; only trusted current frames can call the new channels.

- [ ] **Step 5: Commit Main and Preload integration**

```bash
git add apps/desktop/src/main/project-service.ts apps/desktop/src/main/ipc-handlers.ts apps/desktop/src/main/index.ts apps/desktop/src/preload/api.ts apps/desktop/test/project-service.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts
git commit -m "feat: expose project workspace API"
```

## Task 6: Agent binding and managed project output

**Files:**
- Create: `packages/application/src/task-completion.ts`
- Modify: `packages/application/src/task-coordinator.ts`
- Modify: `packages/application/src/index.ts`
- Modify: `packages/contracts/src/agent.ts`
- Modify: `packages/contracts/src/utility.ts`
- Modify: `apps/desktop/src/utility/agent/service.ts`
- Modify: `apps/desktop/src/utility/agent/execution-start-port.ts`
- Create: `apps/desktop/src/utility/project-output-publisher.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Test: `packages/application/test/task-coordinator.test.ts`
- Test: `apps/desktop/test/utility/agent-service.test.ts`
- Test: `apps/desktop/test/project-output-publisher.test.ts`

**Interfaces:**
- Consumes: immutable `TaskWorkspaceStore`, project repository, `ArtifactStore`,
  append-only `ProjectOutputIntentStore`, the verified `NativeFsGuardClient`, and
  Agent bundle idempotency keys.
- Produces: `TaskCompletionPort`, Agent session-to-workspace binding, durable
  publication intent transitions, and confined atomic project publication.

The final security boundary for this task is the approved native extension in
`2026-08-13-native-project-output-publication.md`. The TypeScript publisher owns
task/project/artifact policy; only the packaged native guard owns project-root
filesystem mutation.

- [ ] **Step 1: Add failing finalization and Agent binding tests**

Add a coordinator test proving the observer buffers `pipeline.completed`, calls `completion.complete(taskId)` once, persists the completed run, and only then journals/publishes the buffered completion. A finalization failure must instead persist a failed run and publish one `pipeline.failed` event; failed/cancelled execution never invokes completion. Add an Agent test proving the workspace selected at plan time is written for the deterministic pipeline task ID before `tasks.start`. Add output tests proving global tasks do not invoke the native guard and project tasks publish one complete tree only beneath `生成结果/<task_id>`. Cover durable `prepared -> committed | retained` intent transitions, exact replay, the 32 fixed staging slots, existing-target no-replace conflicts, project revision/root revalidation after lease acquisition, and retention on every ambiguous helper/process outcome.

- [ ] **Step 2: Run focused completion tests**

Run: `pnpm vitest run packages/application/test/task-coordinator.test.ts apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/project-output-publisher.test.ts`

Expected: FAIL because there is no completion port or Agent workspace binding.

- [ ] **Step 3: Add the optional Application completion port**

```ts
import type { TaskId } from "@onepix/domain";

export interface TaskCompletionPort {
  complete(taskId: TaskId): Promise<void>;
}
```

Add `readonly completion?: TaskCompletionPort` to `TaskCoordinatorDependencies`. Extend `ObserverState` with `pendingCompleted: TaskEventPayloadV1 | undefined`. `#createObserver` stores, but does not journal or publish, a `pipeline.completed` payload; it continues to journal progress, trace, cancelled, and failed payloads immediately. When execution returns `completed`, call `completion.complete(running.task_id)`. On success, persist the completed run and then journal/publish the buffered completion. On failure, map the closed failure to the existing bounded `WORKFLOW_FAILED` error, persist a failed run, discard the buffered completion, and journal/publish one sequenced `pipeline.failed` payload. This makes an unavailable project output an ordinary task failure without exposing two terminal states and without creating a second Pipeline path.

Wrap the Agent planning IPC request as strict `{ request: agentGoalRequestSchema, workspace: taskWorkspaceSelectionSchema }`. Utility stores `{ agent_session_id, bundle_digest, workspace }` after a successful plan. `DesktopAgentExecutionStartPort` receives a narrow dependency:

```ts
readonly workspace: {
  bindBeforeStart(
    idempotencyKey: string,
    taskId: TaskId,
  ): Promise<void>;
};
```

Call `bindBeforeStart(key, taskId)` immediately after deriving `taskId` and before starting a task or batch. The binder resolves the captured Agent selection by bundle digest and creates the same immutable records as direct execution. Reject a changed or missing binding instead of silently switching to global.

Partial Agent Batch binding retains one service-bound, process-local aggregate
of the exact store-issued workspace ownership receipts. Cleanup attempts every
receipt in reverse creation order, removes only terminally resolved ownership,
and preserves retryable ownership for the same deterministic binding. Cleanup
failure is never swallowed; the aggregate and its primary cause never cross the
Renderer/Agent boundary, and plain task IDs cannot recreate deletion authority.

- [ ] **Step 4: Implement confined native publication from repository artifacts**

`ProjectOutputPublisher.complete(taskId)` loads the immutable task workspace and
returns immediately for `global`. For `project`, it loads the still-resolving
project record and ordered `ArtifactStore` records, validates every portable
relative path, byte count, digest, artifact count, duplicate, and the existing
artifact-store budget, then appends a repository-owned protocol `1.1`
publication intent containing the exact project revision, attempt, manifest,
and one fixed slot number. Caller input never supplies a destination or helper
path.

The verified packaged `onepix-fs-guard` acquires the cross-process project lease,
opens the canonical project root, and performs all traversal and mutation
relative to opened directory handles. POSIX uses dirfd-relative no-follow
operations and `renameat2(RENAME_NOREPLACE)` on Linux or
`renameatx_np(RENAME_EXCL)` on macOS; Windows uses reparse-safe handles, file-ID
checks, and a handle-based rename with replacement disabled. The helper creates
and verifies the complete tree inside one of 32 exclusive private slots, flushes
it, and exposes it only through the single atomic no-replace rename to
`生成结果/<task_id>`. Unsupported primitives or filesystem semantics fail
closed; there is no path-based rename or cross-filesystem fallback.

Utility re-reads the project after the helper reports the lease held, streams
each artifact once through the strict bounded protocol, waits for the actual
helper exit, and appends `committed` only for the exact terminal receipt. A
timeout, malformed sequence, process uncertainty, identity mismatch, failed
cleanup, or other ambiguous outcome appends `retained`. Retained staging is
never adopted by name/content and never recursively deleted by a later run; it
consumes its bounded slot until an explicit maintenance action outside automatic
task completion. A missing or unreadable project, exhausted slots, or an
existing target produces one sanitized failure with no global-output fallback.

Project relocation and removal acquire the same lease through a Main-only opaque
guard. Protocol `1.1` sends one sequenced keepalive every 500 ms with at most one
acknowledgment in flight; loss aborts the guard, waits for actual helper exit,
and prevents a new repository mutation. Main re-reads the project and performs
a fresh `verifyActive()` immediately before mutate. This liveness fence proves
the observed acknowledgment, not an OS transaction covering the subsequent
TypeScript repository call.

The design protects against accidental concurrency, stale onePix processes,
filesystem redirection, ordinary replacement races, malformed artifact data,
and untrusted Renderer or model input. It does not claim to defeat an actively
hostile process running continuously as the same operating-system user and
changing directory entries at every syscall boundary. POSIX does not provide a
portable "unlink this name only if it still has inode X" primitive.

- [ ] **Step 5: Run application, Agent, persistence, and output tests**

Run: `pnpm vitest run packages/application/test/task-coordinator.test.ts apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/project-output-publisher.test.ts packages/persistence/test/artifact-store.test.ts`

Expected: PASS; project publication never changes Pipeline execution order or
task JSON authority, and no retained slot is automatically adopted or removed.

- [ ] **Step 6: Commit Agent and output integration**

```bash
git add packages/application/src/task-completion.ts packages/application/src/task-coordinator.ts packages/application/src/index.ts packages/contracts/src/agent.ts packages/contracts/src/utility.ts apps/desktop/src/utility/agent/service.ts apps/desktop/src/utility/agent/execution-start-port.ts apps/desktop/src/utility/project-output-publisher.ts apps/desktop/src/utility/index.ts packages/application/test/task-coordinator.test.ts apps/desktop/test/utility/agent-service.test.ts apps/desktop/test/project-output-publisher.test.ts
git commit -m "feat: bind agent tasks and publish project output"
```

## Task 7: Group-aware History, task lifecycle, and resource usage

**Files:**
- Modify: `apps/desktop/src/utility/history/services.ts`
- Modify: `apps/desktop/src/utility/history/project-history.ts`
- Modify: `packages/contracts/src/history.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Create: `packages/persistence/src/task-resource-usage-store.ts`
- Create: `apps/desktop/src/utility/task-resource-usage.ts`
- Modify: `packages/persistence/src/history-deletion.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Test: `apps/desktop/test/history-services.test.ts`
- Test: `apps/desktop/test/history-workbench.test.tsx`
- Test: `packages/persistence/test/history-deletion.test.ts`
- Test: `packages/persistence/test/task-resource-usage-store.test.ts`
- Test: `apps/desktop/test/task-resource-usage.test.ts`

**Interfaces:**
- Consumes: `HistoryProjectGroupV1`, `TaskWorkspaceStore`, current project IDs
  from `ProjectRepository`, normalized model/media usage observations, monotonic
  Agent/Pipeline lifecycle intervals, and existing History deletion behavior.
- Produces: correctly paginated project/Other History pages, task display-title
  override, strict task resource-usage snapshots, and workspace/usage cleanup on
  deletion.

- [ ] **Step 1: Add failing group and unresolved-project tests**

Build five History bundles: two in project A, one in project B, one with no workspace record, and one bound to a removed project. Assert project A returns two; Other returns the absent and unresolved records; statistics and `total_pages` are computed after group filtering. Assert a renamed workspace title overrides the projected metadata title without changing `task_id`. Assert deleting a task deletes its repository-owned `workspace.json` only after existing History deletion succeeds.

Add strict resource-usage fixtures for a running task, a completed task, a
multi-turn Agent task with a long user-wait gap, a Provider that omits token
usage, and a cache-ineligible Provider. Assert generation requests exclude
transport retries and asynchronous status polling; input/output tokens aggregate
only normalized usage; first-response latency uses the first validated response;
active duration sums monotonic active intervals while excluding
awaiting-user/approval intervals; and cache hit rate has an explicit eligible
denominator. Missing values must remain unavailable rather than becoming zero.

Use a strict V1 Renderer projection equivalent to:

```ts
interface TaskResourceUsageV1 {
  readonly schema_version: 1;
  readonly generation_requests: number;
  readonly input_tokens: number | null;
  readonly output_tokens: number | null;
  readonly token_reporting: "complete" | "partial" | "not_applicable";
  readonly first_response_ms: number | null;
  readonly active_execution_ms: number;
  readonly cache_hits: number | null;
  readonly cache_eligible_lookups: number | null;
}
```

Require safe integers, `cache_hits <= cache_eligible_lookups`, both cache fields
present or both null, and no unknown fields. `partial` means the displayed token
totals are lower bounds because at least one counted invocation omitted usage.
The projection contains no prompts, Provider payloads, prices, credentials,
paths, or transport request identifiers.

- [ ] **Step 2: Run the History tests**

Run: `pnpm vitest run apps/desktop/test/history-services.test.ts apps/desktop/test/task-resource-usage.test.ts packages/persistence/test/task-resource-usage-store.test.ts packages/persistence/test/history-deletion.test.ts`

Expected: FAIL because History does not read workspace records or project
resolution and no durable resource-usage projection exists.

- [ ] **Step 3: Filter before sorting and pagination**

Inject these read-only ports into the Utility History service:

```ts
interface HistoryWorkspaceReader {
  load(taskId: TaskId): Promise<TaskWorkspaceRecordV1 | undefined>;
}

interface HistoryProjectReader {
  get(projectId: ProjectId): Promise<StoredProjectV1 | undefined>;
}
```

Load workspace records for the bounded candidate set, project each summary with optional `project_id`, and apply the requested group before search, sort, statistics, offset, and page size. `other` matches a missing `project_id` or a `project_id` that no longer resolves. A project group matches only exact, currently resolving identity. Imported legacy History has no workspace artifact and therefore matches Other. Use `workspace.display_title` when present.

Persist usage beneath the repository-owned task directory as strict canonical
JSON through an atomic store. Feed it only normalized generation-port outcomes
and reviewed lifecycle transitions. Use a monotonic clock for interval math;
wall-clock timestamps are metadata only. Start or resume an active interval when
Agent/Pipeline work begins, close it before awaiting a new user message,
approval, cancellation, or terminal state, and make replay/idempotency keys
prevent double counting after recovery. Cache observations are accepted only
from reviewed adapters/local caches that report both eligibility and outcome.

Expose one closed `task:resource-usage` request keyed only by `task_id`. History
detail includes the same parsed snapshot so selected completed tasks restore it
without a second authority. Main validates sender/liveness and suppresses stale
responses; Renderer receives no generic metrics or Provider diagnostics API.

- [ ] **Step 4: Preserve deletion ordering**

Extend History deletion with injected workspace and resource-usage cleanup
callbacks. Existing media/task deletion commits first; then remove
`workspace.json` and the usage snapshot. If cleanup fails, return the existing
bounded persistence warning semantics rather than restoring deleted media.
Project removal performs no task deletion and leaves bindings unresolved so
they project into Other.

- [ ] **Step 5: Run History and compatibility coverage**

Run: `pnpm vitest run apps/desktop/test/history-services.test.ts apps/desktop/test/task-resource-usage.test.ts packages/persistence/test/task-resource-usage-store.test.ts packages/persistence/test/history-deletion.test.ts packages/persistence/test/legacy-history-importer.test.ts tests/contract/m2-golden.contract.test.ts`

Expected: PASS; legacy History remains readable and appears in Other.

- [ ] **Step 6: Commit group-aware History**

```bash
git add apps/desktop/src/utility/history/services.ts apps/desktop/src/utility/history/project-history.ts apps/desktop/src/utility/task-resource-usage.ts packages/contracts/src/history.ts packages/contracts/src/ipc.ts packages/persistence/src/task-resource-usage-store.ts packages/persistence/src/history-deletion.ts apps/desktop/src/main/ipc-handlers.ts apps/desktop/test/history-services.test.ts apps/desktop/test/task-resource-usage.test.ts packages/persistence/test/task-resource-usage-store.test.ts packages/persistence/test/history-deletion.test.ts
git commit -m "feat: project task history and resource usage"
```

## Task 8: Foundation verification gate

**Files:**
- Modify only if a verification failure identifies a defect in files already listed by this plan.

**Interfaces:**
- Consumes: every public interface produced by Tasks 1-7.
- Produces: a green foundation ready for the Renderer plan.

- [ ] **Step 1: Run all focused suites together**

Run:

```bash
pnpm vitest run \
  packages/domain/test/project-workspace.test.ts \
  packages/contracts/test/project.test.ts \
  packages/contracts/test/history.test.ts \
  packages/contracts/test/ipc.test.ts \
  packages/persistence/test/project-repository.test.ts \
  packages/persistence/test/task-workspace-store.test.ts \
  packages/persistence/test/task-resource-usage-store.test.ts \
  packages/application/test/task-coordinator.test.ts \
  apps/desktop/test/project-file-service.test.ts \
  apps/desktop/test/project-preview-protocol.test.ts \
  apps/desktop/test/project-service.test.ts \
  apps/desktop/test/project-output-publisher.test.ts \
  apps/desktop/test/task-resource-usage.test.ts \
  apps/desktop/test/history-services.test.ts \
  apps/desktop/test/ipc-handlers.test.ts \
  apps/desktop/test/preload-api.test.ts
```

Expected: PASS.

- [ ] **Step 2: Run static and architecture gates**

Run: `pnpm typecheck && pnpm test:m2 && pnpm migration:scan`

Expected: PASS; no package-boundary or legacy-runtime violation.

- [ ] **Step 3: Build the desktop application**

Run: `pnpm --filter @onepix/desktop build`

Expected: PASS and emits the current Electron bundles without including absolute project paths in Renderer source maps or fixtures.

- [ ] **Step 4: Inspect the final diff for unsafe path exposure**

Run: `git diff --check && rg -n "root_path|absolutePath|showOpenDialog|node:fs" apps/desktop/src/renderer apps/desktop/src/preload`

Expected: `git diff --check` exits 0; matches are absent from Renderer and limited in Preload to type-safe native-operation implementation code with no returned paths.

- [ ] **Step 5: Commit any verification-only correction**

If Tasks 1-7 already pass without a correction, do not create an empty commit. If a correction was required:

```bash
git add packages apps/desktop/src apps/desktop/test
git commit -m "fix: close project workspace foundation gate"
```
