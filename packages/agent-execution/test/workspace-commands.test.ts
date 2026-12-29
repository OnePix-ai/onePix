import { describe, expect, it } from "vitest";

import {
  AgentCommandRegistry,
  createWorkspaceCommandDefinitions,
  createHostWorkspaceCommandDefinitions,
  createHostAssetCommandDefinitions,
  type AgentAutonomyPolicyV1,
  type AgentTaskV1,
  type AgentWorkspacePort,
} from "../src/index.js";

const TASK_ID = `agtask_${"a".repeat(32)}`;
it("recommends reusing scoped material evidence without granting new import or adoption permissions",()=>{
  const port={execute:async()=>({}),lookup:async()=>undefined};
  const commands=[...createHostWorkspaceCommandDefinitions(port),...createHostAssetCommandDefinitions(port)];
  const capture=commands.find(tool=>tool.id==="workspace.import")!;
  const adopt=commands.find(tool=>tool.id==="assets.adopt")!;
  expect(capture.description).toContain("file_references");
  expect(capture.description).toContain("creation.source.adopt");
  expect(adopt.description).toContain("revise_document");
  for(const command of [capture,adopt])expect(command).toMatchObject({sideEffect:"local-write",approval:"conditional",idempotency:"keyed"});
});
const READ_COMMAND_ID = `cmd_${"b".repeat(32)}`;
const WRITE_COMMAND_ID = `cmd_${"c".repeat(32)}`;
const autonomy: AgentAutonomyPolicyV1 = {
  allow_safe_local_reads: true,
  allow_safe_local_writes: true,
  max_parallel_workers: 1,
};
const approval = {
  approval_id: "approval-workspace-test",
  approved_commands: [{ id: "workspace.write-text", version: "1.0.0" as const }],
  budget: {
    max_approval_points: 1,
    max_cost_microunits: 0,
    max_time_ms: 10_000,
    max_tool_calls: 8,
  },
  bundle_digest: "a".repeat(64),
};

function context(
  activeTask = task(),
  policy: AgentAutonomyPolicyV1 = autonomy,
) {
  return { approval, autonomy: policy, signal: new AbortController().signal, task: activeTask };
}

function task(allowed: readonly string[] = [
  "workspace.list",
  "workspace.read-text",
  "workspace.write-text",
]): AgentTaskV1 {
  return {
    allocated_write_paths: ["drafts/script.md"],
    allowed_commands: allowed.map((id) => ({ id, version: "1.0.0" })),
    depends_on: [],
    goal: "Prepare a script artifact.",
    id: TASK_ID,
    max_retries: 1,
    max_turns: 4,
    required_artifact_kinds: [],
    skill: { id: "script-to-video", version: "1.0.0" },
    worker_role: "script-to-video-worker",
  };
}

function workspace(options: { readonly fail_first_write?: boolean } = {}) {
  const calls: string[] = [];
  let writeFailed = false;
  const port: AgentWorkspacePort = {
    async list(path, signal) {
      signal.throwIfAborted();
      calls.push(`list:${path ?? "<root>"}`);
      return [{ kind: "file", path: "brief.md", size_bytes: 12 }];
    },
    async readText(path, maxBytes, signal) {
      signal.throwIfAborted();
      calls.push(`read:${path}:${maxBytes}`);
      return {
        bytes: 12,
        content: "hello world!",
        digest: "d".repeat(64),
        truncated: false,
      };
    },
    async writeText(path, content, signal) {
      signal.throwIfAborted();
      calls.push(`write:${path}:${content}`);
      if (options.fail_first_write === true && !writeFailed) {
        writeFailed = true;
        throw new Error("temporary workspace failure");
      }
      return { bytes: 12, digest: "e".repeat(64), path };
    },
  };
  return { calls, port };
}

