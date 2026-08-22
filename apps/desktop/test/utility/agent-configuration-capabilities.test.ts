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
import { RenderStyleService } from "@onepix/application";
import type { UtilityCommand, UtilityEvent } from "@onepix/contracts";
import {
  defaultRenderStyleIntent,
  defaultRenderStyleSpec,
  renderStyleRecordSchema,
  templateBundleRefSchema,
  type RenderStyleCreateInputV2,
  type RenderStyleRecordV2,
} from "@onepix/domain";
import { LibraryManagementService } from "@onepix/library-management";
import {
  FileLibraryApprovalStore,
  FileLibraryAuditStore,
  FileLibraryRecordRepository,
  FsRenderStyleRepository,
} from "@onepix/persistence";
import { SkillRegistry, skillManifestSchema } from "@onepix/skills";

import {
  FileAgentTraceSink,
  createUtilityConfigurationCapabilities,
} from "../../src/utility/agent/configuration-capabilities.js";
import { createUtilityRuntime, type UtilityPort } from "../../src/utility/runtime.js";

const taskId = `agtask_${"a".repeat(32)}`;
const commandId = `cmd_${"b".repeat(32)}`;
const timestamp = "2026-08-20T00:00:00.000Z";
const baseBundle = templateBundleRefSchema.parse({
  digest: "a".repeat(64),
  id: "onepix.1080x1920.editorial",
  version: "1.0.0",
});
const renderStyleId = `render_style_${"e".repeat(26)}`;
const utilityBuiltinEntry = {
  agentMetadata: {
    compatibleInputs: ["image"] as const,
    summary: "Editorial poster style",
    tags: ["editorial"] as const,
    visualTraits: ["warm"] as const,
  },
  canvas: { dpr: 1 as const, height: 1920, width: 1080 },
  category: "image" as const,
  digest: baseBundle.digest,
  displayName: "Editorial",
  id: baseBundle.id,
  version: baseBundle.version,
};
const runtimeBuiltinEntry = {
  agentMetadata: {
    compatibleInputs: ["image"] as ("image" | "video")[],
    summary: "Editorial poster style",
    tags: ["editorial"],
    visualTraits: ["warm"],
  },
  canvas: { dpr: 1 as const, height: 1920, width: 1080 },
  category: "image" as const,
  digest: baseBundle.digest,
  displayName: "Editorial",
  hidden: false,
  id: baseBundle.id,
  parameters: {},
  version: baseBundle.version,
};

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
    tool: { id: "render-style.create", version: "1.0.0" },
  };
}

function renderStyleCreateInput(
  overrides: Partial<RenderStyleCreateInputV2> = {},
): RenderStyleCreateInputV2 {
  return {
    base_bundle: baseBundle,
    description: "Created",
    display_name: "Created",
    intent: defaultRenderStyleIntent,
    spec: defaultRenderStyleSpec,
    ...overrides,
  };
}

function renderStyleRecord(
  overrides: Partial<RenderStyleRecordV2> = {},
): RenderStyleRecordV2 {
  return renderStyleRecordSchema.parse({
    ...renderStyleCreateInput(),
    bundle: templateBundleRefSchema.parse({
      digest: "d".repeat(64),
      id: `onepix.1080x1920.user-${"e".repeat(26)}`,
      version: "1.0.0",
    }),
    created_at: timestamp,
    render_style_id: renderStyleId,
    revision: 0,
    schema_version: 2,
    updated_at: timestamp,
    ...overrides,
  });
}

function harness() {
  const createRenderStyle = vi.fn(async (input: RenderStyleCreateInputV2) =>
    renderStyleRecord(input)
  );
  const renderStyles = {
    create: createRenderStyle,
    async list() { return { builtins: [utilityBuiltinEntry], managed: [] }; },
    async remove() { return { removed: true as const }; },
    async update() {
      return renderStyleRecord({
        bundle: templateBundleRefSchema.parse({
          digest: "f".repeat(64),
          id: `onepix.1080x1920.user-${"e".repeat(26)}`,
          version: "1.0.1",
        }),
        description: "Updated",
        display_name: "Updated",
        intent: { content_focus: "visual", moods: ["warm"], use_cases: ["launch"] },
        revision: 1,
        spec: {
          ...defaultRenderStyleSpec,
          typography: { ...defaultRenderStyleSpec.typography, title_size_px: 96 },
        },
        updated_at: "2026-08-20T00:00:01.000Z",
      });
    },
  };
  const capabilities = createUtilityConfigurationCapabilities({
    clock: { now: () => new Date(timestamp) },
    library: {
      async get() { return undefined; },
      async list() { return []; },
      async mutate(_input) { return { current: null, schema_version: 1 as const, status: "conflict" as const }; },
    },
    monitor: { async report() {} },
    renderStyles,
    trace: { async emit() {} },
  });
  return { capabilities, createRenderStyle, renderStyles };
}

