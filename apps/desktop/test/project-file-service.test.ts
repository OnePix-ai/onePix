import {NativeSourceClient} from "../../../packages/node-engine/src/internal/native-fs-guard/source-client.js";
import {testRecordLeaseResolver} from "../../../tests/support/configure-record-lease.js";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  type FileHandle,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import {
  agentDocumentViewSchema,
  projectFilePageSchema,
  projectFilePreviewSchema,
  projectResourceValueSchema,
  type AgentDocumentViewV1,
  type WorkspaceFileScopeV1,
} from "@onepix/contracts";
import { resourceRefSchema, type ResourceRef } from "@onepix/domain";
import { MAX_TASK_RESOURCE_BYTES, TaskResourceStore } from "@onepix/persistence";
import type {
  ProjectRepository,
  StoredProjectV1,
  TaskResourceImportSource,
} from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createProjectDirectoryScanLimiter,
  ProjectFileService,
  ProjectFileServiceError,
} from "../src/main/project-file-service.js";
import { ProjectPreviewProtocol } from "../src/main/project-preview-protocol.js";

const nativeSource=new NativeSourceClient(testRecordLeaseResolver);
let originalProjectIdentity="";
let globalRootIdentity="";
const PROJECT_ID = "project_01k00000000000000000000000";
const TASK_ID = "task_01k00000000000000000000000";
const PNG = Uint8Array.from(Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
));
const execFileAsync = promisify(execFile);