describe("Agent workspace command boundary", () => {
  it("publishes a stable command catalog and executes bounded reads", async () => {
    const harness = workspace();
    const registry = new AgentCommandRegistry(createWorkspaceCommandDefinitions(harness.port));

    expect(registry.snapshot().map((command) => command.id)).toEqual([
      "workspace.list",
      "workspace.read-text",
      "workspace.write-text",
    ]);

    const output = await registry.execute({
      command: { id: "workspace.read-text", version: "1.0.0" },
      command_id: READ_COMMAND_ID,
      input: { max_bytes: 64, path: "brief.md" },
      schema_version: 1,
      task_id: TASK_ID,
    }, context());

    expect(output).toEqual({
      bytes: 12,
      content: "hello world!",
      digest: "d".repeat(64),
      truncated: false,
    });
    expect(harness.calls).toEqual(["read:brief.md:64"]);
  });

  it("admits and freezes bounded command input without exposing execution", () => {
    const harness = workspace();
    const registry = new AgentCommandRegistry(createWorkspaceCommandDefinitions(harness.port));
    const admitted = registry.validateInput(
      { id: "workspace.read-text", version: "1.0.0" },
      { max_bytes: 64, path: "brief.md" },
    );
    expect(admitted).toEqual({ max_bytes: 64, path: "brief.md" });
    expect(Object.isFrozen(admitted)).toBe(true);
    expect(() => registry.validateInput(
      { id: "workspace.read-text", version: "1.0.0" },
      { max_bytes: 0, path: "brief.md" },
    )).toThrow();
    expect(harness.calls).toEqual([]);
  });

  it("denies commands outside the worker Skill allowlist", async () => {
    const harness = workspace();
    const registry = new AgentCommandRegistry(createWorkspaceCommandDefinitions(harness.port));

    await expect(registry.execute({
      command: { id: "workspace.read-text", version: "1.0.0" },
      command_id: READ_COMMAND_ID,
      input: { max_bytes: 64, path: "brief.md" },
      schema_version: 1,
      task_id: TASK_ID,
    }, context(task(["workspace.list"])))).rejects.toThrow("not allowed");
    expect(harness.calls).toEqual([]);
  });

  it("requires allocated paths and keyed idempotency for writes", async () => {
    const harness = workspace();
    const registry = new AgentCommandRegistry(createWorkspaceCommandDefinitions(harness.port));
    const base = {
      command: { id: "workspace.write-text", version: "1.0.0" },
      command_id: WRITE_COMMAND_ID,
      input: { content: "hello world!", path: "drafts/script.md" },
      schema_version: 1 as const,
      task_id: TASK_ID,
    };

    await expect(registry.execute(base, context())).rejects.toThrow("idempotency");

    await expect(registry.execute({
      ...base,
      idempotency_key: "f".repeat(64),
      input: { content: "hello world!", path: "drafts/other.md" },
    }, context())).rejects.toThrow("allocated");

    const keyed = { ...base, idempotency_key: "f".repeat(64) };
    const output = await registry.execute(keyed, context());
    await expect(registry.execute(keyed, context())).resolves.toEqual(output);
    await expect(registry.execute({
      ...keyed,
      input: { content: "changed", path: "drafts/script.md" },
    }, context())).rejects.toThrow("different request");
    expect(output).toEqual({ bytes: 12, digest: "e".repeat(64), path: "drafts/script.md" });
    expect(harness.calls).toEqual(["write:drafts/script.md:hello world!"]);
  });

  it("keeps ordinary keyed workspace failures retryable", async () => {
    const harness = workspace({ fail_first_write: true });
    const registry = new AgentCommandRegistry(createWorkspaceCommandDefinitions(harness.port));
    const write = {
      command: { id: "workspace.write-text", version: "1.0.0" as const },
      command_id: WRITE_COMMAND_ID,
      idempotency_key: "f".repeat(64),
      input: { content: "hello world!", path: "drafts/script.md" },
      schema_version: 1 as const,
      task_id: TASK_ID,
    };

    await expect(registry.execute(write, context())).rejects.toThrow("temporary workspace failure");
    await expect(registry.execute(write, context())).resolves.toEqual({
      bytes: 12,
      digest: "e".repeat(64),
      path: "drafts/script.md",
    });
    expect(harness.calls).toEqual([
      "write:drafts/script.md:hello world!",
      "write:drafts/script.md:hello world!",
    ]);
  });

  it("enforces the run autonomy envelope before workspace reads or writes", async () => {
    const harness = workspace();
    const registry = new AgentCommandRegistry(createWorkspaceCommandDefinitions(harness.port));
    const noLocalAuthority: AgentAutonomyPolicyV1 = {
      allow_safe_local_reads: false,
      allow_safe_local_writes: false,
      max_parallel_workers: 1,
    };

    await expect(registry.execute({
      command: { id: "workspace.read-text", version: "1.0.0" },
      command_id: READ_COMMAND_ID,
      input: { max_bytes: 64, path: "brief.md" },
      schema_version: 1,
      task_id: TASK_ID,
    }, context(task(), noLocalAuthority))).rejects.toThrow("local reads");

    await expect(registry.execute({
      command: { id: "workspace.write-text", version: "1.0.0" },
      command_id: WRITE_COMMAND_ID,
      idempotency_key: "f".repeat(64),
      input: { content: "hello world!", path: "drafts/script.md" },
      schema_version: 1,
      task_id: TASK_ID,
    }, context(task(), noLocalAuthority))).rejects.toThrow("local writes");
    expect(harness.calls).toEqual([]);
  });

  it("forwards cancellation and rejects oversized UTF-8 writes before the port", async () => {
    const harness = workspace();
    const registry = new AgentCommandRegistry(createWorkspaceCommandDefinitions(harness.port));
    const controller = new AbortController();
    controller.abort();

    await expect(registry.execute({
      command: { id: "workspace.list", version: "1.0.0" },
      command_id: READ_COMMAND_ID,
      input: {},
      schema_version: 1,
      task_id: TASK_ID,
    }, { ...context(), signal: controller.signal })).rejects.toThrow();

    await expect(registry.execute({
      command: { id: "workspace.write-text", version: "1.0.0" },
      command_id: WRITE_COMMAND_ID,
      idempotency_key: "f".repeat(64),
      input: { content: "界".repeat(90_000), path: "drafts/script.md" },
      schema_version: 1,
      task_id: TASK_ID,
    }, context())).rejects.toThrow("byte limit");
    expect(harness.calls).toEqual([]);
  });

  it("exposes approved directory, move, and removal mutations only when the port supports them", async () => {
    const calls: string[] = [];
    const base = workspace().port;
    const extended: AgentWorkspacePort = {
      ...base,
      async createDirectory(path, signal) {
        signal.throwIfAborted();
        calls.push(`mkdir:${path}`);
        return { created: true, path };
      },
      async move(source, destination, signal) {
        signal.throwIfAborted();
        calls.push(`move:${source}:${destination}`);
        return { from: source, moved: true, to: destination };
      },
      async remove(path, recursive, signal) {
        signal.throwIfAborted();
        calls.push(`remove:${path}:${recursive}`);
        return { removed: true };
      },
    };
    const registry = new AgentCommandRegistry(createWorkspaceCommandDefinitions(extended));
    expect(registry.snapshot().map(({ id }) => id)).toEqual([
      "workspace.create-directory",
      "workspace.list",
      "workspace.move",
      "workspace.read-text",
      "workspace.remove",
      "workspace.write-text",
    ]);
    const allowed = {
      ...task([
        "workspace.create-directory",
        "workspace.move",
        "workspace.remove",
      ]),
      allocated_write_paths: ["drafts", "drafts/script.md", "archive/script.md"],
    };
    const approved = {
      ...context(allowed),
      approval: {
        ...approval,
        approved_commands: allowed.allowed_commands,
      },
    };
    await expect(registry.execute({
      command: { id: "workspace.create-directory", version: "1.0.0" },
      command_id: `cmd_${"1".repeat(32)}`,
      idempotency_key: "1".repeat(64),
      input: { path: "drafts" },
      schema_version: 1,
      task_id: TASK_ID,
    }, approved)).resolves.toEqual({ created: true, path: "drafts" });
    await expect(registry.execute({
      command: { id: "workspace.move", version: "1.0.0" },
      command_id: `cmd_${"2".repeat(32)}`,
      idempotency_key: "2".repeat(64),
      input: { from: "drafts/script.md", to: "archive/script.md" },
      schema_version: 1,
      task_id: TASK_ID,
    }, approved)).resolves.toMatchObject({ moved: true });
    await expect(registry.execute({
      command: { id: "workspace.remove", version: "1.0.0" },
      command_id: `cmd_${"3".repeat(32)}`,
      idempotency_key: "3".repeat(64),
      input: { path: "archive/script.md", recursive: false },
      schema_version: 1,
      task_id: TASK_ID,
    }, approved)).resolves.toEqual({ removed: true });
    await expect(registry.execute({
      command: { id: "workspace.remove", version: "1.0.0" },
      command_id: `cmd_${"4".repeat(32)}`,
      idempotency_key: "4".repeat(64),
      input: { path: "unallocated", recursive: true },
      schema_version: 1,
      task_id: TASK_ID,
    }, approved)).rejects.toThrow("allocated");
    expect(calls).toEqual([
      "mkdir:drafts",
      "move:drafts/script.md:archive/script.md",
      "remove:archive/script.md:false",
    ]);
  });
});

