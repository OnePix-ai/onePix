import { createHash } from "node:crypto";
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";
import type { AgentTraceEventV1, JsonValue } from "@onepix/agent-contracts";
import { AgentCommandRegistry } from "@onepix/agent-execution";
import { TaskTemplateService } from "@onepix/application";
import type { UtilityCommand, UtilityEvent } from "@onepix/contracts";
import type { TaskTemplateRecordV1 } from "@onepix/domain";
import { LibraryManagementService } from "@onepix/library-management";
import {
  FileLibraryApprovalStore,
  FileLibraryAuditStore,
  FileLibraryRecordRepository,
  FsProjectRepository,
  FsTaskTemplateRepository,
} from "@onepix/persistence";
import { SkillRegistry, skillManifestSchema } from "@onepix/skills";

import {
  FileAgentTraceSink,
  createUtilityConfigurationCapabilities,
} from "../../src/utility/agent/configuration-capabilities.js";
import { createUtilityRuntime, type UtilityPort } from "../../src/utility/runtime.js";

const taskId = `agtask_${"a".repeat(32)}`;
const commandId = `cmd_${"b".repeat(32)}`;

function request(id: string, input: JsonValue, keyed = false) {
  return {
    command: { id, version: "1.0.0" as const },
    command_id: commandId,
    ...(keyed ? { idempotency_key: "c".repeat(64) } : {}),
    input,
    schema_version: 1 as const,
    task_id: taskId,
  };
}

function context(
  ids: readonly string[],
  approved = ids,
  signal: AbortSignal = new AbortController().signal,
) {
  return {
    approval: {
      approval_id: "approval-configuration",
      approved_commands: approved.map((id) => ({ id, version: "1.0.0" as const })),
      budget: { max_approval_points: 1, max_cost_microunits: 0, max_time_ms: 10_000, max_tool_calls: 16 },
      bundle_digest: "d".repeat(64),
    },
    autonomy: { allow_safe_local_reads: true, allow_safe_local_writes: true, max_parallel_workers: 1 },
    signal,
    task: {
      allocated_write_paths: [],
      allowed_commands: ids.map((id) => ({ id, version: "1.0.0" as const })),
      depends_on: [],
      goal: "Manage configuration",
      id: taskId,
      max_retries: 0,
      max_turns: 1,
      required_artifact_kinds: ["configuration-receipt"],
      skill: { id: "configuration-management", version: "1.0.0" as const },
      worker_role: "configuration-management-worker",
    },
  };
}

function traceEvent(index = 0): AgentTraceEventV1 {
  return {
    approval: { approval_id: "approval-configuration", decision: "approved" },
    arguments: { index },
    budget_consumption: {
      approval_requests: 0,
      cost_microunits: 0,
      time_ms: 0,
      tool_calls: 1,
    },
    model: {
      id: "agent-command-adapter",
      prompt_hash: "0".repeat(64),
      prompt_version: "1.0.0",
    },
    pipeline_task_id: `agent_${taskId}`,
    schema_version: 1,
    skill: { id: "configuration-management", version: "1.0.0" },
    tool: { id: "task-template.create", version: "1.0.0" },
  };
}

function harness() {
  const createTaskTemplate = vi.fn(async (input) => ({
    ...input,
    created_at: "2026-08-20T00:00:00.000Z",
    revision: 0,
    schema_version: 1 as const,
    task_template_id: `task_template_${"e".repeat(26)}`,
    updated_at: "2026-08-20T00:00:00.000Z",
  }));
  const taskTemplates = {
    create: createTaskTemplate,
    async list() { return []; },
    async remove() { return { removed: true as const }; },
    async update() { throw new Error("unused"); },
  };
  const renderStyles = {
    async create() { throw new Error("unused"); },
    async list() { return { builtins: [], managed: [] }; },
    async remove() { return { removed: true as const }; },
    async update() { throw new Error("unused"); },
  };
  const capabilities = createUtilityConfigurationCapabilities({
    clock: { now: () => new Date("2026-08-20T00:00:00.000Z") },
    library: {
      async get() { return undefined; },
      async list() { return []; },
      async mutate(_input) { return { current: null, schema_version: 1 as const, status: "conflict" as const }; },
    },
    monitor: { async report() {} },
    renderStyles,
    taskTemplates,
    trace: { async emit() {} },
  });
  return { capabilities, createTaskTemplate, renderStyles, taskTemplates };
}