function project(rootPath: string, revision = 0): StoredProjectV1 {
  return Object.freeze({
    created_at: "2026-08-13T00:00:00.000Z",
    display_name: "Launch",
    project_id: PROJECT_ID,
    revision,
    root_path: rootPath,
    root_identity:originalProjectIdentity,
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
    originalProjectIdentity=await nativeSource.root(projectRoot);globalRootIdentity=await nativeSource.root(globalRoot);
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
    // Preserve original fixture bytes, including failures.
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

  it("checks exact existing path spelling without reading bytes while allowing genuinely new paths", async () => {
    const { service } = harness();
    const scope = { kind: "project" as const, project_id: PROJECT_ID };
    await writeFile(join(projectRoot, "CaseTarget.txt"), "protected");
    await expect(service.assertPermissionPathSpelling(scope, "CaseTarget.txt")).resolves.toBeUndefined();
    await expect(service.assertPermissionPathSpelling(scope, "new/future.txt")).resolves.toBeUndefined();
    const aliasExists = await lstat(join(projectRoot, "casetarget.txt")).then(() => true, error => { if (error.code === "ENOENT") return false; throw error; });
    if (aliasExists) await expect(service.assertPermissionPathSpelling(scope, "casetarget.txt")).rejects.toThrow();
    else await expect(service.assertPermissionPathSpelling(scope, "casetarget.txt")).resolves.toBeUndefined();
    await symlink(join(projectRoot, "CaseTarget.txt"), join(projectRoot, "linked.txt"));
    await expect(service.assertPermissionPathSpelling(scope, "linked.txt")).rejects.toThrow();
  });

  it("binds Agent listing cursors to their requested parent and skips denied search subtrees", async () => {
    const { service } = harness();
    const scope = { kind: "project" as const, project_id: PROJECT_ID };
    await mkdir(join(projectRoot, "private"));
    await writeFile(join(projectRoot, "private", "secret.txt"), "secret");
    await mkdir(join(projectRoot, "private", "allowed"));
    await writeFile(join(projectRoot, "private", "allowed", "public.txt"), "explicitly allowed");
    await writeFile(join(projectRoot, "public.txt"), "public");
    await Promise.all(Array.from({ length: 201 }, (_, i) => writeFile(join(projectRoot, "素材", `${String(i).padStart(3, "0")}.txt`), "file")));
    const root = await service.list({ scope, parent_node_id: null, cursor: null });
    const folder = root.items.find(item => item.relative_path === "素材")!;
    const page = await service.list({ scope, parent_node_id: folder.node_id, cursor: null });
    expect(page.cursor).not.toBeNull();
    await expect(service.list({ scope, parent_node_id: null, cursor: page.cursor }, { parent_path: "", allowsPath: path => path !== "private" })).rejects.toThrow();
    const allowsPath = (path: string) => path !== "private" && !path.startsWith("private/") && path !== "brief.txt";
    const visible = await service.list({ scope, parent_node_id: null, cursor: null }, { parent_path: "", allowsPath });
    expect(visible.items.map(item => item.relative_path)).toEqual(["素材", "public.txt"]);
    const search = await service.searchRelative({ scope, relative_path: "", query: "secret", max_entries: 5000, max_results: 10, allowsPath });
    expect(search.matches).toEqual([]);
    expect(search.visited).toBe(204);
    const allowChild = (path: string) => allowsPath(path) || path === "private/allowed" || path.startsWith("private/allowed/");
    const exceptions = await service.searchRelative({ scope, relative_path: "", query: "public", max_entries: 5000, max_results: 10, allowsPath: allowChild, canTraverse: path => path === "private" });
    expect(exceptions.matches.map(item => item.relative_path)).toEqual(["public.txt", "private/allowed/public.txt"]);
    expect(exceptions.visited).toBe(206);
    // Exercise the real Agent entry as well: omitting either Host predicate would
    // expose the private sibling or make the explicitly readable child disappear.
    const { WorkspaceHost } = await import("../src/main/workspace-host.js");
    const { workspaceOperationEvidenceFixture } = await import("../../../tests/support/workspace-operation-evidence-fixture.js");
    const rootDescriptor = await service.workspaceRoot(scope);
    const host = new WorkspaceHost({ files: service, evidence: workspaceOperationEvidenceFixture(), native: {} as never, now: () => 0,
      authenticate: async request => ({ scope, operation_id: createHash("sha256").update(JSON.stringify(request.command)).digest("hex"), lease_id: PROJECT_ID,
        grant: { schema_version: 1, grant_id: "grant_search_acl", root_id: "root_project", root_identity: rootDescriptor.root_identity, root_revision: rootDescriptor.revision, session_id: "creation_search_acl", task_id: TASK_ID,
          readable_prefixes: [""], writable_prefixes: [], path_permissions: [{ schema_version: 1, path: "private", read: false }, { schema_version: 1, path: "private/allowed", read: true }, { schema_version: 1, path: "brief.txt", read: false }],
          operations: ["search"], expires_at: "2050-01-01T00:00:00.000Z", revision: 1, max_operations: 8, max_bytes: 1024 } }) });
    const searchCommand = { schema_version: 1, root_id: "root_project", operation: "search", path: "", max_entries: 5000, max_results: 10 };
    expect(await host.execute({ session_id: "creation_search_acl", action_id: "public_search", command: { ...searchCommand, query: "public" } }, new AbortController().signal)).toMatchObject({ matches: [{ relative_path: "public.txt" }, { relative_path: "private/allowed/public.txt" }] });
    expect(await host.execute({ session_id: "creation_search_acl", action_id: "secret_search", command: { ...searchCommand, query: "secret" } }, new AbortController().signal)).toMatchObject({ matches: [] });
  });

  function harness(serviceOverrides: Record<string, unknown> = {}) {
    const projects = repository();
    const previewProtocol = new ProjectPreviewProtocol({
      clock: { now: () => new Date(now) },
      globalWorkspaceRoot: globalRoot,nativeSource,globalRootIdentity,
      nextPreviewId: () => id("project_preview", nextPreview++),
      projects,
    });
    const service = new ProjectFileService({
      agentDocuments: {
        deleteIfOwned: async () => false,
        ingest: async (input) => {
          ingested.push(input);
          return { ownership: Object.freeze({}), view: agentDocumentViewSchema.parse({
            display_label: input.display_name,
            document_id: `doc_${"d".repeat(32)}`,
            scope: input.scope === "user:global"
              ? { id: "global", kind: "user" }
              : { id: PROJECT_ID, kind: "project" },
            source_sha256: createHash("sha256").update(input.bytes).digest("hex"),
          }) };
        },
      },
      globalWorkspaceRoot: globalRoot,nativeSource,globalRootIdentity,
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
      ...serviceOverrides,
    } as ConstructorParameters<typeof ProjectFileService>[0]);
    return { previewProtocol, service };
  }

  it.each([
    { name: "scene.mp4", mime: "video/mp4", header: Buffer.from([0, 0, 0, 0, ...Buffer.from("ftypisom")]) },
    { name: "photo.tiff", mime: "image/tiff", header: Buffer.from([0x49, 0x49, 0x2a, 0]) },
  ])("imports workspace-authorized $name above the ordinary attachment limit with its original digest and byte grant", async ({ name, mime, header }) => {
    const resources = new TaskResourceStore(join(temporaryRoot, "tasks"));
    const { service } = harness({resources});
    const bytes = Buffer.alloc(MAX_TASK_RESOURCE_BYTES + 1024);
    header.copy(bytes);
    const digest = createHash("sha256").update(bytes).digest("hex");
    await writeFile(join(projectRoot, name), bytes);
    const scope = {kind:"project", project_id:PROJECT_ID} as const;
    const node = (await service.list({scope, parent_node_id:null, cursor:null})).items.find(row => row.relative_path === name)!;
    const request = {scope, node_id:node.node_id, task_id:TASK_ID};
    const admit = vi.fn(async () => {});
    const boundary = {expectedSha256:digest, maxBytes:bytes.length, admit};

    // Native verify hashes the whole file. Reads already recheck the held path chain for every chunk.
    const openFile = nativeSource.openFile.bind(nativeSource);
    vi.spyOn(nativeSource, "openFile").mockImplementation(async request => {
      const file = await openFile(request);
      let fullChecks = 0;
      return {...file, verify: async () => {
        if (++fullChecks > 20) throw Error("rehashing the entire video for each chunk");
        await file.verify();
      }};
    });

    await expect(service.reference(request)).rejects.toThrow();
    await expect(service.reference(request, {...boundary, maxBytes:bytes.length-1})).rejects.toThrow();
    await expect(service.reference(request, {...boundary, expectedSha256:"a".repeat(64)})).rejects.toThrow();
    const direct = await service.reference(request, {purpose:mime.startsWith("video/") ? "wan-video" : "happywan"});
    expect(direct.resource.digest).toBe(digest);
    if (mime === "video/mp4") {
      await expect(service.reference(request, {purpose:"qwen-vision"})).resolves.toEqual(direct);
    } else {
      await expect(service.reference(request, {purpose:"qwen-vision"})).rejects.toThrow();
    }
    const result = await service.reference(request, boundary);
    expect(result).toMatchObject({display_name:name,resource:{task_id:TASK_ID,digest}});
    expect(admit).toHaveBeenCalled();
    await resources.withStream(result.resource, async file => {
      expect(file.mediaType).toBe(mime);
      expect(file.size).toBe(bytes.length);
      const hash = createHash("sha256");
      for await (const chunk of file.chunks) hash.update(chunk);
      expect(hash.digest("hex")).toBe(digest);
    });
  }, 60_000);

  it("keeps private onePix storage outside both new and previously registered project grants", async () => {
    const appRoot = join(temporaryRoot, ".onepix");
    const dataRoot = join(appRoot, "data");
    const packageRoot = join(dataRoot, "tasks", TASK_ID);
    const workspace = join(dataRoot, "workspace");
    await Promise.all([mkdir(packageRoot, { recursive: true }), mkdir(workspace, { recursive: true })]);
    const { service } = harness({ privateAppRoot: appRoot, globalWorkspaceRoot: workspace });
    await expect(service.registerRoot(projectRoot)).resolves.toBe(originalProjectIdentity);
    await expect(service.registerRoot(workspace)).resolves.toBe(await nativeSource.root(workspace));
    await expect(service.registerRoot(dataRoot)).rejects.toMatchObject({code:"PROJECT_FILE_UNAVAILABLE"});
    await expect(service.registerRoot(packageRoot)).rejects.toMatchObject({code:"PROJECT_FILE_UNAVAILABLE"});
    currentProject = { ...currentProject, root_path: packageRoot, root_identity: await nativeSource.root(packageRoot) };
    await expect(service.workspaceRoot({kind:"project",project_id:PROJECT_ID})).rejects.toMatchObject({code:"PROJECT_FILE_UNAVAILABLE"});
  });

  async function list(
    service: ProjectFileService,
    scope: WorkspaceFileScopeV1 = { kind: "project", project_id: PROJECT_ID },
    parentNodeId: string | null = null,
    cursor: string | null = null,
  ) {
    return service.list({ cursor, parent_node_id: parentNodeId, scope });
  }

  it("resolves relative stat and ranged text through the existing panel authority", async () => {
    const { service } = harness();
    const scope = { kind: "project", project_id: PROJECT_ID } as const;
    const panel = await list(service, scope);
    const stat = await service.statRelative({ scope, relative_path: "brief.txt" });
    expect(stat.node.node_id).toBe(panel.items.find((node) => node.label === "brief.txt")?.node_id);
    expect(stat.sha256).toBe(createHash("sha256").update("Project brief").digest("hex"));
    expect(await service.readRelativeText({ scope, relative_path: "brief.txt", offset: 8, length: 5 }))
      .toMatchObject({ text: "brief", offset: 8, byte_length: 5, total_bytes: 13, sha256: stat.sha256 });
    expect(await service.readRelativeText({ scope: { kind: "global" }, relative_path: "brief.txt", offset: 0, length: 6 }))
      .toMatchObject({ text: "Global", total_bytes: 12 });
  });

  it.each([1, 2, 5])("pages Chinese and emoji losslessly with a %i-byte request", async length => {
    const source = "\uFEFF中文🙂A𠮷\uFEFF文", bytes = Buffer.from(source);
    await writeFile(join(projectRoot, "multilingual.txt"), bytes);
    const { service } = harness(), scope = { kind: "project", project_id: PROJECT_ID } as const;
    let offset = 0, joined = "", pages = 0;
    while (offset < bytes.length) {
      const page = await service.readRelativeText({ scope, relative_path: "multilingual.txt", offset, length });
      expect(page.offset).toBe(offset);
      expect(page.byte_length).toBe(Buffer.byteLength(page.text));
      expect(page.byte_length).toBeGreaterThan(0);
      expect(page.byte_length).toBeLessThanOrEqual(Math.max(length, 4));
      expect(page).toMatchObject({ total_bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
      joined += page.text; offset += page.byte_length;
      expect(++pages).toBeLessThanOrEqual(source.length);
    }
    expect(joined).toBe(source); expect(offset).toBe(bytes.length);
    expect(await service.readRelativeText({ scope, relative_path: "multilingual.txt", offset, length }))
      .toMatchObject({ text: "", byte_length: 0, offset: bytes.length });
    await expect(service.readRelativeText({ scope, relative_path: "multilingual.txt", offset: 1, length }))
      .rejects.toBeInstanceOf(ProjectFileServiceError);
  });

  it("rejects malformed and unsafe Unicode pages and source changes during held-file read", async () => {
    const { service } = harness(), scope = { kind: "project", project_id: PROJECT_ID } as const;
    for (const bytes of [Buffer.from([0xc0, 0xaf]), Buffer.from([0xed, 0xa0, 0x80]), Buffer.from([0xe4, 0xb8]), Buffer.from([0xff]), Buffer.from("\u0001"), Buffer.from("\u0085")]) {
      await writeFile(join(projectRoot, "bad-page.txt"), bytes);
      await expect(service.readRelativeText({ scope, relative_path: "bad-page.txt", offset: 0, length: 1 }))
        .rejects.toBeInstanceOf(ProjectFileServiceError);
      service.invalidatePaths(scope, ["bad-page.txt"]);
    }
    await writeFile(join(projectRoot, "changing.txt"), "Original");
    const originalOpen = nativeSource.openFile.bind(nativeSource); let changed = false;
    vi.spyOn(nativeSource, "openFile").mockImplementation(async request => {
      const reader = await originalOpen(request);
      return { ...reader, read: async (...args: Parameters<typeof reader.read>) => {
        const result = await reader.read(...args);
        if (!changed) { changed = true; await writeFile(join(projectRoot, "changing.txt"), "Modified"); }
        return result;
      } };
    });
    await expect(service.readRelativeText({ scope, relative_path: "changing.txt", offset: 0, length: 3 }))
      .rejects.toBeInstanceOf(ProjectFileServiceError);
    expect(changed).toBe(true);
  });

  it("retains an unrelated directory cursor while retiring the changed parent cursor", async () => {
    const { service } = harness();
    const scope = { kind: "project", project_id: PROJECT_ID } as const;
    for (const name of ["A", "B"]) {
      await mkdir(join(projectRoot, name));
      await Promise.all(Array.from({ length: 201 }, (_, index) => writeFile(join(projectRoot, name, `${index.toString().padStart(3, "0")}.txt`), "text")));
    }
    const root = await list(service, scope), a = root.items.find(node => node.label === "A")!, b = root.items.find(node => node.label === "B")!;
    const firstA = await list(service, scope, a.node_id), firstB = await list(service, scope, b.node_id);
    service.invalidatePaths(scope, ["A/000.txt"]);
    await expect(list(service, scope, null, firstA.cursor)).rejects.toBeInstanceOf(ProjectFileServiceError);
    expect((await list(service, scope, null, firstB.cursor)).items).toHaveLength(1);
  });

  it("bounds whole-source digest work for tiny ranges and observes cancellation within hashing", async () => {
    const { service } = harness(); const scope = { kind: "project", project_id: PROJECT_ID } as const;
    await expect(service.statRelative({ scope, relative_path: "brief.txt", max_bytes: 4 })).rejects.toBeInstanceOf(ProjectFileServiceError);
    await expect(service.readRelativeText({ scope, relative_path: "brief.txt", offset: 0, length: 1, max_bytes: 4 })).rejects.toBeInstanceOf(ProjectFileServiceError);
    const { open } = await import("node:fs/promises");
    const handle = await open(join(projectRoot, "cancel.txt"), "w+"); await handle.truncate(262144);
    const controller = new AbortController(); let digestReads = 0;
    const originalOpen = nativeSource.openFile.bind(nativeSource);
    const spy = vi.spyOn(nativeSource, "openFile").mockImplementation(async request => {
      expect(request.signal).toBe(controller.signal);
      const reader=await originalOpen(request);
      return {...reader,read:async(...args:Parameters<typeof reader.read>)=>{const result=await reader.read(...args);digestReads++;controller.abort();return result;}};
    });
    try { await expect(service.statRelative({ scope, relative_path: "cancel.txt", max_bytes: 262144, signal: controller.signal })).rejects.toBeInstanceOf(ProjectFileServiceError); expect(digestReads).toBe(1); }
    finally { spy.mockRestore(); await handle.close(); }
  });

  it("invalidates only changed path identities while retaining unaffected discovery nodes", async () => {
    const { service } = harness();
    const scope = { kind: "project", project_id: PROJECT_ID } as const;
    await writeFile(join(projectRoot, "untouched.txt"), "untouched");
    const before = await list(service, scope);
    const original = before.items.find(node => node.relative_path === "brief.txt")!;
    const untouched = before.items.find(node => node.relative_path === "untouched.txt")!;
    await writeFile(join(projectRoot, "brief.txt"), "changed original");
    service.invalidatePaths(scope, ["brief.txt"]);
    const after = await list(service, scope);
    expect(after.items.find(node => node.relative_path === "brief.txt")?.node_id).not.toBe(original.node_id);
    expect(after.items.find(node => node.relative_path === "untouched.txt")?.node_id).toBe(untouched.node_id);
    await expect(service.preview({ scope, node_id: original.node_id })).rejects.toBeInstanceOf(ProjectFileServiceError);
  });

  it("reports a confirmed missing workspace path without treating filtered entries as missing", async () => {
    const { service } = harness();
    const scope = { kind: "project", project_id: PROJECT_ID } as const;
    const missing = { scope, relative_path: "missing.txt" };
    await expect(service.readRelativeText({ ...missing, offset:0, length:16 })).rejects.toMatchObject({code:"PROJECT_FILE_NOT_FOUND"});
    await expect(service.statRelative(missing)).rejects.toMatchObject({code:"PROJECT_FILE_NOT_FOUND"});
    await expect(service.searchRelative({ ...missing, query:"", max_entries:4, max_results:1 })).rejects.toMatchObject({code:"PROJECT_FILE_NOT_FOUND"});
    await symlink(join(globalRoot, "brief.txt"), join(projectRoot, "linked.txt"));
    await expect(service.readRelativeText({scope,relative_path:"linked.txt",offset:0,length:16})).rejects.toMatchObject({code:"PROJECT_FILE_UNAVAILABLE"});
  });

  it("rejects private, escaping, linked and oversized relative reads", async () => {
    const { service } = harness();
    const scope = { kind: "project", project_id: PROJECT_ID } as const;
    await symlink(join(globalRoot, "brief.txt"), join(projectRoot, "linked.txt"));
    await link(join(globalRoot, "brief.txt"), join(projectRoot, "hard.txt"));
    for (const relative_path of ["../global/brief.txt", "/brief.txt", ".onepix/private.txt", "linked.txt", "hard.txt", "素材/../brief.txt"]) {
      await expect(service.statRelative({ scope, relative_path })).rejects.toBeInstanceOf(ProjectFileServiceError);
    }
    await expect(service.readRelativeText({ scope, relative_path: "brief.txt", offset: 0, length: 262145 }))
      .rejects.toBeInstanceOf(ProjectFileServiceError);
  });

  it("bounds recursive discovery and refreshes changed panel identities without rebinding old ids", async () => {
    const { service } = harness();
    const scope = { kind: "project", project_id: PROJECT_ID } as const;
    const original = await service.statRelative({ scope, relative_path: "brief.txt" });
    await writeFile(join(projectRoot, "brief.txt"), "Changed source");
    const refreshed = await list(service, scope);
    expect(refreshed.items.find((node) => node.label === "brief.txt")?.node_id).not.toBe(original.node.node_id);
    await expect(service.preview({ scope, node_id: original.node.node_id })).rejects.toBeInstanceOf(ProjectFileServiceError);
    const result = await service.searchRelative({ scope, relative_path: "", query: "frame", max_entries: 10, max_results: 2 });
    expect(result.matches.map((entry) => entry.relative_path)).toEqual(["素材/frame.png"]);
    expect(result.truncated).toBe(false);
    expect((await service.searchRelative({ scope, relative_path: "", query: "", max_entries: 1, max_results: 1 })).truncated).toBe(true);
  });

  async function writeNumberedFiles(directory: string, count: number): Promise<void> {
    for (let start = 0; start < count; start += 200) {
      await Promise.all(Array.from(
        { length: Math.min(200, count - start) },
        (_, offset) => writeFile(
          join(directory, `entry-${String(start + offset).padStart(4, "0")}.txt`),
          "x",
        ),
      ));
    }
  }

  async function boundEnumeration(directory: string) {
    const metadata = await import("node:fs/promises").then(({ lstat }) => lstat(directory));
    return {
      identity: { dev: metadata.dev, ino: metadata.ino },
      names: await readdir(directory),
    };
  }

  function observedDirectoryScanLimiter(limit: number) {
    const productionLimiter = createProjectDirectoryScanLimiter(limit);
    let releaseCalls = 0;
    let reservations = 0;
    return {
      counts: () => ({ releaseCalls, reservations }),
      limiter: {
        reserve: () => {
          const release = productionLimiter.reserve();
          reservations += 1;
          return () => {
            releaseCalls += 1;
            release();
          };
        },
      },
    };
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
    const enumerateDirectory = vi.fn(boundEnumeration);
    const { service } = harness({ enumerateDirectory });

    const first = await list(service);
    expect(first.items).toHaveLength(200);
    expect(first.items[0]?.relative_path).toBe("素材");
    expect(first.cursor).toMatch(/^project_cursor_[a-z0-9]{26}$/u);
    const second = await list(service, { kind: "project", project_id: PROJECT_ID }, null, first.cursor);
    expect(second.items.map(({ relative_path }) => relative_path)).toEqual(["file-199.txt"]);
    expect(second.cursor).toBeNull();

    await expect(list(service, { kind: "global" }, null, first.cursor))
      .rejects.toMatchObject({ code: "PROJECT_FILE_INVALID_NODE" });
    expect(enumerateDirectory).toHaveBeenCalledTimes(1);
  });

  it("bounds unconsumed cursor snapshots and recovers after one is consumed", async () => {
    await rm(join(projectRoot, ".hidden.txt"));
    await rm(join(projectRoot, "brief.txt"));
    await writeNumberedFiles(projectRoot, 200);
    const { service } = harness({ enumerateDirectory: boundEnumeration });
    const cursors: string[] = [];

    for (let index = 0; index < 32; index += 1) {
      const page = await list(service);
      expect(page.cursor).not.toBeNull();
      cursors.push(page.cursor!);
    }
    await expect(list(service)).rejects.toMatchObject({
      code: "PROJECT_FILE_UNAVAILABLE",
    });

    await expect(list(
      service,
      { kind: "project", project_id: PROJECT_ID },
      null,
      cursors[0],
    )).resolves.toMatchObject({ cursor: null, items: { length: 1 } });
    await expect(list(service)).resolves.toMatchObject({
      cursor: expect.stringMatching(/^project_cursor_/u),
      items: { length: 200 },
    });
  });

  it("never replays a cursor capability when the entropy source repeats", async () => {
    await rm(join(projectRoot, ".hidden.txt"));
    await rm(join(projectRoot, "brief.txt"));
    await writeNumberedFiles(projectRoot, 200);
    const repeatedCandidate = `project_cursor_${"c".repeat(26)}`;
    const { service } = harness({ nextCursorId: () => repeatedCandidate });

    const first = await list(service);
    expect(first.cursor).not.toBeNull();
    expect(first.cursor).not.toBe(`project_cursor_${"c".repeat(18)}00000000`);
    await expect(list(
      service,
      { kind: "project", project_id: PROJECT_ID },
      null,
      first.cursor,
    )).resolves.toMatchObject({ cursor: null });

    const second = await list(service);
    expect(second.cursor).not.toBe(first.cursor);
    expect(second.cursor).not.toBe(`project_cursor_${"c".repeat(18)}00000001`);
    await expect(list(
      service,
      { kind: "project", project_id: PROJECT_ID },
      null,
      first.cursor,
    )).rejects.toMatchObject({ code: "PROJECT_FILE_INVALID_NODE" });
    await expect(list(
      service,
      { kind: "project", project_id: PROJECT_ID },
      null,
      second.cursor,
    )).resolves.toMatchObject({ cursor: null });
  });

  it("accepts exactly 5,000 directory entries and rejects 5,001 before issuing a page", async () => {
    await rm(projectRoot, { recursive: true });
    await mkdir(projectRoot);
    originalProjectIdentity=await nativeSource.root(projectRoot);currentProject=project(projectRoot);
    await writeNumberedFiles(projectRoot, 5_000);
    const enumerateDirectory = vi.fn(boundEnumeration);
    const first = harness({ enumerateDirectory }).service;

    let page = await list(first);
    expect(page.items).toHaveLength(200);
    while (page.cursor !== null) {
      page = await list(first, { kind: "project", project_id: PROJECT_ID }, null, page.cursor);
    }
    expect(enumerateDirectory).toHaveBeenCalledTimes(1);
    await expect(list(first, { kind: "global" })).resolves.toMatchObject({
      items: { length: 2 },
    });

    await writeFile(join(projectRoot, "overflow.txt"), "x");
    const second = harness().service;
    await expect(list(second)).rejects.toMatchObject({
      code: "PROJECT_FILE_SCAN_LIMIT",
    });
  }, 60_000);

  it("checks exact mutation paths in a directory above the panel listing limit", async () => {
    const { service } = harness();
    const scope = { kind: "project" as const, project_id: PROJECT_ID };
    await writeNumberedFiles(projectRoot, 5_001);
    await mkdir(join(projectRoot, "onepix-output", TASK_ID), { recursive: true });
    const output = `onepix-output/${TASK_ID}`;
    await writeFile(join(projectRoot, output, "existing.txt"), "ordinary text");
    await expect(list(service)).rejects.toMatchObject({ code: "PROJECT_FILE_SCAN_LIMIT" });
    await expect(service.workspacePathKind(scope, output)).resolves.toBe("directory");
    await expect(service.assertPermissionPathSpelling(scope, `${output}/existing.txt`)).resolves.toBeUndefined();
    await expect(service.assertPermissionPathSpelling(scope, `${output}/future/notes.txt`)).resolves.toBeUndefined();
  });

  it("counts distinct indexed nodes instead of exhausting the cap on repeated listings", async () => {
    await rm(projectRoot, { recursive: true });
    await mkdir(projectRoot);
    originalProjectIdentity=await nativeSource.root(projectRoot);currentProject=project(projectRoot);
    await writeNumberedFiles(projectRoot, 201);
    const { service } = harness();

    const first = await list(service);
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const repeated = await list(service);
      expect(repeated.items.map(({ node_id }) => node_id))
        .toEqual(first.items.map(({ node_id }) => node_id));
    }
  }, 60_000);

  it("binds cursor continuation to the enumerated nested directory identity", async () => {
    await rm(join(projectRoot, "素材"), { recursive: true });
    await mkdir(join(projectRoot, "素材"));
    await writeNumberedFiles(join(projectRoot, "素材"), 201);
    const { service } = harness();
    const directory = (await list(service)).items.find(({ kind }) => kind === "directory")!;
    const first = await list(service, undefined, directory.node_id);
    expect(first.cursor).not.toBeNull();

    await rename(join(projectRoot, "素材"), join(projectRoot, "素材-original"));
    await mkdir(join(projectRoot, "素材"));
    await writeFile(join(projectRoot, "素材", "zzzz.txt"), "replacement");

    await expect(list(service, undefined, null, first.cursor)).rejects.toMatchObject({
      code: "PROJECT_FILE_UNAVAILABLE",
    });
  });

  it("fails closed when the directory is swapped between handle verification and enumeration", async () => {
    const original = join(temporaryRoot, "project-original");
    const replacement = join(temporaryRoot, "project-replacement");
    await mkdir(replacement);
    await writeFile(join(replacement, "attacker.txt"), "attacker");
    const nextNodeId = vi.fn(() => id("project_node", nextNode++));
    let swapped = false;
    const { service } = harness({
      beforeDirectoryEnumeration: async () => {
        if (swapped) return;
        swapped = true;
        await rename(projectRoot, original);
        await rename(replacement, projectRoot);
      },
      nextNodeId,
    });

    await expect(list(service)).rejects.toMatchObject({
      code: "PROJECT_FILE_UNAVAILABLE",
      message: "Project file operation failed",
    });
    expect(nextNodeId).not.toHaveBeenCalled();
  });

  it("rejects scan overflow immediately without opening or spawning another helper", async () => {
    let entered = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const enumerateDirectory = vi.fn(boundEnumeration);
    const beforeDirectoryOpen = vi.fn();
    const beforeDirectoryEnumeration = vi.fn(async () => {
      entered += 1;
      if (entered <= 2) await gate;
    });
    const nextNodeId = vi.fn(() => id("project_node", nextNode++));
    const nextCursorId = vi.fn(() => id("project_cursor", nextCursor++));
    const { service } = harness({
      beforeDirectoryEnumeration,
      beforeDirectoryOpen,
      directoryScanLimiter: createProjectDirectoryScanLimiter(2),
      enumerateDirectory,
      nextCursorId,
      nextNodeId,
    });

    const active = [list(service), list(service, { kind: "global" })];
    await vi.waitFor(() => expect(beforeDirectoryEnumeration).toHaveBeenCalledTimes(2));
    await expect(list(service)).rejects.toMatchObject({
      code: "PROJECT_FILE_UNAVAILABLE",
    });
    expect(beforeDirectoryEnumeration).toHaveBeenCalledTimes(2);
    expect(beforeDirectoryOpen).toHaveBeenCalledTimes(2);
    expect(enumerateDirectory).not.toHaveBeenCalled();
    expect(nextNodeId).not.toHaveBeenCalled();
    expect(nextCursorId).not.toHaveBeenCalled();

    release();
    await Promise.all(active);
    await expect(list(service)).resolves.toMatchObject({ items: { length: 2 } });
    expect(enumerateDirectory).toHaveBeenCalledTimes(3);
  });

  it("shares the production scan bound across service instances at N/N+1 and recovers capacity", async () => {
    let entered = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const enumerateDirectory = vi.fn(boundEnumeration);
    const beforeDirectoryOpen = vi.fn();
    const beforeDirectoryEnumeration = vi.fn(async () => {
      entered += 1;
      if (entered <= 4) await gate;
    });
    const nextNodeId = vi.fn(() => id("project_node", nextNode++));
    const nextCursorId = vi.fn(() => id("project_cursor", nextCursor++));
    const first = harness({
      beforeDirectoryEnumeration,
      beforeDirectoryOpen,
      enumerateDirectory,
      nextCursorId,
      nextNodeId,
    }).service;
    const second = harness({
      beforeDirectoryEnumeration,
      beforeDirectoryOpen,
      enumerateDirectory,
      nextCursorId,
      nextNodeId,
    }).service;

    const active = [
      list(first),
      list(first, { kind: "global" }),
      list(second),
      list(second, { kind: "global" }),
    ];
    let overflow: unknown;
    let callsBeforeRelease: Record<string, number> = {};
    try {
      await vi.waitFor(() => expect(beforeDirectoryEnumeration).toHaveBeenCalledTimes(4));
      overflow = await list(second).then(
        () => undefined,
        (error: unknown) => error,
      );
      callsBeforeRelease = {
        cursorGrants: nextCursorId.mock.calls.length,
        enumerations: enumerateDirectory.mock.calls.length,
        nodeGrants: nextNodeId.mock.calls.length,
        opens: beforeDirectoryOpen.mock.calls.length,
      };
    } finally {
      release();
      await Promise.allSettled(active);
    }
    const recovered = await list(second);

    expect(overflow).toBeInstanceOf(ProjectFileServiceError);
    expect(overflow).toMatchObject({
      code: "PROJECT_FILE_UNAVAILABLE",
      message: "Project file operation failed",
    });
    expect(callsBeforeRelease).toEqual({
      cursorGrants: 0,
      enumerations: 0,
      nodeGrants: 0,
      opens: 4,
    });
    expect(recovered.items).toHaveLength(2);
    expect(enumerateDirectory).toHaveBeenCalledTimes(5);
  });

  it("rejects cursor overflow before opening and preserves the cursor for capacity recovery", async () => {
    await rm(join(projectRoot, "brief.txt"));
    await writeNumberedFiles(projectRoot, 200);
    const cursorOpen = vi.fn();
    const cursorEnumeration = vi.fn(boundEnumeration);
    const cursorNodeId = vi.fn(() => id("project_node", nextNode++));
    const cursorId = vi.fn(() => id("project_cursor", nextCursor++));
    const cursorService = harness({
      beforeDirectoryOpen: cursorOpen,
      enumerateDirectory: cursorEnumeration,
      nextCursorId: cursorId,
      nextNodeId: cursorNodeId,
    }).service;
    const firstPage = await list(cursorService);
    expect(firstPage.cursor).not.toBeNull();
    cursorOpen.mockClear();
    cursorEnumeration.mockClear();
    cursorNodeId.mockClear();
    cursorId.mockClear();

    let entered = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const beforeDirectoryEnumeration = vi.fn(async () => {
      entered += 1;
      if (entered <= 4) await gate;
    });
    const firstBlocker = harness({ beforeDirectoryEnumeration }).service;
    const secondBlocker = harness({ beforeDirectoryEnumeration }).service;
    const active = [
      list(firstBlocker),
      list(firstBlocker, { kind: "global" }),
      list(secondBlocker),
      list(secondBlocker, { kind: "global" }),
    ];
    let overflow: unknown;
    let callsBeforeRelease: Record<string, number> = {};
    try {
      await vi.waitFor(() => expect(beforeDirectoryEnumeration).toHaveBeenCalledTimes(4));
      overflow = await list(
        cursorService,
        { kind: "project", project_id: PROJECT_ID },
        null,
        firstPage.cursor,
      ).then(
        () => undefined,
        (error: unknown) => error,
      );
      callsBeforeRelease = {
        cursorGrants: cursorId.mock.calls.length,
        enumerations: cursorEnumeration.mock.calls.length,
        nodeGrants: cursorNodeId.mock.calls.length,
        opens: cursorOpen.mock.calls.length,
      };
    } finally {
      release();
      await Promise.allSettled(active);
    }
    const recovered = await list(
      cursorService,
      { kind: "project", project_id: PROJECT_ID },
      null,
      firstPage.cursor,
    );

    expect(overflow).toBeInstanceOf(ProjectFileServiceError);
    expect(overflow).toMatchObject({
      code: "PROJECT_FILE_UNAVAILABLE",
      message: "Project file operation failed",
    });
    expect(callsBeforeRelease).toEqual({
      cursorGrants: 0,
      enumerations: 0,
      nodeGrants: 0,
      opens: 0,
    });
    expect(recovered.items.map(({ relative_path }) => relative_path))
      .toEqual(["entry-0199.txt"]);
    expect(cursorOpen).toHaveBeenCalledTimes(1);
    expect(cursorEnumeration).not.toHaveBeenCalled();
    expect(cursorNodeId).toHaveBeenCalledTimes(1);
    expect(cursorId).not.toHaveBeenCalled();
  });

  it("releases exactly one permit when a directory handle close fails", async () => {
    const observed = observedDirectoryScanLimiter(1);
    let failedHandle: FileHandle | undefined;
    let injected = false;
    const { service } = harness({
      beforeDirectoryEnumeration: async (handle: FileHandle) => {
        if (injected) return;
        injected = true;
        failedHandle = handle;
        vi.spyOn(handle, "close").mockRejectedValueOnce(
          Object.assign(new Error("close failed"), { code: "EIO" }),
        );
      },
      directoryScanLimiter: observed.limiter,
      enumerateDirectory: boundEnumeration,
    });

    try {
      await expect(list(service)).resolves.toMatchObject({ items: { length: 2 } });
      await expect(list(service)).resolves.toMatchObject({ items: { length: 2 } });
      expect(observed.counts()).toEqual({ releaseCalls: 2, reservations: 2 });
    } finally {
      await failedHandle?.close().catch(() => undefined);
    }
  });

  it.each([
    ["helper error", Object.assign(new Error("failed"), { code: "EIO" })],
    ["helper timeout", Object.assign(new Error("timed out"), { code: "ETIMEDOUT" })],
    ["helper cancellation", Object.assign(new Error("cancelled"), { code: "ABORT_ERR" })],
  ])("releases scan capacity after %s", async (_name, failure) => {
    const observed = observedDirectoryScanLimiter(1);
    const enumerateDirectory = vi.fn()
      .mockRejectedValueOnce(failure)
      .mockImplementation(boundEnumeration);
    const { service } = harness({
      directoryScanLimiter: observed.limiter,
      enumerateDirectory,
    });

    await expect(list(service)).rejects.toMatchObject({
      code: "PROJECT_FILE_UNAVAILABLE",
    });
    await expect(list(service)).resolves.toMatchObject({ items: { length: 2 } });
    expect(enumerateDirectory).toHaveBeenCalledTimes(2);
    expect(observed.counts()).toEqual({ releaseCalls: 2, reservations: 2 });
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

  it("opens a generated MOV as a scoped QuickTime project preview", async () => {
    await writeFile(join(projectRoot,"generated.mov"), Buffer.from("0000001466747970717420200000000071742020","hex"));
    const {service} = harness();
    const file = (await list(service)).items.find(node => node.relative_path === "generated.mov")!;
    expect(await service.preview({node_id:file.node_id,scope:{kind:"project",project_id:PROJECT_ID}}))
      .toMatchObject({kind:"media",media_type:"video/quicktime",url:expect.stringMatching(/\.mov$/)});
  });

  it("returns Markdown source unchanged for both extensions under the normal text limit", async () => {
    const { service } = harness();
    const scope = { kind: "global" } as const;
    const text = "# 木木\r\n\r\n**第一集**\n";
    for (const label of ["分镜.Md", "剧本.MarkDown", "太大.markdown"]) {
      await writeFile(join(globalRoot, label), label.startsWith("太大") ? "a".repeat(65_537) : text);
      const file = (await list(service, scope)).items.find(item => item.label === label)!;
      await expect(service.preview({ node_id: file.node_id, scope })).resolves.toMatchObject(
        label.startsWith("太大") ? { kind: "unsupported" } : { kind: "text", text },
      );
    }
  });

  it("opens a browser from a scoped HTML grant and serves original scripts, links and sibling assets", async () => {
    const { service } = harness();
    const scope = { kind: "project", project_id: PROJECT_ID } as const;
    const entry = "素材/资产库 #1.html";
    const html = '<script type=module src="./app.mjs"></script><a href="../审阅.htm">审阅</a><img src="./frame.png">';
    await writeFile(join(projectRoot, entry), html);
    await writeFile(join(projectRoot, "审阅.htm"), "<p>审阅</p>");
    await writeFile(join(projectRoot, "素材", "app.mjs"), "document.body.dataset.ready = 'true'");
    await writeFile(join(projectRoot, "素材", "page.css"), "body {color:red}");
    await writeFile(join(projectRoot, "素材", "data.json"), '{"ready":true}');
    const directory = (await list(service, scope)).items.find(node => node.label === "素材")!;
    const file = (await list(service, scope, directory.node_id)).items.find(node => node.relative_path === entry)!;
    const browser = await service.openBrowser({ scope, node_id: file.node_id });
    expect(browser.entry).toBe(entry);
    const base = new URL("https://preview.invalid/素材/资产库%20%231.html");
    const get = (path: string) => browser.read(new Request(new URL(path, base)));
    const response = await get("?reload=1");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^text\/html/u);
    expect(await response.text()).toBe(html);
    expect(await (await get("../审阅.htm#section")).text()).toBe("<p>审阅</p>");
    expect((await get("app.mjs")).headers.get("content-type")).toContain("javascript");
    expect((await get("page.css")).headers.get("content-type")).toContain("text/css");
    expect(await (await get("data.json")).json()).toEqual({ ready: true });
    const image = await get("frame.png?v=2");
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(PNG);
    expect(await (await get("../brief.txt")).text()).toBe("Project brief");
  });

  it("limits browser access to safe files under the original root and rejects replaced entries", async () => {
    const { service } = harness();
    const scope = { kind: "project", project_id: PROJECT_ID } as const;
    const page = join(projectRoot, "index.html");
    await writeFile(page, "<p>hello</p>");
    await writeFile(join(projectRoot, "data.bin"), "binary");
    await symlink(globalRoot, join(projectRoot, "alias"), "dir");
    await symlink(join(globalRoot, "brief.txt"), join(projectRoot, "alias.txt"));
    await writeFile(join(globalRoot, "private.txt"), "private");
    await link(join(globalRoot, "private.txt"), join(projectRoot, "copy.txt"));
    const { items } = await list(service, scope);
    const node_id = items.find(node => node.label === "index.html")!.node_id;
    const nonHtml = items.find(node => node.label === "brief.txt")!.node_id;
    await expect(service.openBrowser({ scope, node_id: nonHtml })).rejects.toBeInstanceOf(ProjectFileServiceError);
    await expect(service.openBrowser({ scope: { kind:"global" }, node_id })).rejects.toBeInstanceOf(ProjectFileServiceError);
    const browser = await service.openBrowser({ scope, node_id });
    const get = (path: string, method = "GET") => browser.read(new Request(`https://preview.invalid/${path}`, { method }));
    expect((await get("index.html", "POST")).status).toBe(405);
    for (const path of ["data.bin", "missing.md", ".hidden.txt", "%2Eonepix/private.txt", "alias/brief.txt",
      "alias.txt", "copy.txt", "%2e%2e%2fglobal/brief.txt", "素材%2Fframe.png", "bad%FF.txt"]) {
      expect((await get(path)).status, path).toBe(404);
    }
    await rename(page, page + ".old");
    await writeFile(page, "<p>wrong</p>");
    expect((await get("index.html")).status).toBe(404);
    await expect(service.openBrowser({ scope, node_id })).rejects.toBeInstanceOf(ProjectFileServiceError);
    currentProject = project(projectRoot, 1);
    expect((await get("brief.txt")).status).toBe(404);
  });

  it("serves browser HEAD and ranged media and releases readers on cancellation", async () => {
    const { service } = harness();
    const scope = { kind: "global" } as const;
    await writeFile(join(globalRoot, "index.HTM"), "<audio src='voice.wav'></audio>");
    const bytes = Buffer.alloc(2_097_152, 42);
    bytes.write("RIFF0000WAVE");
    await writeFile(join(globalRoot, "voice.wav"), bytes);
    const file = (await list(service, scope)).items.find(node => node.label === "index.HTM")!;
    const browser = await service.openBrowser({ scope, node_id: file.node_id });
    const audio = (options?: RequestInit) => browser.read(new Request("https://preview.invalid/voice.wav", options));
    const head = await audio({ method: "HEAD" });
    expect(head.body).toBeNull();
    expect(head.headers.get("content-type")).toBe("audio/wav");
    expect(head.headers.get("accept-ranges")).toBe("bytes");
    expect(head.headers.get("content-length")).toBe(String(bytes.length));
    const range = await audio({ headers: { Range: "bytes=8-11" } });
    expect(range.status).toBe(206);
    expect(range.headers.get("content-range")).toBe(`bytes 8-11/${bytes.length}`);
    expect(await range.text()).toBe("WAVE");
    expect((await audio({ headers: { Range: "bytes=9999999-" } })).status).toBe(416);
    const stream = (await audio()).body!.getReader();
    expect((await stream.read()).value!.length).toBeLessThan(bytes.length);
    await stream.cancel();
    const media = await audio({ headers: { Range: "bytes=27-640000" } });
    expect(Buffer.from(await media.arrayBuffer()).equals(bytes.subarray(27, 640001))).toBe(true);
    const controller = new AbortController();
    const aborted = await audio({ signal: controller.signal });
    controller.abort();
    await expect(aborted.arrayBuffer()).rejects.toThrow();
    expect(await (await audio({ headers: { Range: "bytes=-2" } })).text()).toBe("**");
  });

  it("immediately cancels queued browser reads even when media streams are paused", async () => {
    const { service } = harness();
    const scope = { kind: "global" } as const;
    await writeFile(join(globalRoot, "index.html"), "<p>test</p>");
    await writeFile(join(globalRoot, "clip.mp4"), Buffer.alloc(1_048_576, 42));
    const node_id = (await list(service, scope)).items.find(node => node.label === "index.html")!.node_id;
    const browser = await service.openBrowser({ scope, node_id });
    const streams = await Promise.all(Array.from({ length: 6 }, () =>
      browser.read(new Request("https://preview.invalid/clip.mp4"))));
    const controller = new AbortController();
    try {
      const queued = browser.read(new Request("https://preview.invalid/brief.txt", { signal: controller.signal }));
      controller.abort();
      const timeout = AbortSignal.timeout(1000);
      const response = await Promise.race([
        queued,
        new Promise<null>(resolve => timeout.addEventListener("abort", () => resolve(null), { once: true })),
      ]);
      expect(response?.status).toBe(404);
    } finally {
      await Promise.all(streams.map(stream => stream.body?.cancel()));
    }
    const after = await browser.read(new Request("https://preview.invalid/brief.txt"));
    expect(await after.text()).toBe("Global brief");
  });

  it("queues browser asset bursts without exhausting directory scans", async () => {
    const { service } = harness();
    const scope = { kind: "project", project_id: PROJECT_ID } as const;
    await writeFile(join(projectRoot, "index.html"), "<p>test</p>");
    const node_id = (await list(service, scope)).items.find(node => node.label === "index.html")!.node_id;
    const browser = await service.openBrowser({ scope, node_id });
    const responses = await Promise.all(Array.from({ length: 104 }, (_, i) =>
      browser.read(new Request(`https://preview.invalid/素材/frame.png?v=${i}`))));
    expect(responses.every(response => response.ok)).toBe(true);
  }, 30_000);

  it("previews HTML through verified file grants and keeps only static, local content", async () => {
    const { service } = harness();
    const logo = "data:image/png;base64," + Buffer.from(PNG).toString("base64");
    const html = `<!doctype html><html><head><meta http-equiv=refresh content="0;url=https://invalid.test/">
      <base href="file:///"><link rel=stylesheet href="https://invalid.test/test.css">
      <style>@import "https://invalid.test"; h1{color:tomato; background:url(https://invalid.test)}</style>
      </head><body onload="bad()"><h1 style="color:blue">审片</h1><a href="file:///etc">内容</a>
      <script>bad()</script><iframe srcdoc="bad"></iframe><form action="https://invalid.test"><input autofocus></form>
      <svg onload="bad()"><script>bad()</script></svg><img src="${logo}" onerror="bad()">
      <img src="https://invalid.test"><img src="data:image/svg+xml;base64,bad"><div style="cursor:url(file:///x)">${"x".repeat(66_000)}</div></body></html>`;
    for (const [root, label, scope] of [
      [projectRoot, "原型.html", { kind: "project", project_id: PROJECT_ID }],
      [globalRoot, "审片.HTM", { kind: "global" }],
    ] as const) {
      await writeFile(join(root, label), html);
      const file = (await list(service, scope)).items.find(item => item.label === label)!;
      const view = await service.preview({ node_id: file.node_id, scope });
      expect(view).toMatchObject({ kind: "html", label, node_id: file.node_id });
      if (view.kind !== "html") throw Error("Expected static HTML");
      expect(view.html).toContain("审片");
      expect(view.html).toContain("内容");
      expect(view.html).toContain("tomato");
      expect(view.html).toContain(logo);
      expect(view.html).not.toMatch(/script|svg|iframe|href|onload|onerror|invalid\.test|file:\/\/|<form|<input|url\(/iu);
      await rename(join(root, label), join(root, label + ".original"));
      await writeFile(join(root, label), "<p>new file</p>");
      await expect(service.preview({ node_id: file.node_id, scope })).rejects.toBeInstanceOf(ProjectFileServiceError);
    }
  });

  it("rejects oversized, malformed UTF-8, binary and deeply nested HTML previews", async () => {
    const { service } = harness();
    const scope = { kind: "global" } as const;
    for (const [index, bytes] of ["a".repeat(1_000_001), Buffer.from([255, 255]), "x\0y", "<div>".repeat(512)].entries()) {
      const label = `bad${index}.html`;
      await writeFile(join(globalRoot, label), bytes);
      const file = (await list(service, scope)).items.find(item => item.label === label)!;
      await expect(service.preview({ node_id: file.node_id, scope })).resolves.toMatchObject({ kind: "unsupported" });
    }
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

  it("rejects empty or extension-mismatched media before invoking the resource import port", async () => {
    await writeFile(join(projectRoot, "empty.png"), new Uint8Array());
    await writeFile(join(projectRoot, "wrong.mp4"), PNG);
    const { service } = harness();
    const page = await list(service);
    const empty = page.items.find(({ relative_path }) => relative_path === "empty.png")!;
    const wrong = page.items.find(({ relative_path }) => relative_path === "wrong.mp4")!;

    for (const node of [empty, wrong]) {
      await expect(service.reference({
        node_id: node.node_id,
        scope: { kind: "project", project_id: PROJECT_ID },
        task_id: TASK_ID,
      })).rejects.toMatchObject({ code: "PROJECT_FILE_UNAVAILABLE" });
    }
    expect(imported).toEqual([]);
  });

  it.each([
    [{ kind: "global" } as const, "user:global"],
    [{ kind: "project", project_id: PROJECT_ID } as const, `project:${PROJECT_ID}`],
  ])("ingests an authorized document with its selected %o scope", async (scope, expectedScope) => {
    const { service } = harness();
    const brief = (await list(service, scope)).items.find(({ relative_path }) => relative_path === "brief.txt")!;

    const result = (await service.referenceForAgent({ node_id: brief.node_id, scope })).view;

    expect(agentDocumentViewSchema.parse(result) satisfies AgentDocumentViewV1).toStrictEqual(result);
    expect(ingested).toHaveLength(1);
    expect(ingested[0]).toMatchObject({ display_name: "brief.txt", scope: expectedScope });
    expect(JSON.stringify(result)).not.toContain(temporaryRoot);
  });

  it.each([
    ["display label", { display_label: "other.txt" }],
    ["source digest", { source_sha256: "f".repeat(64) }],
  ])("rejects an Agent result with a mismatched authorized %s", async (_name, override) => {
    const projects = repository();
    const previewProtocol = new ProjectPreviewProtocol({
      globalWorkspaceRoot: globalRoot,nativeSource,globalRootIdentity,
      nextPreviewId: () => `project_preview_${"p".repeat(26)}`,
      projects,
    });
    const ownership = Object.freeze({ receipt: "exact-ingestion" });
    const deleteIfOwned = vi.fn(async () => true);
    const service = new ProjectFileService({
      agentDocuments: {
        deleteIfOwned,
        ingest: async (input) => ({ ownership, view: agentDocumentViewSchema.parse({
          display_label: input.display_name,
          document_id: `doc_${"d".repeat(32)}`,
          scope: { id: PROJECT_ID, kind: "project" },
          source_sha256: createHash("sha256").update(input.bytes).digest("hex"),
          ...override,
        }) }),
      },
      globalWorkspaceRoot: globalRoot,nativeSource,globalRootIdentity,
      nextCursorId: () => id("project_cursor", nextCursor++),
      nextNodeId: () => id("project_node", nextNode++),
      previewProtocol,
      projects,
      resources: { import: vi.fn() },
      shell: { openPath },
    });
    const brief = (await list(service)).items.find(({ relative_path }) => relative_path === "brief.txt")!;

    await expect(service.referenceForAgent({
      node_id: brief.node_id,
      scope: { kind: "project", project_id: PROJECT_ID },
    })).rejects.toMatchObject({ code: "PROJECT_FILE_UNAVAILABLE" });
    expect(deleteIfOwned).toHaveBeenCalledWith(ownership);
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

  it("refreshes a root listing after project output advances the revision", async () => {
    const { service } = harness();
    const first = await list(service);
    await writeFile(join(projectRoot, "generated-video.mp4"), "generated");
    currentProject = project(projectRoot, 1);

    const refreshed = await list(service);

    expect(refreshed.scope_revision).toBe(1);
    expect(refreshed.items.map(({ relative_path }) => relative_path))
      .toContain("generated-video.mp4");
    expect(refreshed.items.find(({ relative_path }) => relative_path === "brief.txt")?.node_id)
      .not.toBe(first.items.find(({ relative_path }) => relative_path === "brief.txt")?.node_id);
  });

  it("never reuses an opaque node ID after scope invalidation", async () => {
    await rm(join(projectRoot, ".hidden.txt"));
    await rm(join(projectRoot, ".onepix.json"));
    await rm(join(projectRoot, ".onepix"), { recursive: true });
    await rm(join(projectRoot, "素材"), { recursive: true });
    const projects = repository();
    const previewProtocol = new ProjectPreviewProtocol({
      globalWorkspaceRoot: globalRoot,nativeSource,globalRootIdentity,
      nextPreviewId: () => `project_preview_${"p".repeat(26)}`,
      projects,
    });
    const repeatedId = `project_node_${"n".repeat(26)}`;
    const service = new ProjectFileService({
      agentDocuments: { deleteIfOwned: async () => false, ingest: vi.fn() },
      globalWorkspaceRoot: globalRoot,nativeSource,globalRootIdentity,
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
    await writeFile(join(projectRoot, `bad${String.fromCharCode(0x85)}name.txt`), "bad");
    const { service } = harness();

    const page = await list(service);

    expect(page.items.map(({ relative_path }) => relative_path))
      .toEqual(["素材", "brief.txt"]);
  });

  it.runIf(process.platform !== "win32" && process.platform !== "aix")(
    "excludes a FIFO special file from the projection",
    async () => {
      await execFileAsync("mkfifo", [join(projectRoot, "pipe.txt")]);
      const { service } = harness();

      expect((await list(service)).items.map(({ relative_path }) => relative_path))
        .toEqual(["素材", "brief.txt"]);
    },
  );

  it("returns unsupported for invalid UTF-8 and C0/C1 control text", async () => {
    await writeFile(join(projectRoot, "invalid.txt"), Uint8Array.of(0xc3, 0x28));
    await writeFile(join(projectRoot, "c0.txt"), `safe${String.fromCharCode(1)}bad`);
    await writeFile(join(projectRoot, "c1.txt"), `safe${String.fromCharCode(0x85)}bad`);
    const { service } = harness();
    const page = await list(service);

    for (const name of ["invalid.txt", "c0.txt", "c1.txt"]) {
      const node = page.items.find(({ relative_path }) => relative_path === name)!;
      await expect(service.preview({
        node_id: node.node_id,
        scope: { kind: "project", project_id: PROJECT_ID },
      })).resolves.toMatchObject({ kind: "unsupported" });
    }
  });
});
