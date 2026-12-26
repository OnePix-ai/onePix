import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runAgentCli } from "@onepix/agent-execution";
import { artifactRefSchema } from "@onepix/domain";
import { FsArtifactStore, FsProjectRepository, TaskResourceStore } from "@onepix/persistence";
import { expect, it, vi } from "vitest";

import { testRecordLeaseResolver } from "../../../tests/support/configure-record-lease.js";
import { createCliWorkspace, type CliWorkspaceDependencies } from "../src/cli-workspace.js";
import { ProjectFileService } from "../src/internal/main/project-file-service.js";
import { NativeCreationFileReferences } from "../src/internal/main/creation-file-references.js";
import { WorkspaceAuthority } from "../src/internal/main/workspace-authority.js";
import { ProjectPreviewProtocol } from "../src/internal/main/project-preview-protocol.js";
import { NativeSourceClient } from "../src/internal/native-fs-guard/source-client.js";

const id = (prefix: string, fill = "a") => `${prefix}_${fill.repeat(26)}`;
const sessionId = id("task_session");
const taskId = id("task");
const projectId = id("project");
const workspace = { display_title: "Production", output_policy: "project", project_id: projectId } as const;

it("previews a scoped interactive HTML document only in its desktop host and returns metadata after closing", async () => {
  const signal = new AbortController().signal;
  const node = { node_id: id("project_node"), label: "资产库.HTM", kind: "file", relative_path: "审片/资产库.HTM" };
  const source = { entry: node.relative_path, read: vi.fn() };
  const files = { resolveRelativeNode: vi.fn().mockResolvedValue(node), openBrowser: vi.fn().mockResolvedValue(source), preview: vi.fn() };
  const desktopBrowser = vi.fn().mockResolvedValue(undefined);
  const commands = createCliWorkspace({ files, desktopBrowser, host: {} } as unknown as CliWorkspaceDependencies);
  for (const scope of [{ kind: "global" }, { kind: "project", project_id: projectId }] as const) {
    const input = { schema_version: 1, scope, relative_path: node.relative_path, view: "browser" } as const;
    const result = await commands.execute({ command: "file-preview", input }, signal);
    expect(files.resolveRelativeNode).toHaveBeenLastCalledWith(scope, node.relative_path);
    expect(files.openBrowser).toHaveBeenLastCalledWith({ scope, node_id: node.node_id });
    expect(desktopBrowser).toHaveBeenLastCalledWith(source, signal);
    expect(files.preview).not.toHaveBeenCalled();
    expect(result).toEqual({ status: "ready", value: { schema_version: 1, kind: "browser", node_id: node.node_id, label: node.label, closed: true } });
  }
});

it("never opens an unbound, changed or interrupted HTML preview as a static fallback", async () => {
  const node = { node_id: id("project_node"), label: "demo.html", kind: "file", relative_path: "demo.html" };
  const source = { entry: node.relative_path, read: vi.fn() };
  const files = { resolveRelativeNode: vi.fn().mockResolvedValue(node), openBrowser: vi.fn().mockResolvedValue(source), preview: vi.fn() };
  const desktopBrowser = vi.fn();
  const input = { schema_version: 1, scope: { kind: "global" }, relative_path: node.relative_path, view: "browser" } as const;
  const run = (signal: AbortSignal, headless = false) => createCliWorkspace({
    files, host: {}, ...(headless ? {} : { desktopBrowser }),
  } as unknown as CliWorkspaceDependencies).execute({ command: "file-preview", input }, signal);
  const abort = new AbortController();
  await expect(run(abort.signal, true)).rejects.toMatchObject({ code: "HOST_UNAVAILABLE" });
  expect(files.openBrowser).not.toHaveBeenCalled();
  files.openBrowser.mockResolvedValueOnce({ ...source, entry: "other.html" });
  await expect(run(abort.signal)).rejects.toMatchObject({ code: "HOST_UNAVAILABLE" });
  files.openBrowser.mockImplementationOnce(() => { abort.abort(); return source; });
  await expect(run(abort.signal)).rejects.toMatchObject({ name: "AbortError" });
  expect(desktopBrowser).not.toHaveBeenCalled();
  const active = new AbortController();
  desktopBrowser.mockImplementationOnce(async () => active.abort());
  await expect(run(active.signal)).rejects.toMatchObject({ name: "AbortError" });
  expect(desktopBrowser).toHaveBeenCalledOnce();
  expect(files.preview).not.toHaveBeenCalled();
});