it("registers bounded asset commands separately from single-root generic workspace copies",()=>{
 const commands=createHostAssetCommandDefinitions({execute:async()=>({schema_version:1}),lookup:async()=>undefined});
 expect(commands.map(command=>command.id)).toEqual(["assets.query","assets.adopt","assets.archive","assets.export","assets.import","assets.register","assets.promote","assets.copy","assets.edit","assets.restore","assets.impact"]);
 const query=commands[0]!;expect(query.inputSchema.safeParse({schema_version:1,operation:"query",query:{schema_version:1,limit:51}}).success).toBe(false);
 expect(query.inputSchema.safeParse({schema_version:1,operation:"query",query:{schema_version:1,match:"semantic",name:"late train"}}).success).toBe(true);
 expect(query.description).toContain("semantic");
 expect(query.inputSchema.safeParse({schema_version:1,operation:"query",query:{schema_version:1},root_path:"/other-project"}).success).toBe(false);
 expect(commands[1]!.idempotency).toBe("keyed");for(const command of commands.slice(1).filter(command=>command.id!=="assets.impact"))expect(command.sideEffect).toBe("local-write");
 expect(commands.find(command=>command.id==="assets.impact")?.sideEffect).toBe("local-read");
 const edit=commands.find(command=>command.id==="assets.edit")!;expect(edit.inputSchema.safeParse({schema_version:1,operation:"edit",version:{scope:{kind:"global"},asset_id:"cup",revision:1,digest:"a".repeat(64)},root_path:"/tmp"}).success).toBe(false);
});

it("admits bounded exact current-task replacement media references without native paths",()=>{
 const edit=createHostAssetCommandDefinitions({execute:async()=>({}),lookup:async()=>undefined}).find(command=>command.id==="assets.edit")!;
 const ref={schema_version:1,id:"res_"+"a".repeat(26),task_id:"task_"+"a".repeat(26),digest:"a".repeat(64)};
 const base={schema_version:1,operation:"edit",version:{scope:{kind:"global"},asset_id:"logo",revision:1,digest:"a".repeat(64)}};
 expect(edit.inputSchema.safeParse({...base,replacement:{resource:ref}}).success).toBe(true);
 expect(edit.inputSchema.safeParse({...base,replacement:{resource:ref,path:"/tmp/media.png"}}).success).toBe(false);
});