class RuntimePort implements UtilityPort {
  readonly events: UtilityEvent[] = [];
  listener: ((value: unknown) => void) | undefined;
  onMessage(listener: (value: unknown) => void) { this.listener = listener; return () => { this.listener = undefined; }; }
  postMessage(event: UtilityEvent) { this.events.push(event); }
  send(command: UtilityCommand) { this.listener?.(command); }
}

describe("Utility configuration capabilities", () => {
  it("publishes one frozen eleven-entry Tool and command catalog", () => {
    const { capabilities } = harness();
    const expected = [
      "library.change-request", "library.draft-upsert", "library.read",
      "render-style.create", "render-style.list", "render-style.remove", "render-style.update",
      "task-template.create", "task-template.list", "task-template.remove", "task-template.update",
    ];
    expect(capabilities.tools.map(({ id }) => id).sort()).toEqual(expected);
    expect(capabilities.commands.map(({ id }) => id).sort()).toEqual(expected);
    expect(Object.isFrozen(capabilities)).toBe(true);
    expect(Object.isFrozen(capabilities.tools)).toBe(true);
    expect(Object.isFrozen(capabilities.commands)).toBe(true);
  });

  it("lets AgentCommandRegistry deny approval before the shared service mutates", async () => {
    const { capabilities, createTaskTemplate } = harness();
    const registry = new AgentCommandRegistry(capabilities.commands);
    const input = {
      description: "",
      display_name: "T",
      draft: { goal: "G", kind: "agent" as const },
      project_id: `project_${"a".repeat(26)}`,
      task_display_title: "T",
    };
    await expect(registry.execute(
      request("task-template.create", input, true),
      context(["task-template.create"], []),
    )).rejects.toThrow("outside the approved command grant");
    expect(createTaskTemplate).not.toHaveBeenCalled();
  });

  it("routes manual RPC and Agent commands to the same Utility-owned service object", async () => {
    const { capabilities, createTaskTemplate, renderStyles, taskTemplates } = harness();
    const port = new RuntimePort();
    createUtilityRuntime(port, { now: () => new Date("2026-08-20T00:00:00.000Z") }, {
      configurationService: { renderStyles, taskTemplates },
    });
    const input = {
      description: "",
      display_name: "T",
      draft: { goal: "G", kind: "agent" as const },
      project_id: `project_${"a".repeat(26)}`,
      task_display_title: "T",
    };
    port.send({
      input,
      request_id: `configuration_request_${"f".repeat(26)}`,
      schema_version: 1,
      timestamp: "2026-08-20T00:00:00.000Z",
      type: "configuration.task-template.create",
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(port.events.some(({ type }) => type === "configuration.task-template.created"))
      .toBe(true);
    await capabilities.commandRegistry.execute(
      request("task-template.create", input, true),
      context(["task-template.create"]),
    );
    expect(createTaskTemplate).toHaveBeenCalledTimes(2);
  });

  it("checks Tool cancellation before and after service calls without inventing a signal", async () => {
    let aborted = false;
    const capabilities = createUtilityConfigurationCapabilities({
      clock: { now: () => new Date("2026-08-20T00:00:00.000Z") },
      library: { async get() { return undefined; }, async list() { return []; }, async mutate() { return { current: null, schema_version: 1 as const, status: "conflict" as const }; } },
      monitor: { async report() {} },
      renderStyles: harness().renderStyles,
      taskTemplates: {
        async create() { throw new Error("unused"); },
        async list() { aborted = true; return []; },
        async remove() { throw new Error("unused"); },
        async update() { throw new Error("unused"); },
      },
      trace: { async emit() {} },
    });
    const cancellation = Object.freeze({
      get aborted() { return aborted; },
      throwIfAborted() { if (aborted) throw new Error("cancelled"); },
    });
    await expect(capabilities.configurationPort.listTaskTemplates(undefined, cancellation))
      .rejects.toThrow("cancelled");
  });

  it.each([
    {
      id: "task-template.create",
      input: {
        description: "Created",
        display_name: "Created",
        draft: { goal: "Created", kind: "agent" },
        project_id: `project_${"a".repeat(26)}`,
        task_display_title: "Created",
      },
      output: {
        created_at: "2026-08-20T00:00:00.000Z",
        description: "Created",
        display_name: "Created",
        draft: { goal: "Created", kind: "agent" },
        project_id: `project_${"a".repeat(26)}`,
        revision: 0,
        schema_version: 1,
        task_display_title: "Created",
        task_template_id: `task_template_${"e".repeat(26)}`,
        updated_at: "2026-08-20T00:00:00.000Z",
      },
    },
    {
      id: "task-template.update",
      input: {
        description: "Updated",
        display_name: "Updated",
        draft: { kind: "motion", prompt: "Updated" },
        expected_revision: 0,
        task_display_title: "Updated",
        task_template_id: `task_template_${"e".repeat(26)}`,
      },
      output: {
        created_at: "2026-08-20T00:00:00.000Z",
        description: "Updated",
        display_name: "Updated",
        draft: { kind: "motion", prompt: "Updated" },
        project_id: `project_${"a".repeat(26)}`,
        revision: 1,
        schema_version: 1,
        task_display_title: "Updated",
        task_template_id: `task_template_${"e".repeat(26)}`,
        updated_at: "2026-08-20T00:00:01.000Z",
      },
    },
    {
      id: "task-template.remove",
      input: {
        expected_revision: 1,
        task_template_id: `task_template_${"e".repeat(26)}`,
      },
      output: { removed: true },
    },
  ] as const)("returns and traces the committed $id receipt exactly once after cancellation", async ({
    id,
    input,
    output,
  }) => {
    const controller = new AbortController();
    let mutationCalls = 0;
    const commit = () => {
      mutationCalls += 1;
      controller.abort();
    };
    const traces: AgentTraceEventV1[] = [];
    const capabilities = createUtilityConfigurationCapabilities({
      clock: { now: () => new Date("2026-08-20T00:00:00.000Z") },
      library: { async get() { return undefined; }, async list() { return []; }, async mutate() { return { current: null, schema_version: 1 as const, status: "conflict" as const }; } },
      monitor: { async report() {} },
      renderStyles: harness().renderStyles,
      taskTemplates: {
        async create() {
          commit();
          return output as unknown as TaskTemplateRecordV1;
        },
        async list() { return []; },
        async remove() {
          commit();
          return output as unknown as { readonly removed: true };
        },
        async update() {
          commit();
          return output as unknown as TaskTemplateRecordV1;
        },
      },
      trace: { async emit(event) { traces.push(event); } },
    });
    const command = request(id, input as JsonValue, true);
    await expect(capabilities.commandRegistry.execute(
      command,
      context([id], [id], controller.signal),
    )).resolves.toEqual(output);
    expect(controller.signal.aborted).toBe(true);
    expect(traces).toHaveLength(1);

    await expect(capabilities.commandRegistry.execute(
      command,
      context([id]),
    )).resolves.toEqual(output);
    expect(mutationCalls).toBe(1);
    expect(traces).toHaveLength(1);
  });

  it("aborts manual RPC with the real service AbortSignal on duplicate cancellation", async () => {
    const port = new RuntimePort();
    let observed: AbortSignal | undefined;
    const taskTemplates = {
      async create() { throw new Error("unused"); },
      async list(_projectId: unknown, signal: AbortSignal) {
        observed = signal;
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
        return [];
      },
      async remove() { throw new Error("unused"); },
      async update() { throw new Error("unused"); },
    };
    createUtilityRuntime(port, { now: () => new Date("2026-08-20T00:00:00.000Z") }, {
      configurationService: { renderStyles: harness().renderStyles, taskTemplates },
    });
    const command = {
      request_id: `configuration_request_${"g".repeat(26)}`,
      schema_version: 1 as const,
      timestamp: "2026-08-20T00:00:00.000Z",
      type: "configuration.task-template.list" as const,
    };
    port.send(command);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(observed?.aborted).toBe(false);
    port.send(command);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(observed?.aborted).toBe(true);
    expect(port.events.filter(({ request_id }) => request_id === command.request_id))
      .toEqual([]);
  });

  it("creates a Memory draft through a real LibraryManagementService", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-configuration-library-"));
    try {
      const service = new LibraryManagementService({
        approvalLifetimeMs: 60_000,
        approvals: new FileLibraryApprovalStore(root),
        audit: new FileLibraryAuditStore(root),
        clock: { now: () => "2026-08-20T00:00:00.000Z" },
        digest: {
          async digest(value) {
            return createHash("sha256").update(JSON.stringify(value)).digest("hex");
          },
        },
        ids: {
          nextApprovalId: () => "approval.configuration",
          nextAuditEventId: () => "audit.configuration",
        },
        materialization: { async apply() {}, async remove() {} },
        packaged: { get: () => undefined, list: () => [] },
        records: new FileLibraryRecordRepository(root),
        skills: { async activate() {}, async validate() { return []; } },
      });
      const capabilities = createUtilityConfigurationCapabilities({
        clock: { now: () => new Date("2026-08-20T00:00:00.000Z") },
        library: service,
        monitor: { async report() {} },
        renderStyles: harness().renderStyles,
        taskTemplates: harness().taskTemplates,
        trace: { async emit() {} },
      });
      await capabilities.commandRegistry.execute(request("library.draft-upsert", {
        record: {
          content: "Prefer concise answers.",
          kind: "memory",
          name: "Response preference",
          scope: "global",
        },
        record_id: "memory.response-preference",
      }, true), context(["library.draft-upsert"]));
      await expect(service.get("memory.response-preference")).resolves.toMatchObject({
        kind: "memory",
        origin: "agent-created",
        revision: 0,
      });
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("preserves stale revisions through AgentCommandRegistry and real configuration storage", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-configuration-service-"));
    const projectRoot = await mkdtemp(join(tmpdir(), "onepix-configuration-project-"));
    try {
      const projects = new FsProjectRepository(join(root, "projects"));
      const templates = new FsTaskTemplateRepository(join(root, "task-templates"));
      const projectId = `project_${"h".repeat(26)}`;
      const templateId = `task_template_${"i".repeat(26)}`;
      await projects.create({
        created_at: "2026-08-20T00:00:00.000Z",
        display_name: "Configuration",
        project_id: projectId,
        root_path: projectRoot,
        schema_version: 1,
        updated_at: "2026-08-20T00:00:00.000Z",
      });
      const taskTemplates = new TaskTemplateService({
        clock: { now: () => new Date("2026-08-20T00:00:00.000Z") },
        nextTaskTemplateId: () => templateId,
        projects,
        templates,
      });
      await taskTemplates.create({
        description: "Current",
        display_name: "Current",
        draft: { goal: "Current", kind: "agent" },
        project_id: projectId,
        task_display_title: "Current",
      });
      const capabilities = createUtilityConfigurationCapabilities({
        clock: { now: () => new Date("2026-08-20T00:00:00.000Z") },
        library: { async get() { return undefined; }, async list() { return []; }, async mutate() { return { current: null, schema_version: 1 as const, status: "conflict" as const }; } },
        monitor: { async report() {} },
        renderStyles: harness().renderStyles,
        taskTemplates,
        trace: { async emit() {} },
      });
      await expect(capabilities.commandRegistry.execute(
        request("task-template.update", {
          description: "Stale",
          display_name: "Stale",
          draft: { kind: "motion", prompt: "Stale" },
          expected_revision: 1,
          task_display_title: "Stale",
          task_template_id: templateId,
        }, true),
        context(["task-template.update"]),
      )).rejects.toThrow();
      await expect(taskTemplates.list(projectId)).resolves.toMatchObject([{ revision: 0 }]);
    } finally {
      await rm(root, { force: true, recursive: true });
      await rm(projectRoot, { force: true, recursive: true });
    }
  });

  it("rejects a Skill execution command absent from the closed catalog", () => {
    const { capabilities } = harness();
    const manifest = skillManifestSchema.parse({
      allowed_tools: [{ id: "library.read", version: "1.0.0" }],
      execution: {
        allowed_commands: [{ id: "configuration.unregistered", version: "1.0.0" }],
        completion_artifact_kinds: ["configuration-receipt"],
        max_retries: 0,
        max_turns: 1,
        worker_role: "configuration-management-worker",
      },
      id: "configuration-management",
      input_schema: { additionalProperties: false, properties: { kind: { const: "configuration-management", type: "string" } }, required: ["kind"], type: "object" },
      instructions: "Manage bounded configuration.",
      output_schema: { additionalProperties: false, properties: { kind: { const: "agent-plan-candidate-v2", type: "string" } }, required: ["kind"], type: "object" },
      schema_version: 1,
      version: "1.0.0",
    });
    expect(() => new SkillRegistry(
      capabilities.toolRegistry,
      [manifest],
      capabilities.commands,
    )).toThrow("Unknown Agent command");
  });
});

describe("FileAgentTraceSink", () => {
  it("requires a normalized absolute trusted root", () => {
    expect(() => new FileAgentTraceSink("relative-agent-root")).toThrow();
    expect(() => new FileAgentTraceSink("/tmp/onepix/child/../agent")).toThrow();
  });

  it("rejects a preplaced symlink without modifying its target", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-trace-symlink-")));
    const target = join(root, "target.jsonl");
    const agentRoot = join(root, "agent");
    try {
      await mkdir(agentRoot, { mode: 0o700 });
      await writeFile(target, "untouched\n", { mode: 0o600 });
      await symlink(target, join(agentRoot, "tool-traces.v1.jsonl"));
      const sink = new FileAgentTraceSink(agentRoot);
      await expect(sink.emit(traceEvent())).rejects.toThrow();
      await expect(readFile(target, "utf8")).resolves.toBe("untouched\n");
      await rm(join(agentRoot, "tool-traces.v1.jsonl"));
      await expect(sink.emit(traceEvent(1))).resolves.toBeUndefined();
      const recovered = await readFile(join(agentRoot, "tool-traces.v1.jsonl"), "utf8");
      expect(JSON.parse(recovered).arguments.index).toBe(1);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("rejects a symlinked trace root", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-trace-links-")));
    const realAgentRoot = join(root, "agent");
    const linkedAgentRoot = join(root, "agent-link");
    try {
      await mkdir(realAgentRoot, { mode: 0o700 });
      await symlink(realAgentRoot, linkedAgentRoot);
      await expect(new FileAgentTraceSink(linkedAgentRoot).emit(traceEvent())).rejects.toThrow();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("rejects multiply-linked files and non-regular trace targets", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-trace-targets-")));
    const agentRoot = join(root, "agent");
    const hardLinkSource = join(root, "hard-link-source.jsonl");
    try {
      await mkdir(agentRoot, { mode: 0o700 });
      await writeFile(hardLinkSource, "", { mode: 0o600 });
      await link(hardLinkSource, join(agentRoot, "tool-traces.v1.jsonl"));
      await expect(new FileAgentTraceSink(agentRoot).emit(traceEvent())).rejects.toThrow();
      expect((await lstat(hardLinkSource)).nlink).toBe(2);
      await expect(readFile(hardLinkSource, "utf8")).resolves.toBe("");

      await rm(join(agentRoot, "tool-traces.v1.jsonl"));
      await mkdir(join(agentRoot, "tool-traces.v1.jsonl"));
      await expect(new FileAgentTraceSink(agentRoot).emit(traceEvent())).rejects.toThrow();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("repairs existing directory and regular-file permissions", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-trace-mode-")));
    const agentRoot = join(root, "agent");
    const tracePath = join(agentRoot, "tool-traces.v1.jsonl");
    try {
      await mkdir(agentRoot, { mode: 0o755 });
      await chmod(agentRoot, 0o755);
      await writeFile(tracePath, "", { mode: 0o644 });
      await chmod(tracePath, 0o644);
      await new FileAgentTraceSink(agentRoot).emit(traceEvent());
      expect((await lstat(agentRoot)).mode & 0o777).toBe(0o700);
      expect((await lstat(tracePath)).mode & 0o777).toBe(0o600);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("serializes concurrent validated events into complete ordered JSONL records", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-trace-concurrent-")));
    const agentRoot = join(root, "agent");
    try {
      const sink = new FileAgentTraceSink(agentRoot);
      await Promise.all(Array.from({ length: 64 }, (_, index) => sink.emit(traceEvent(index))));
      const lines = (await readFile(join(agentRoot, "tool-traces.v1.jsonl"), "utf8"))
        .trimEnd().split("\n");
      expect(lines).toHaveLength(64);
      expect(lines.map((line) => JSON.parse(line).arguments.index))
        .toEqual(Array.from({ length: 64 }, (_, index) => index));
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("rejects an invalid event without poisoning the serialized queue", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-trace-invalid-")));
    const agentRoot = join(root, "agent");
    try {
      const sink = new FileAgentTraceSink(agentRoot);
      await expect(sink.emit({ schema_version: 1 } as never)).rejects.toThrow();
      await expect(lstat(join(agentRoot, "tool-traces.v1.jsonl"))).rejects.toMatchObject({ code: "ENOENT" });
      await expect(sink.emit(traceEvent(1))).resolves.toBeUndefined();
      const line = await readFile(join(agentRoot, "tool-traces.v1.jsonl"), "utf8");
      expect(JSON.parse(line).arguments.index).toBe(1);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
});