it("uses a scoped Markdown preview by default and returns the same text verbatim for source", async () => {
  const signal = new AbortController().signal;
  const node = { node_id: id("project_node"), label:"剧本.MD", kind:"file", relative_path:"审片/剧本.MD" };
  const text = "# 审片\n\n**木木**\n\n`foo`\n";
  const files = {
    resolveRelativeNode: vi.fn().mockResolvedValue(node),
    preview: vi.fn().mockResolvedValue({schema_version:1, label:node.label, node_id:node.node_id,kind:"text",text}),
  };
  const commands = createCliWorkspace({files,host:{}} as unknown as CliWorkspaceDependencies);
  for(const scope of [{kind:"global"},{kind:"project",project_id:projectId}] as const){
    const base = {schema_version:1,scope,relative_path:node.relative_path} as const;
    for(const input of [base,{...base,view:"source" as const}]) {
      const result=await commands.execute({command:"file-preview",input},signal);
      expect(result).toMatchObject({status:"ready",value:"view" in input
        ? {kind:"text",view:"source",text}
        : {kind:"markdown",view:"preview",markdown:text}});
      expect(files.preview).toHaveBeenLastCalledWith({scope,node_id:node.node_id});
    }
  }
});

it("resolves HTML through the file panel's scoped node grants and returns its static preview", async () => {
  const signal = new AbortController().signal;
  const relative_path = "审片/片头.HTM";
  const node = { node_id: id("project_node"), label: "片头.HTM", kind: "file", relative_path };
  const files = {
    resolveRelativeNode: vi.fn().mockResolvedValue(node),
    preview: vi.fn(),
  };
  const commands = createCliWorkspace({ files, host: {} } as unknown as CliWorkspaceDependencies);
  const rendered = { schema_version: 1, label: node.label, kind: "html", node_id: node.node_id, html: "<h1>审片</h1>" };
  for (const scope of [{kind: "global"}, {kind: "project", project_id: projectId}] as const) {
    const input = { schema_version: 1, scope, relative_path } as const;
    const read = () => commands.execute({ command: "file-preview", input }, signal);
    files.preview.mockResolvedValueOnce(rendered);
    await expect(read()).resolves.toEqual({ status: "ready", value: rendered });
    expect(files.resolveRelativeNode).toHaveBeenLastCalledWith(scope, relative_path);
    expect(files.preview).toHaveBeenLastCalledWith({ scope, node_id: node.node_id });
    const unsupported = { schema_version: 1, label: node.label, kind: "unsupported", node_id: node.node_id };
    files.preview.mockResolvedValueOnce(unsupported);
    await expect(read()).resolves.toEqual({ status: "ready", value: unsupported });
    files.preview.mockResolvedValueOnce({ ...rendered, node_id: id("project_node", "b") });
    await expect(read()).rejects.toMatchObject({ code: "HOST_UNAVAILABLE" });
    files.preview.mockRejectedValueOnce(new Error("scope_changed"));
    await expect(read()).rejects.toThrow("scope_changed");
  }
});