class RuntimePort implements UtilityPort {
  readonly events: UtilityEvent[] = [];
  listener: ((value: unknown) => void) | undefined;
  onMessage(listener: (value: unknown) => void) { this.listener = listener; return () => { this.listener = undefined; }; }
  postMessage(event: UtilityEvent) { this.events.push(event); }
  send(command: UtilityCommand) { this.listener?.(command); }
}

describe("Utility configuration capabilities", () => {
  it("publishes one frozen seven-entry Tool and command catalog", () => {
    const { capabilities } = harness();
    const expected = [
      "library.change-request", "library.draft-upsert", "library.read",
      "render-style.create", "render-style.list", "render-style.remove", "render-style.update",
    ];
    expect(capabilities.tools.map(({ id }) => id).sort()).toEqual(expected);
    expect(capabilities.commands.map(({ id }) => id).sort()).toEqual(expected);
    expect(capabilities.commandReferences.map(({ id }) => id).sort()).toEqual(expected);
    expect(capabilities.commandReferences.every((reference) =>
      Object.keys(reference).sort().join(",") === "id,version"
    )).toBe(true);
    expect(Object.isFrozen(capabilities)).toBe(true);
    expect(Object.isFrozen(capabilities.tools)).toBe(true);
    expect(Object.isFrozen(capabilities.commands)).toBe(true);
    expect(Object.isFrozen(capabilities.commandReferences)).toBe(true);
    expect(capabilities.commandReferences.every(Object.isFrozen)).toBe(true);
  });

  it("lets AgentCommandRegistry deny approval before the shared service mutates", async () => {
    const { capabilities, createRenderStyle } = harness();
    const registry = new AgentCommandRegistry(capabilities.commands);
    const input = renderStyleCreateInput();
    await expect(registry.execute(
      request("render-style.create", input, true),
      context(["render-style.create"], []),
    )).rejects.toThrow("outside the approved command grant");
    expect(createRenderStyle).not.toHaveBeenCalled();
  });

  it("routes manual RPC and Agent commands to the same Utility-owned service object", async () => {
    const { capabilities, createRenderStyle, renderStyles } = harness();
    const port = new RuntimePort();
    const runtimeRenderStyles = {
      create: renderStyles.create,
      async list() { return { builtins: [runtimeBuiltinEntry], managed: [] }; },
      remove: renderStyles.remove,
      update: renderStyles.update,
    };
    createUtilityRuntime(port, { now: () => new Date(timestamp) }, {
      configurationService: { renderStyles: runtimeRenderStyles },
    });
    const input = renderStyleCreateInput();
    port.send({
      input,
      request_id: `configuration_request_${"f".repeat(26)}`,
      schema_version: 1,
      timestamp,
      type: "configuration.render-style.create",
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(port.events.some(({ type }) => type === "configuration.render-style.created"))
      .toBe(true);
    await capabilities.commandRegistry.execute(
      request("render-style.create", input, true),
      context(["render-style.create"]),
    );
    expect(createRenderStyle).toHaveBeenCalledTimes(2);
  });

  it("checks Tool cancellation before and after service calls without inventing a signal", async () => {
    let aborted = false;
    const capabilities = createUtilityConfigurationCapabilities({
      clock: { now: () => new Date(timestamp) },
      library: {
        async get() { return undefined; },
        async list() { return []; },
        async mutate() { return { current: null, schema_version: 1 as const, status: "conflict" as const }; },
      },
      monitor: { async report() {} },
      renderStyles: {
        async create() { throw new Error("unused"); },
        async list() {
          aborted = true;
          return { builtins: [utilityBuiltinEntry], managed: [] };
        },
        async remove() { throw new Error("unused"); },
        async update() { throw new Error("unused"); },
      },
      trace: { async emit() {} },
    });
    const cancellation = Object.freeze({
      get aborted() { return aborted; },
      throwIfAborted() { if (aborted) throw new Error("cancelled"); },
    });
    await expect(capabilities.configurationPort.listRenderStyles(cancellation))
      .rejects.toThrow("cancelled");
  });

  it.each([
    {
      id: "render-style.create",
      input: renderStyleCreateInput(),
      output: renderStyleRecord(),
    },
    {
      id: "render-style.update",
      input: {
        description: "Updated",
        display_name: "Updated",
        expected_revision: 0,
        intent: { content_focus: "visual", moods: ["warm"], use_cases: ["launch"] },
        render_style_id: renderStyleId,
        spec: {
          ...defaultRenderStyleSpec,
          typography: { ...defaultRenderStyleSpec.typography, title_size_px: 96 },
        },
      },
      output: renderStyleRecord({
        bundle: templateBundleRefSchema.parse({
          digest: "f".repeat(64),
          id: `onepix.1080x1920.user-${"e".repeat(26)}`,
          version: "1.0.1",
        }),
        description: "Updated",
        display_name: "Updated",
        intent: { content_focus: "visual", moods: ["warm"], use_cases: ["launch"] },
        revision: 1,
        spec: {
          ...defaultRenderStyleSpec,
          typography: { ...defaultRenderStyleSpec.typography, title_size_px: 96 },
        },
        updated_at: "2026-08-20T00:00:01.000Z",
      }),
    },
    {
      id: "render-style.remove",
      input: {
        expected_revision: 0,
        render_style_id: renderStyleId,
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
      clock: { now: () => new Date(timestamp) },
      library: {
        async get() { return undefined; },
        async list() { return []; },
        async mutate() { return { current: null, schema_version: 1 as const, status: "conflict" as const }; },
      },
      monitor: { async report() {} },
      renderStyles: {
        async create() {
          commit();
          return output as RenderStyleRecordV2;
        },
        async list() { return { builtins: [utilityBuiltinEntry], managed: [] }; },
        async remove() {
          commit();
          return output as { readonly removed: true };
        },
        async update() {
          commit();
          return output as RenderStyleRecordV2;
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
    const renderStyles = {
      async create() { throw new Error("unused"); },
      async list(signal: AbortSignal) {
        observed = signal;
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
        return { builtins: [], managed: [] };
      },
      async remove() { throw new Error("unused"); },
      async update() { throw new Error("unused"); },
    };
    createUtilityRuntime(port, { now: () => new Date(timestamp) }, {
      configurationService: { renderStyles },
    });
    const command = {
      request_id: `configuration_request_${"g".repeat(26)}`,
      schema_version: 1 as const,
      timestamp,
      type: "configuration.render-style.list" as const,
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
        clock: { now: () => timestamp },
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
        clock: { now: () => new Date(timestamp) },
        library: service,
        monitor: { async report() {} },
        renderStyles: harness().renderStyles,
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
    try {
      const renderStyles = new RenderStyleService({
        builtins: { async list() { return [utilityBuiltinEntry]; } },
        clock: { now: () => new Date(timestamp) },
        compiler: {
          async compile({ revision }) {
            return templateBundleRefSchema.parse({
              digest: revision === 0 ? "d".repeat(64) : "f".repeat(64),
              id: `onepix.1080x1920.user-${"e".repeat(26)}`,
              version: `1.0.${revision}`,
            });
          },
        },
        nextRenderStyleId: () => renderStyleId,
        styles: new FsRenderStyleRepository(join(root, "render-styles")),
      });
      await renderStyles.create(renderStyleCreateInput());
      const capabilities = createUtilityConfigurationCapabilities({
        clock: { now: () => new Date(timestamp) },
        library: {
          async get() { return undefined; },
          async list() { return []; },
          async mutate() { return { current: null, schema_version: 1 as const, status: "conflict" as const }; },
        },
        monitor: { async report() {} },
        renderStyles,
        trace: { async emit() {} },
      });
      await expect(capabilities.commandRegistry.execute(
        request("render-style.update", {
          description: "Stale",
          display_name: "Stale",
          expected_revision: 1,
          intent: defaultRenderStyleIntent,
          render_style_id: renderStyleId,
          spec: defaultRenderStyleSpec,
        }, true),
        context(["render-style.update"]),
      )).rejects.toThrow();
      await expect(renderStyles.list()).resolves.toMatchObject({
        managed: [{ revision: 0 }],
      });
    } finally {
      await rm(root, { force: true, recursive: true });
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
