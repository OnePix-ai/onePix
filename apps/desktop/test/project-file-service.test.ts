import { createHash } from "node:crypto";
import {
  link,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  agentDocumentViewSchema,
  projectFilePageSchema,
  projectFilePreviewSchema,
  projectResourceValueSchema,
  type AgentDocumentViewV1,
  type WorkspaceFileScopeV1,
} from "@onepix/contracts";
import { resourceRefSchema, type ResourceRef } from "@onepix/domain";
import type {
  ProjectRepository,
  StoredProjectV1,
  TaskResourceImportSource,
} from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ProjectFileService,
  ProjectFileServiceError,
} from "../src/main/project-file-service.js";
import { ProjectPreviewProtocol } from "../src/main/project-preview-protocol.js";

const PROJECT_ID = "project_01k00000000000000000000000";
const TASK_ID = "task_01k00000000000000000000000";
const PNG = Uint8Array.from(Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
));

function project(rootPath: string, revision = 0): StoredProjectV1 {
  return Object.freeze({
    created_at: "2026-08-13T00:00:00.000Z",
    display_name: "Launch",
    project_id: PROJECT_ID,
    revision,
    root_path: rootPath,
    schema_version: 1,
    updated_at: "2026-08-13T00:00:00.000Z",
  });
}

describe("ProjectFileService", () => {
  let temporaryRoot = "";
  let projectRoot = "";
  let globalRoot = "";
  let currentProject: StoredProjectV1;
  let now = Date.parse("2026-08-13T00:00:00.000Z");
  let nextNode = 0;
  let nextCursor = 0;
  let nextPreview = 0;
  let imported: { readonly source: TaskResourceImportSource; readonly taskId: string }[];
  let ingested: Array<{
    readonly bytes: Uint8Array;
    readonly display_name: string;
    readonly scope: string;
  }>;
  const openPath = vi.fn(async () => "");

  beforeEach(async () => {
    temporaryRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-project-files-")));
    projectRoot = join(temporaryRoot, "project");
    globalRoot = join(temporaryRoot, "global");
    await mkdir(join(projectRoot, "素材"), { recursive: true });
    await mkdir(globalRoot);
    await mkdir(join(projectRoot, ".onepix"));
    await writeFile(join(projectRoot, "brief.txt"), "Project brief");
    await writeFile(join(projectRoot, ".hidden.txt"), "hidden");
    await writeFile(join(projectRoot, ".onepix.json"), "{}");
    await writeFile(join(projectRoot, ".onepix", "private.txt"), "private");
    await writeFile(join(projectRoot, "素材", "frame.png"), PNG);
    await writeFile(join(globalRoot, "brief.txt"), "Global brief");
    await mkdir(join(globalRoot, "素材"));
    currentProject = project(projectRoot);
    now = Date.parse("2026-08-13T00:00:00.000Z");
    nextNode = 0;
    nextCursor = 0;
    nextPreview = 0;
    imported = [];
    ingested = [];
    openPath.mockClear();
  });

  afterEach(async () => {
    await rm(temporaryRoot, { force: true, recursive: true });
    vi.restoreAllMocks();
  });

  function repository(): ProjectRepository {
    return {
      create: vi.fn(),
      get: vi.fn(async (projectId) =>
        projectId === PROJECT_ID ? currentProject : undefined
      ),
      list: vi.fn(async () => [currentProject]),
      relocate: vi.fn(),
      remove: vi.fn(),
      rename: vi.fn(),
    };
  }

  function id(prefix: string, value: number): string {
    return `${prefix}_${value.toString(36).padStart(26, "0")}`;
  }

  function harness() {
    const projects = repository();
    const previewProtocol = new ProjectPreviewProtocol({
      clock: { now: () => new Date(now) },
      globalWorkspaceRoot: globalRoot,
      nextPreviewId: () => id("project_preview", nextPreview++),
      projects,
    });
    const service = new ProjectFileService({
      agentDocuments: {
        ingest: async (input) => {
          ingested.push(input);
          return agentDocumentViewSchema.parse({
            display_label: input.display_name,
            document_id: `doc_${"d".repeat(32)}`,
            scope: input.scope === "user:global"
              ? { id: "global", kind: "user" }
              : { id: PROJECT_ID, kind: "project" },
            source_sha256: createHash("sha256").update(input.bytes).digest("hex"),
          });
        },
      },
      globalWorkspaceRoot: globalRoot,
      nextCursorId: () => id("project_cursor", nextCursor++),
      nextNodeId: () => id("project_node", nextNode++),
      previewProtocol,
      projects,
      resources: {
        import: async (taskId, source) => {
          imported.push({ source, taskId });
          await source.assertIdentity();
          const metadata = await source.handle.stat();
          const bytes = new Uint8Array(metadata.size);
          await source.handle.read(bytes, 0, bytes.byteLength, 0);
          await source.assertIdentity();
          return resourceRefSchema.parse({
            digest: createHash("sha256").update(bytes).digest("hex"),
            id: `res_${"r".repeat(26)}`,
            schema_version: 1,
            task_id: taskId,
          });
        },
      },
      shell: { openPath },
    });
    return { previewProtocol, service };
  }

  async function list(
    service: ProjectFileService,
    scope: WorkspaceFileScopeV1 = { kind: "project", project_id: PROJECT_ID },
    parentNodeId: string | null = null,
    cursor: string | null = null,
  ) {
    return service.list({ cursor, parent_node_id: parentNodeId, scope });
  }

  it("projects only safe visible regular files and directories in both scopes", async () => {
    const outside = join(temporaryRoot, "outside.txt");
    await writeFile(outside, "outside");
    await symlink(outside, join(projectRoot, "outside-link.txt"));
    await link(outside, join(projectRoot, "outside-hard.txt"));
    const { service } = harness();

    const projectPage = await list(service);
    const globalPage = await list(service, { kind: "global" });

    expect(projectFilePageSchema.parse(projectPage).items.map(({ relative_path }) => relative_path))
      .toEqual(["素材", "brief.txt"]);
    expect(globalPage.items.map(({ relative_path }) => relative_path))
      .toEqual(["素材", "brief.txt"]);
    expect(JSON.stringify([projectPage, globalPage])).not.toContain(temporaryRoot);
  });

  it("sorts directories before files and paginates 201 entries with opaque bound cursors", async () => {
    await rm(join(projectRoot, ".hidden.txt"));
    await rm(join(projectRoot, "brief.txt"));
    for (let index = 0; index < 200; index += 1) {
      await writeFile(join(projectRoot, `file-${String(index).padStart(3, "0")}.txt`), "x");
    }
    const { service } = harness();

    const first = await list(service);
    expect(first.items).toHaveLength(200);
    expect(first.items[0]?.relative_path).toBe("素材");
    expect(first.cursor).toMatch(/^project_cursor_[a-z0-9]{26}$/u);
    const second = await list(service, { kind: "project", project_id: PROJECT_ID }, null, first.cursor);
    expect(second.items.map(({ relative_path }) => relative_path)).toEqual(["file-199.txt"]);
    expect(second.cursor).toBeNull();

    await expect(list(service, { kind: "global" }, null, first.cursor))
      .rejects.toMatchObject({ code: "PROJECT_FILE_INVALID_NODE" });
  });

  it("binds directory and file node grants to the exact scope revision", async () => {
    const { service } = harness();
    const root = await list(service);
    const directory = root.items.find(({ kind }) => kind === "directory")!;
    expect((await list(service, undefined, directory.node_id)).items[0]?.relative_path)
      .toBe("素材/frame.png");

    currentProject = project(projectRoot, 1);
    await expect(service.preview({
      node_id: directory.node_id,
      scope: { kind: "project", project_id: PROJECT_ID },
    })).rejects.toMatchObject({ code: "PROJECT_FILE_INVALID_NODE" });
    await expect(list(service, undefined, `project_node_${"z".repeat(26)}`))
      .rejects.toMatchObject({ code: "PROJECT_FILE_INVALID_NODE" });
  });

  it("returns bounded text, unsupported large text, and an expiring media URL without paths", async () => {
    await writeFile(join(projectRoot, "large.md"), "x".repeat(65_537));
    const { service } = harness();
    const root = await list(service);
    const brief = root.items.find(({ relative_path }) => relative_path === "brief.txt")!;
    const large = root.items.find(({ relative_path }) => relative_path === "large.md")!;
    const directory = root.items.find(({ kind }) => kind === "directory")!;
    const image = (await list(service, undefined, directory.node_id)).items[0]!;

    expect(projectFilePreviewSchema.parse(await service.preview({
      node_id: brief.node_id,
      scope: { kind: "project", project_id: PROJECT_ID },
    }))).toMatchObject({ kind: "text", text: "Project brief" });
    expect(await service.preview({
      node_id: large.node_id,
      scope: { kind: "project", project_id: PROJECT_ID },
    })).toMatchObject({ kind: "unsupported" });
    const media = await service.preview({
      node_id: image.node_id,
      scope: { kind: "project", project_id: PROJECT_ID },
    });
    expect(media).toMatchObject({ kind: "media", media_type: "image/png" });
    expect(media.kind === "media" ? media.url : "").toMatch(/^onepix-project:\/\//u);
    expect(JSON.stringify(media)).not.toContain(projectRoot);
  });

  it("rejects link and hard-link replacement before preview or reference", async () => {
    const { service } = harness();
    const root = await list(service);
    const brief = root.items.find(({ relative_path }) => relative_path === "brief.txt")!;
    const outside = join(temporaryRoot, "outside.txt");
    await writeFile(outside, "outside");
    await rename(join(projectRoot, "brief.txt"), join(projectRoot, "brief-original.txt"));
    await symlink(outside, join(projectRoot, "brief.txt"));

    await expect(service.preview({
      node_id: brief.node_id,
      scope: { kind: "project", project_id: PROJECT_ID },
    })).rejects.toMatchObject({ code: "PROJECT_FILE_UNAVAILABLE" });

    await rm(join(projectRoot, "brief.txt"));
    await link(outside, join(projectRoot, "brief.txt"));
    await expect(service.reference({
      node_id: brief.node_id,
      scope: { kind: "project", project_id: PROJECT_ID },
      task_id: TASK_ID,
    })).rejects.toMatchObject({ code: "PROJECT_FILE_UNAVAILABLE" });
  });

  it("streams an authorized file into the task resource port and returns only a ResourceRef", async () => {
    const { service } = harness();
    const directory = (await list(service)).items.find(({ kind }) => kind === "directory")!;
    const image = (await list(service, undefined, directory.node_id)).items[0]!;

    const result = await service.reference({
      node_id: image.node_id,
      scope: { kind: "project", project_id: PROJECT_ID },
      task_id: TASK_ID,
    });

    expect(projectResourceValueSchema.parse(result)).toMatchObject({ display_name: "frame.png" });
    expect((result.resource as ResourceRef).task_id).toBe(TASK_ID);
    expect(imported).toHaveLength(1);
    expect(imported[0]?.source.displayName).toBe("frame.png");
    expect(JSON.stringify(result)).not.toContain(projectRoot);
  });

  it.each([
    [{ kind: "global" } as const, "user:global"],
    [{ kind: "project", project_id: PROJECT_ID } as const, `project:${PROJECT_ID}`],
  ])("ingests an authorized document with its selected %o scope", async (scope, expectedScope) => {
    const { service } = harness();
    const brief = (await list(service, scope)).items.find(({ relative_path }) => relative_path === "brief.txt")!;

    const result = await service.referenceForAgent({ node_id: brief.node_id, scope });

    expect(agentDocumentViewSchema.parse(result) satisfies AgentDocumentViewV1).toStrictEqual(result);
    expect(ingested).toHaveLength(1);
    expect(ingested[0]).toMatchObject({ display_name: "brief.txt", scope: expectedScope });
    expect(JSON.stringify(result)).not.toContain(temporaryRoot);
  });

  it("opens only the canonical selected scope root and returns no path", async () => {
    const { service } = harness();

    await expect(service.openFolder({ kind: "project", project_id: PROJECT_ID }))
      .resolves.toBeUndefined();
    expect(openPath).toHaveBeenCalledWith(await realpath(projectRoot));
    await expect(service.openFolder({ kind: "global" })).resolves.toBeUndefined();
    expect(openPath).toHaveBeenLastCalledWith(await realpath(globalRoot));
  });

  it("uses closed errors that never disclose a root or candidate path", async () => {
    const { service } = harness();
    currentProject = project(join(temporaryRoot, "missing"));

    const error = await list(service).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProjectFileServiceError);
    expect(error).toMatchObject({ code: "PROJECT_FILE_UNAVAILABLE" });
    expect((error as Error).message).toBe("Project file operation failed");
    expect(JSON.stringify(error)).not.toContain(temporaryRoot);
  });

  it("rejects a root replacement that keeps the same project revision", async () => {
    const { service } = harness();
    await list(service);
    const original = join(temporaryRoot, "project-original");
    await rename(projectRoot, original);
    await mkdir(projectRoot);
    await writeFile(join(projectRoot, "replacement.txt"), "replacement");

    await expect(list(service)).rejects.toMatchObject({
      code: "PROJECT_FILE_UNAVAILABLE",
    });
  });

  it("never reuses an opaque node ID after scope invalidation", async () => {
    await rm(join(projectRoot, ".hidden.txt"));
    await rm(join(projectRoot, ".onepix.json"));
    await rm(join(projectRoot, ".onepix"), { recursive: true });
    await rm(join(projectRoot, "素材"), { recursive: true });
    const projects = repository();
    const previewProtocol = new ProjectPreviewProtocol({
      globalWorkspaceRoot: globalRoot,
      nextPreviewId: () => `project_preview_${"p".repeat(26)}`,
      projects,
    });
    const repeatedId = `project_node_${"n".repeat(26)}`;
    const service = new ProjectFileService({
      agentDocuments: { ingest: vi.fn() },
      globalWorkspaceRoot: globalRoot,
      nextCursorId: () => `project_cursor_${"c".repeat(26)}`,
      nextNodeId: () => repeatedId,
      previewProtocol,
      projects,
      resources: { import: vi.fn() },
      shell: { openPath },
    });
    await list(service);
    service.invalidateScope({ kind: "project", project_id: PROJECT_ID });

    await expect(list(service)).rejects.toMatchObject({
      code: "PROJECT_FILE_UNAVAILABLE",
    });
  });

  it("skips unsafe control-character labels without failing the safe projection", async () => {
    await writeFile(join(projectRoot, "bad\nname.txt"), "bad");
    const { service } = harness();

    const page = await list(service);

    expect(page.items.map(({ relative_path }) => relative_path))
      .toEqual(["素材", "brief.txt"]);
  });
});