it("does not preview unexpected files or publish the result after cancellation", async () => {
  const controller = new AbortController();
  const files = {
    resolveRelativeNode: vi.fn(),
    preview: vi.fn(() => { controller.abort(); return { kind: "html", html: "<h1>Hidden</h1>" }; }),
  };
  const commands = createCliWorkspace({ files, host: {} } as unknown as CliWorkspaceDependencies);
  const input = { schema_version: 1, scope: { kind: "global" }, relative_path: "preview.html" } as const;
  const read = () => commands.execute({ command: "file-preview", input }, controller.signal);
  const node = { node_id: id("project_node"), label: "preview.html", kind: "file", relative_path: input.relative_path };
  for (const invalid of [{...node, kind: "directory"}, {...node, label: "secret.txt"}]) {
    files.resolveRelativeNode.mockResolvedValueOnce(invalid);
    await expect(read()).rejects.toThrow();
  }
  expect(files.preview).not.toHaveBeenCalled();
  files.resolveRelativeNode.mockResolvedValueOnce(node);
  await expect(read()).rejects.toMatchObject({ name: "AbortError" });
});

async function workspaceFileFactory(root: string) {
  const nativeSource = new NativeSourceClient(testRecordLeaseResolver);
  const globalRootIdentity = await nativeSource.root(root);
  return () => {
    const projects = new FsProjectRepository(join(root, "unused-projects"));
    return new ProjectFileService({
      nativeSource, globalRootIdentity, globalWorkspaceRoot: root, projects,
      agentDocuments: {
        async deleteIfOwned() { return false; },
        async ingest() { throw Error("test_not_importing_documents"); },
      },
      previewProtocol: new ProjectPreviewProtocol({
        nativeSource, globalRootIdentity, globalWorkspaceRoot: root, clock: { now: () => new Date() },
        nextPreviewId: () => id("project_preview"), projects,
      }),
      resources: new TaskResourceStore(join(root, "unused-tasks")),
      shell: { async openPath() { throw Error("test_not_opening_shell"); } },
    });
  };
}

