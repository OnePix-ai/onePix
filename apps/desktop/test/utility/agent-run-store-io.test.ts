import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { agentRunSchema, type AgentRunV1 } from "@onepix/agent-execution";

const io = vi.hoisted(() => ({
  afterRenameReplacement: false,
  beforeTargetReplacement: false,
  directorySyncErrorCode: undefined as string | undefined,
  earlyTemporaryLstatFailure: false,
  operations: [] as { readonly flags?: number; readonly kind: string; readonly path: string }[],
  targetLstats: 0,
}));

vi.mock("node:crypto", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:crypto")>(),
  randomBytes: () => Buffer.alloc(16, 0x11),
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    async lstat(path: Parameters<typeof actual.lstat>[0], ...rest: unknown[]) {
      const text = String(path);
      if (io.earlyTemporaryLstatFailure && text.includes(".tmp-")) {
        io.earlyTemporaryLstatFailure = false;
        throw Object.assign(new Error("injected early temp lstat failure"), { code: "EIO" });
      }
      if (io.beforeTargetReplacement && text.endsWith(".v1.json")) {
        io.targetLstats += 1;
        if (io.targetLstats === 5) {
          const attacker = `${text}.attacker`;
          await actual.unlink(text);
          await actual.writeFile(attacker, "attacker", { mode: 0o600 });
          await actual.symlink(attacker, text);
        }
      }
      return actual.lstat(path, ...(rest as []));
    },
    async open(
      path: Parameters<typeof actual.open>[0],
      flags: Parameters<typeof actual.open>[1],
      mode?: Parameters<typeof actual.open>[2],
    ) {
      const text = String(path);
      io.operations.push({
        ...(typeof flags === "number" ? { flags } : {}),
        kind: text.endsWith("/runs") ? "open-directory" : text.includes(".tmp-") ? "open-temporary" : "open-target",
        path: text,
      });
      const handle = await actual.open(path, flags, mode);
      return new Proxy(handle, {
        get(target, property) {
          if (property === "sync") {
            return async () => {
              io.operations.push({
                kind: text.endsWith("/runs") ? "directory-sync" : "file-sync",
                path: text,
              });
              if (text.endsWith("/runs") && io.directorySyncErrorCode !== undefined) {
                throw Object.assign(new Error("injected directory sync failure"), {
                  code: io.directorySyncErrorCode,
                });
              }
              return target.sync();
            };
          }
          const value = Reflect.get(target, property, target) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    },
    async rename(source: string, target: string) {
      io.operations.push({ kind: "rename", path: target });
      await actual.rename(source, target);
      if (io.afterRenameReplacement) {
        await actual.rename(target, `${target}.displaced`);
        await actual.writeFile(target, "{}", { mode: 0o600 });
      }
    },
  };
});

import { FileAgentRunStore } from "../../src/utility/agent/run-store.js";

const RUN_ID = `run_${"a".repeat(32)}`;
const TASK_ID = `agtask_${"b".repeat(32)}`;
const roots: string[] = [];

async function root(label: string): Promise<string> {
  const value = await mkdtemp(join(await realpath(tmpdir()), `onepix-agent-run-io-${label}-`));
  roots.push(value);
  return value;
}

function snapshot(revision: number): AgentRunV1 {
  const budget = { max_approval_points: 0, max_cost_microunits: 0, max_time_ms: 60_000, max_tool_calls: 1 };
  const specification = {
    allocated_write_paths: [],
    allowed_commands: [{ id: "fixture.read", version: "1.0.0" as const }],
    depends_on: [],
    goal: "Read one I/O fixture.",
    id: TASK_ID,
    max_retries: 0,
    max_turns: 1,
    required_artifact_kinds: ["configuration-receipt"],
    skill: { id: "configuration-management", version: "1.0.0" as const },
    worker_role: "configuration-management-worker",
  };
  return agentRunSchema.parse({
    artifacts: [],
    created_at: "2026-08-20T00:00:00.000Z",
    request: {
      approval: { approval_id: "approval-io", approved_commands: [], budget, bundle_digest: "c".repeat(64) },
      autonomy: { allow_safe_local_reads: true, allow_safe_local_writes: false, max_parallel_workers: 1 },
      budget,
      goal: "Verify atomic I/O ordering.",
      learning_context: {
        admitted_commands: [{ id: "fixture.read", version: "1.0.0" }],
        configuration_facts: [],
        library_scope: { kind: "global" },
        render_styles: [],
        schema_version: 1,
        skills: [{ id: "configuration-management", version: "1.0.0" }],
        task_templates: [],
        template_bundles: [],
      },
      required_artifact_kinds: ["configuration-receipt"],
      run_id: RUN_ID,
      schema_version: 1,
      tasks: [specification],
    },
    revision,
    schema_version: 1,
    status: "running",
    summary: `revision-${revision}`,
    tasks: [{ artifacts: [], attempts: 0, observations: [], specification, status: "pending" }],
    updated_at: "2026-08-20T00:00:00.000Z",
  });
}

function target(agentRoot: string): string {
  return join(agentRoot, "runs", `${RUN_ID}.v1.json`);
}

beforeEach(() => {
  io.afterRenameReplacement = false;
  io.beforeTargetReplacement = false;
  io.directorySyncErrorCode = undefined;
  io.earlyTemporaryLstatFailure = false;
  io.operations.splice(0);
  io.targetLstats = 0;
});

afterEach(async () => {
  await Promise.all(roots.splice(0).map((value) => rm(value, { force: true, recursive: true })));
});

describe("FileAgentRunStore guarded I/O", () => {
  test("opens a unique private temp with exclusive no-follow flags and syncs file before rename and directory after", async () => {
    const agentRoot = await root("ordering");

    await new FileAgentRunStore(agentRoot).put(snapshot(1));

    const temporaryOpen = io.operations.find((entry) => entry.kind === "open-temporary");
    expect(temporaryOpen?.flags).toBeTypeOf("number");
    expect((temporaryOpen!.flags! & constants.O_EXCL) !== 0).toBe(true);
    expect((temporaryOpen!.flags! & constants.O_CREAT) !== 0).toBe(true);
    if (typeof constants.O_NOFOLLOW === "number") {
      expect((temporaryOpen!.flags! & constants.O_NOFOLLOW) !== 0).toBe(true);
    }
    const order = io.operations.map((entry) => entry.kind);
    expect(order.indexOf("file-sync")).toBeLessThan(order.indexOf("rename"));
    expect(order.indexOf("rename")).toBeLessThan(order.indexOf("directory-sync"));
  });

  test("rejects a preoccupied temp symlink without following or overwriting it", async () => {
    const agentRoot = await root("temp-symlink");
    await mkdir(join(agentRoot, "runs"), { mode: 0o700 });
    const outside = join(agentRoot, "outside.json");
    await writeFile(outside, "outside", { mode: 0o600 });
    const temporary = join(agentRoot, "runs", `.${RUN_ID}.tmp-${"11".repeat(16)}`);
    await symlink(outside, temporary);

    await expect(new FileAgentRunStore(agentRoot).put(snapshot(1)))
      .rejects.toThrow(/^Agent run storage unavailable$/u);

    expect(await readFile(outside, "utf8")).toBe("outside");
    expect((await lstat(temporary)).isSymbolicLink()).toBe(true);
  });

  test("cleans its owned temp when the first path lstat fails after exclusive open", async () => {
    const agentRoot = await root("early-temp-failure");
    io.earlyTemporaryLstatFailure = true;

    await expect(new FileAgentRunStore(agentRoot).put(snapshot(1)))
      .rejects.toThrow(/^Agent run storage unavailable$/u);

    expect((await readdir(join(agentRoot, "runs"))).filter((entry) => entry.includes(".tmp-"))).toEqual([]);
  });

  test("rejects a target replaced after the safe read and cleans its owned temp", async () => {
    const agentRoot = await root("before-replace");
    const store = new FileAgentRunStore(agentRoot);
    await store.put(snapshot(1));
    io.operations.splice(0);
    io.beforeTargetReplacement = true;

    await expect(store.put(snapshot(2))).rejects.toThrow(/^Agent run storage unavailable$/u);

    expect((await lstat(target(agentRoot))).isSymbolicLink()).toBe(true);
    expect(io.operations.filter((entry) => entry.kind === "rename")).toEqual([]);
    expect((await readdir(join(agentRoot, "runs"))).filter((entry) => entry.includes(".tmp-"))).toEqual([]);
  });

  test("revalidates the installed inode after rename and rejects a post-rename replacement", async () => {
    const agentRoot = await root("after-replace");
    io.afterRenameReplacement = true;

    await expect(new FileAgentRunStore(agentRoot).put(snapshot(1)))
      .rejects.toThrow(/^Agent run storage unavailable$/u);

    expect(await readFile(target(agentRoot), "utf8")).toBe("{}");
    expect(io.operations.map((entry) => entry.kind)).toContain("rename");
    expect(io.operations.map((entry) => entry.kind)).not.toContain("directory-sync");
  });

  test("accepts EPERM when Windows cannot sync a directory handle after atomic rename", async () => {
    const platform = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    const agentRoot = await root("windows-directory-sync");
    io.directorySyncErrorCode = "EPERM";
    try {
      const store = new FileAgentRunStore(agentRoot);
      await expect(store.put(snapshot(1))).resolves.toBeUndefined();
      expect(await store.get(RUN_ID)).toEqual(snapshot(1));
    } finally {
      platform.mockRestore();
    }
  });

  test("accepts EOPNOTSUPP when a POSIX filesystem cannot sync the directory", async () => {
    const platform = vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    const agentRoot = await root("posix-directory-sync");
    io.directorySyncErrorCode = "EOPNOTSUPP";
    try {
      const store = new FileAgentRunStore(agentRoot);
      await expect(store.put(snapshot(1))).resolves.toBeUndefined();
      expect(await store.get(RUN_ID)).toEqual(snapshot(1));
    } finally {
      platform.mockRestore();
    }
  });

  test("still rejects a real directory sync I/O failure", async () => {
    const agentRoot = await root("directory-sync-io-failure");
    io.directorySyncErrorCode = "EIO";

    await expect(new FileAgentRunStore(agentRoot).put(snapshot(1)))
      .rejects.toThrow(/^Agent run storage unavailable$/u);

    expect(JSON.parse(await readFile(target(agentRoot), "utf8"))).toEqual(snapshot(1));
  });
});