it("captures mixed Agent attachments through the desktop owner and preserves successes around rejected files", async () => {
  const temporary = await mkdtemp(join(await realpath(tmpdir()), "onepix-cli-intake-"));
  try {
    const workspacePath = join(temporary, "workspace");
    const root = join(temporary, "agent");
    const tasksRoot = join(temporary, "tasks");
    const clock = { now: () => new Date() };
    const external = join(temporary, "outside");
    const directory = join(workspacePath, "脚本");
    await mkdir(directory, { recursive: true });
    await mkdir(external);
    await writeFile(join(directory, "brief.md"), "Scene 1");
    await writeFile(join(external, "notes.txt"), "Shot 02");
    await writeFile(join(external, "skipped.exe"), "unsupported");
    const files = (await workspaceFileFactory(workspacePath))();
    const authority = new WorkspaceAuthority({ root, tasksRoot, files, now: () => clock.now().getTime() });
    const fileReferences = new NativeCreationFileReferences({
      root, tasksRoot, files, authority,
      artifacts: new FsArtifactStore(tasksRoot, clock), resources: new TaskResourceStore(tasksRoot),
    });
    const commands = createCliWorkspace({ files, fileReferences, host: {} } as unknown as CliWorkspaceDependencies);
    const captureLocal = vi.spyOn(fileReferences, "captureLocal");
    const scope = { kind: "global" } as const;
    const agent = { schema_version: 1, kind: "agent", scope } as const;
    const local = (absolute_path: string) => ({ ...agent, absolute_path });
    const items = [
      { key: "project", request: { ...agent, relative_path: "脚本/brief.md" } },
      { key: "folder", request: local(external) },
      { key: "notes", request: local(join(external, "notes.txt")) },
      { key: "unsupported", request: local(join(external, "skipped.exe")) },
      { key: "script-folder", request: local(directory) },
    ];
    const signal = new AbortController().signal;
    const run = async (command: string, payload: unknown) => {
      let output = "";
      const code = await runAgentCli([command, "input.json"], {
        readText: async () => JSON.stringify(payload),
        stdout: chunk => { output += chunk; }, stderr: vi.fn(),
      }, { execute: async (request, active) => {
        if ((request.command !== "file-references" && request.command !== "file-reference") || !active) throw Error("unexpected_cli_request");
        return commands.execute(request, active);
      } }, signal);
      expect(output).not.toContain("onepix-cli-intake-");
      expect(output).not.toContain("Shot 02");
      return { code, ...JSON.parse(output) };
    };
    const result = await run("file-references", { schema_version: 1, items });
    const ready = (key: string, display_name: string, kind: string) => ({
      key, status: "ready", value: { file_reference: { display_name, kind, scope } }, retryable: false,
    });
    const rejected = { status: "failed", failed_stage: "capture", retryable: false };
    expect(result).toMatchObject({ code: 5, status: "failed", value: { items: [
      ready("project", "brief.md", "text"),
      { ...rejected, key: "folder", error: "ATTACHMENT_EXTERNAL_DIRECTORY" },
      ready("notes", "notes.txt", "text"),
      { ...rejected, key: "unsupported", error: "ATTACHMENT_UNSUPPORTED" },
      ready("script-folder", "脚本", "directory"),
    ] } });
    expect(captureLocal).toHaveBeenCalledTimes(4);
    expect(captureLocal).toHaveBeenCalledWith({ scope, absolute_path: directory }, signal);
    expect(await run("file-reference", local(external))).toMatchObject({
      code: 5, status: "failed", value: { error: "ATTACHMENT_EXTERNAL_DIRECTORY", retryable: false },
    });
    await run("file-reference", { ...local(join(external, "notes.txt")), task_session_id: sessionId });
    expect(captureLocal).toHaveBeenLastCalledWith({ scope, absolute_path: join(external, "notes.txt"), task_session_id: sessionId }, signal);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}, 30_000);

it("gives the browser authorized relative assets and returns only the close receipt to the CLI", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "onepix-cli-browser-"));
  try {
    const directory = join(root, "审片");
    const html = '<script src="./review.js"></script>';
    const script = 'document.title = "Local review"';
    const entry = "审片/资产库.html";
    await mkdir(directory);
    await Promise.all([
      writeFile(join(directory, "资产库.html"), html),
      writeFile(join(directory, "review.js"), script),
      writeFile(join(directory, ".hidden.js"), "private"),
    ]);
    const makeFiles = await workspaceFileFactory(root);
    const pages: string[] = [];
    const desktopBrowser: CliWorkspaceDependencies["desktopBrowser"] = async (source, signal) => {
      const base = new URL(source.entry, "https://preview.invalid/");
      pages.push(source.entry);
      for (const path of ["", "./review.js", "./.hidden.js"]) {
        const response = await source.read(new Request(new URL(path, base), { signal }));
        pages.push(response.ok ? await response.text() : String(response.status));
      }
    };
    const commands = createCliWorkspace({ files: makeFiles(), desktopBrowser, host: {} } as unknown as CliWorkspaceDependencies);
    let output = "";
    const code = await runAgentCli(["file-preview", "request.json"], {
      readText: async () => JSON.stringify({ schema_version: 1, scope: { kind: "global" }, relative_path: entry, view: "browser" }),
      stdout: value => { output += value; }, stderr: vi.fn(),
    }, {
      async execute(command, signal) {
        if (command.command !== "file-preview" || !signal) throw Error("unexpected_cli_request");
        return commands.execute(command, signal);
      },
    }, new AbortController().signal);
    expect(code, output).toBe(0);
    expect(pages).toEqual([entry, html, script, "404"]);
    expect(JSON.parse(output)).toEqual({
      schema_version: 1, command: "file-preview", status: "ready",
      value: { schema_version: 1, kind: "browser", node_id: expect.any(String), label: "资产库.html", closed: true },
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("continues an unchanged file listing in a fresh host and rejects a changed listing", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "onepix-cli-file-page-"));
  try {
    await Promise.all([
      writeFile(join(root, "a.txt"), "First source"),
      writeFile(join(root, "b.txt"), "Second source"),
      writeFile(join(root, ".private.txt"), "Hidden"),
    ]);
    const makeFiles = await workspaceFileFactory(root);
    const global = { kind: "global" } as const;
    const first = await makeFiles().listRelativePage({ scope: global, limit: 1 });
    expect(first.items.map(item => item.relative_path)).toEqual(["a.txt"]);
    expect(first.cursor).not.toBeNull();
    const second = await makeFiles().listRelativePage({ scope: global, cursor: first.cursor, limit: 1 });
    expect(second.items.map(item => item.relative_path)).toEqual(["b.txt"]);
    expect(second.cursor).toBeNull();
    await writeFile(join(root, "c.txt"), "New source");
    await expect(makeFiles().listRelativePage({ scope: global, cursor: first.cursor, limit: 1 }))
      .rejects.toMatchObject({ code: "REVISION_CONFLICT" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rejects staging a file outside the direct task's workspace before changing either", async () => {
  const prepare = vi.fn();
  const read = vi.fn();
  const commands = createCliWorkspace({
    files: { statRelative: read },
    projectService: () => ({ createTaskWorkspaces: prepare }),
    host: { taskWorkspaceStore: { load: async () => undefined } },
  } as unknown as CliWorkspaceDependencies);

  await expect(commands.execute({
    command: "file-reference",
    input: {
      schema_version: 1, kind: "pipeline", task_id: taskId, workspace,
      scope: { kind: "project", project_id: id("project", "b") }, relative_path: "music.wav",
    },
  }, new AbortController().signal)).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
  expect(prepare).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});

it("uses the asset-analysis video limit only with a supported selection, MP4/MOV, and current consent", async () => {
  const read = vi.fn(async () => { throw Error("fixture_read"); });
  let enabled = false;
  const host = {taskWorkspaceStore:{load:async () => undefined},taskStore:{loadRun:async () => undefined},creationEntry:{originalAdmission:async () => undefined,dependencies:{}}};
  const commands = createCliWorkspace({ files:{statRelative:read}, host, temporaryVideoHostingEnabled:async () => enabled } as unknown as CliWorkspaceDependencies);
  const selection = {provider_id:"aliyun-token-plan",profile_id:"provider_profile_01j00000000000000000000000",model_id:"qwen3.7-plus"};
  async function limit(name:string, model = selection) {
    await expect(commands.execute({command:"file-reference",input:{schema_version:1,kind:"pipeline",task_id:taskId,workspace,scope:{kind:"project",project_id:projectId},relative_path:name,analysis_selection:model}}, new AbortController().signal)).rejects.toThrow("fixture_read");
    return (read.mock.lastCall as unknown as [{max_bytes:number}])[0].max_bytes;
  }
  expect(await limit("clip.mov")).toBe(16 * 1024 * 1024);
  enabled = true;
  expect(await limit("clip.mov")).toBe(128 * 1024 * 1024);
  expect(await limit("clip.mp4", {...selection,provider_id:"dashscope",model_id:"qwen3.8-max"})).toBe(128 * 1024 * 1024);
  expect(await limit("still.png")).toBe(16 * 1024 * 1024);
  expect(await limit("clip.mp4", {...selection,model_id:"qwen3.7-max"})).toBe(16 * 1024 * 1024);
});

it("rejects a conflicting existing task workspace before reading the proposed source", async () => {
  const read = vi.fn(async () => { throw Error("test_source_must_not_open"); });
  const commands = createCliWorkspace({
    files: { statRelative: read },
    host: {
      taskWorkspaceStore: { load: async () => ({ output_policy: "project", project_id: id("project", "b") }) },
      taskStore: { loadRun: async () => undefined },
      creationEntry: { dependencies: {}, originalAdmission: async () => undefined },
    },
  } as unknown as CliWorkspaceDependencies);

  await expect(commands.execute({
    command: "file-reference",
    input: {
      schema_version: 1, kind: "pipeline", task_id: taskId, workspace,
      scope: { kind: "project", project_id: projectId }, relative_path: "music.wav",
    },
  }, new AbortController().signal)).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
  expect(read).not.toHaveBeenCalled();
});

it("previews verified cloud downloads only in the owning session and keeps export gated by document adoption", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "onepix-cli-cloud-preview-"));
  try {
    const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
    const digest = createHash("sha256").update(bytes).digest("hex");
    const artifact = artifactRefSchema.parse({schema_version:1,id:id("art"),task_id:taskId,kind:"image",digest});
    const artifactStore = new FsArtifactStore(root,{now:()=>new Date("2026-11-20T00:00:00Z")});
    await artifactStore.put({task_id:taskId,kind:"image",path:"frame.png",bytes});
    const admission={task_session_id:sessionId,task_id:taskId,operation_id:"stage"};
    const cloud={cloud_task_key:"1".repeat(64),cloud_task_id:"image-123",provider_id:"dashscope",model_id:"qwen-image",
      capability:"image",status:"downloaded",can_recover:false,artifact};
    const list=vi.fn().mockResolvedValue([cloud]);
    const originalAdmission=vi.fn().mockResolvedValue(admission);
    const publishOutput=vi.fn();
    const commands = createCliWorkspace({host:{
      artifactStore,cloudTasks:{list},publishOutput,taskWorkspaceStore:{load:async()=>workspace},
      creationEntry:{originalAdmission,dependencies:{},sessions:{get:async()=>({
        document:{revision:7,artifacts:[]},session:{scope:"project",project_id:projectId},
        operations:[{id:"stage",status:"failed",provider_id:"desktop_pipeline",provider_receipt:taskId,
          provider_calls:[{provider_task_id:taskId,capability:"image",status:"succeeded"}]}],
      })}},
    }} as unknown as CliWorkspaceDependencies);
    const signal = new AbortController().signal;
    const input = {schema_version:1,task_session_id:sessionId,document_revision:7,artifact} as const;
    expect(await commands.execute({command:"artifacts",input:{schema_version:1,task_session_id:sessionId,document_revision:7}},signal))
      .toMatchObject({value:{artifacts:[{artifact,recovered:true,final:false,published:false,sha256:digest}]}});
    const preview=()=>commands.execute({command:"artifact-preview",input:{...input,offset:8,limit:2}},signal);
    expect(await preview()).toMatchObject({value:{data_base64:"AQI=",next_offset:10,sha256:digest}});
    list.mockResolvedValueOnce([{...cloud,status:"failed",artifact:undefined}]);
    await expect(preview()).rejects.toMatchObject({code:"REVISION_CONFLICT"});
    list.mockResolvedValueOnce([{...cloud,artifact:{...artifact,id:id("art","b")}}]);
    await expect(preview()).rejects.toMatchObject({code:"REVISION_CONFLICT"});
    originalAdmission.mockResolvedValueOnce({...admission,task_session_id:id("task_session","b")});
    await expect(preview()).rejects.toMatchObject({code:"REVISION_CONFLICT"});
    await expect(commands.execute({command:"export",input},signal)).rejects.toMatchObject({code:"REVISION_CONFLICT"});
    expect(publishOutput).not.toHaveBeenCalled();
  } finally {
    await rm(root,{recursive:true,force:true});
  }
});

it("lists current revisions and returns a bounded preview without adding an artifact", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "onepix-cli-workspace-"));
  try {
    const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const artifact = artifactRefSchema.parse({ schema_version: 1, id: id("art"), task_id: taskId, kind: "image", digest: sha256 });
    const artifactStore = new FsArtifactStore(root, { now: () => new Date("2026-11-20T00:00:00Z") });
    await artifactStore.put({ task_id: taskId, kind: "image", path: "frame.png", bytes });
    const commands = createCliWorkspace({
      host: {
        artifactStore,
        taskWorkspaceStore: { load: async () => workspace },
        projectOutputIntentStore: { load: async () => undefined },
        creationEntry: {
          sessions: { get: async () => ({ document: { revision: 7, artifacts: [{ content: artifact }] }, session: { scope: "project", project_id: projectId } }) },
          dependencies: {},
          verifyOriginalFinalArtifact: async () => false,
        },
      },
    } as unknown as CliWorkspaceDependencies);
    const signal = new AbortController().signal;
    expect(await commands.execute({ command: "artifacts", input: { schema_version: 1, task_session_id: sessionId } }, signal))
      .toMatchObject({ status: "ready", value: { document_revision: 7, artifacts: [{ artifact, byte_count: 12, sha256 }] } });
    const input = { schema_version: 1, task_session_id: sessionId, document_revision: 7, artifact, offset: 8, limit: 2 } as const;
    expect(await commands.execute({ command: "artifact-preview", input }, signal))
      .toMatchObject({ value: { media_type: "image/png", data_base64: "AQI=", next_offset: 10, byte_count: 12 } });
    await expect(commands.execute({ command: "artifact-preview", input: { ...input, document_revision: 6 } }, signal))
      .rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    expect(await artifactStore.list(taskId)).toHaveLength(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("delivers the committed final video when the provider candidate has the same bytes", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "onepix-cli-committed-output-"));
  try {
    const bytes = Buffer.from([0, 0, 0, 12, 102, 116, 121, 112, 105, 115, 111, 109]);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const artifact = artifactRefSchema.parse({ schema_version: 1, id: id("art"), task_id: taskId, kind: "video", digest: sha256 });
    const artifactStore = new FsArtifactStore(join(root, "tasks"), { now: () => new Date("2026-11-20T00:00:00Z") });
    await artifactStore.put({ task_id: taskId, kind: "video", path: "output/final.mp4", bytes });
    await artifactStore.put({ task_id: taskId, kind: "video", path: "media/provider.mp4", bytes });
    await artifactStore.put({ task_id: taskId, kind: "preview", path: `previews/${sha256}.mp4`, bytes });
    const outputPath = `onepix-output/${taskId}/media/${taskId}/output/final.mp4`;
    const publishOutput = vi.fn(async () => { throw Error("test_committed_manifest_no_longer_matches"); });
    const statRelative = vi.fn(async () => ({ sha256, node: { size: bytes.length } }));
    const originalFinalArtifactLocation = vi.fn(async (): Promise<{ path: string; size: number } | undefined> =>
      ({ path: "output/final.mp4", size: bytes.length }));
    const media_info = {video:{width:1920,height:1080,frames:90,duration_seconds:3},audio:null};
    const commands = createCliWorkspace({
      measure:async()=>media_info,
      files: {
        workspaceRoot: async () => ({ canonical: root, root_identity: "native-root", revision: 3 }),
        statRelative,
      },
      host: {
        artifactStore,
        publishOutput,
        taskWorkspaceStore: { load: async () => workspace },
        projectOutputIntentStore: { load: async () => ({
          state: "committed", task_id: taskId, project_id: projectId,
          output_owner_task_id: taskId, expected_root_identity: "native-root", expected_project_revision: 3,
        }) },
        creationEntry: {
          sessions: { get: async () => ({ document: { revision: 4, artifacts: [{ content: artifact }] }, session: { scope: "project", project_id: projectId } }) },
          originalFinalArtifactLocation,
          verifyOriginalFinalArtifact: async () => true,
        },
      },
    } as unknown as CliWorkspaceDependencies);
    const signal = new AbortController().signal;
    const input = { schema_version: 1, task_session_id: sessionId, document_revision: 4, artifact } as const;
    expect(await commands.execute({ command: "artifacts", input: { schema_version: 1, task_session_id: sessionId } }, signal))
      .toMatchObject({ value: { artifacts: [{ artifact, availability: "ready", final: true, sha256, media_info }] } });
    expect(await commands.execute({ command: "artifact-preview", input }, signal))
      .toMatchObject({ value: { media_type: "video/mp4", sha256, data_base64: bytes.toString("base64") } });
    expect(await commands.execute({ command: "export", input }, signal)).toMatchObject({
      status: "completed", value: { artifact, media_info, output_path: outputPath, output_absolute_path: join(root, ...outputPath.split("/")), sha256 },
    });
    expect(publishOutput).not.toHaveBeenCalled();
    expect(statRelative).toHaveBeenCalledWith({
      scope: { kind: "project", project_id: projectId }, relative_path: outputPath, max_bytes: bytes.length, signal,
    });
    statRelative.mockResolvedValueOnce({ sha256: "f".repeat(64), node: { size: bytes.length } });
    await expect(commands.execute({ command: "export", input }, signal)).rejects.toMatchObject({ code: "HOST_UNAVAILABLE" });
    originalFinalArtifactLocation.mockResolvedValueOnce(undefined);
    await expect(commands.execute({ command: "export", input }, signal)).rejects.toMatchObject({ code: "HOST_UNAVAILABLE" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("binds 45 inputs in order and retries only busy tasks without losing successful files",async()=>{
  const tried:number[]=[];
  const host={taskWorkspaceStore:{load:async()=>workspace,loadSnapshot:async()=>workspace},taskStore:{loadRun:async()=>undefined},
    creationEntry:{originalAdmission:async()=>undefined,dependencies:{ownership:{
      withTask:async(id:string,signal:AbortSignal,stage:(signal:AbortSignal)=>Promise<unknown>)=>{
        const i=Number(id.slice(-2));tried.push(i);
        if(i===2&&tried.filter(n=>n===i).length===1)throw Object.assign(Error("private"),{code:"EMFILE"});
        if(i%3===0&&tried.filter(n=>n===i).length===1)throw Object.assign(Error("private"),{code:"EXECUTION_BUSY"});
        return stage(signal);
      }
    }}}};
  const commands=createCliWorkspace({host,isEpisodeBatch:async()=>false,files:{statRelative:async({relative_path}:{relative_path:string})=>({node:{node_id:relative_path,kind:"file"},sha256:"a".repeat(64)}),
    reference:async({node_id}:{node_id:string})=>({name:node_id})}} as unknown as CliWorkspaceDependencies);
  const items=Array.from({length:45},(_,i)=>({key:"ref-"+i,request:{schema_version:1 as const,kind:"pipeline" as const,scope:{kind:"project" as const,project_id:projectId},workspace,task_id:"task_"+String(i).padStart(26,"0"),relative_path:i===44?"changed.png":i+".png",...(i===44?{expected_sha256:"b".repeat(64)}:{})}}));
  const execute=async(batch:typeof items)=>commands.execute({command:"file-references",input:{schema_version:1,items:batch}},new AbortController().signal);
  const first=await execute(items);
  expect(first.status).toBe("pending");
  const rows=(first.value as {items:{key:string;status:string;retryable:boolean}[]}).items;
  expect(rows.map(r=>r.key)).toEqual(items.map(item=>item.key));
  expect(rows[0]).toMatchObject({error:"EXECUTION_BUSY",busy_scope:"task",retryable:true});
  expect(rows[1]).toMatchObject({status:"ready",value:{name:"1.png"}});
  expect(rows[2]).toMatchObject({error:"FILE_UNAVAILABLE",failed_stage:"acquire",retryable:true});
  expect(rows[44]).toMatchObject({error:"FILE_CHANGED",failed_stage:"verify",retryable:false});
  const retry=items.filter((_,i)=>rows[i]!.retryable);
  expect(retry).toHaveLength(16);
  expect((await execute(retry)).status).toBe("ready");
  expect(tried).toHaveLength(61);
});
