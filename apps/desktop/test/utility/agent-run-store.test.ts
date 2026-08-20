import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { agentRunSchema, type AgentRunV1 } from "@onepix/agent-execution";

import {
  AGENT_RUN_MAX_BYTES,
  FileAgentRunStore,
} from "../../src/utility/agent/run-store.js";

const RUN_ID = `run_${"3".repeat(32)}`;
const OTHER_RUN_ID = `run_${"4".repeat(32)}`;
const TASK_ID = `agtask_${"5".repeat(32)}`;
const roots: string[] = [];

async function temporaryRoot(label: string): Promise<string> {
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(join(parent, `onepix-agent-run-${label}-`));
  roots.push(root);
  return root;
}

function snapshot(revision: number, options: { runId?: string; summary?: string } = {}): AgentRunV1 {
  const budget = {
    max_approval_points: 0,
    max_cost_microunits: 0,
    max_time_ms: 60_000,
    max_tool_calls: 1,
  };
  const specification = {
    allocated_write_paths: [],
    allowed_commands: [{ id: "fixture.read", version: "1.0.0" as const }],
    depends_on: [],
    goal: "Read one durable fixture.",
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
      approval: {
        approval_id: "approval-file-run-store",
        approved_commands: [],
        budget,
        bundle_digest: "6".repeat(64),
      },
      autonomy: {
        allow_safe_local_reads: true,
        allow_safe_local_writes: false,
        max_parallel_workers: 1,
      },
      budget,
      goal: "Exercise atomic run persistence.",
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
      run_id: options.runId ?? RUN_ID,
      schema_version: 1,
      tasks: [specification],
    },
    revision,
    schema_version: 1,
    status: "running",
    summary: options.summary ?? `revision-${revision}`,
    tasks: [{
      artifacts: [],
      attempts: 0,
      observations: [],
      specification,
      status: "pending",
    }],
    updated_at: "2026-08-20T00:00:00.000Z",
  });
}

function runsRoot(root: string): string {
  return join(root, "runs");
}

function runPath(root: string, runId = RUN_ID): string {
  return join(runsRoot(root), `${runId}.v1.json`);
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

describe("FileAgentRunStore", () => {
  test("requires a normalized absolute trusted root", () => {
    expect(() => new FileAgentRunStore("relative/agent-root")).toThrow("Agent run storage unavailable");
    expect(() => new FileAgentRunStore("/tmp/../tmp/agent-root")).toThrow("Agent run storage unavailable");
  });

  test("writes strict canonical snapshots and repairs private directory and file modes", async () => {
    const root = await temporaryRoot("modes");
    await chmod(root, 0o755);
    const store = new FileAgentRunStore(root);

    await store.put(snapshot(1));
    await chmod(runsRoot(root), 0o755);
    await chmod(runPath(root), 0o644);
    const stored = await store.get(RUN_ID);

    expect(stored).toEqual(snapshot(1));
    expect(Object.isFrozen(stored)).toBe(true);
    expect((await lstat(root)).mode & 0o777).toBe(0o700);
    expect((await lstat(runsRoot(root))).mode & 0o777).toBe(0o700);
    expect((await lstat(runPath(root))).mode & 0o777).toBe(0o600);
    const text = await readFile(runPath(root), "utf8");
    expect(text.endsWith("\n")).toBe(true);
    expect(JSON.parse(text)).toEqual(stored);
    expect(text.indexOf('"artifacts"')).toBeLessThan(text.indexOf('"created_at"'));
  });

  test.each([
    ["malformed", "{"],
    ["duplicate-key", `{"schema_version":1,"schema_version":1}`],
    ["schema-invalid", JSON.stringify({ schema_version: 1 })],
  ])("fails closed on %s JSON with one fixed error", async (_label, text) => {
    const root = await temporaryRoot("corrupt");
    await mkdir(runsRoot(root), { mode: 0o700 });
    await writeFile(runPath(root), text, { mode: 0o600 });

    await expect(new FileAgentRunStore(root).get(RUN_ID))
      .rejects.toThrow(/^Agent run storage unavailable$/u);
  });

  test("bounds bytes before parsing and rejects a snapshot stored under another run ID", async () => {
    const root = await temporaryRoot("bounds");
    await mkdir(runsRoot(root), { mode: 0o700 });
    await writeFile(runPath(root), Buffer.alloc(AGENT_RUN_MAX_BYTES + 1, 0x20), { mode: 0o600 });
    const store = new FileAgentRunStore(root);
    await expect(store.get(RUN_ID)).rejects.toThrow(/^Agent run storage unavailable$/u);

    await writeFile(runPath(root), JSON.stringify(snapshot(1, { runId: OTHER_RUN_ID })), { mode: 0o600 });
    await expect(store.get(RUN_ID)).rejects.toThrow(/^Agent run storage unavailable$/u);
  });

  test("rejects root, runs, target symlinks and multi-link targets", async () => {
    const actual = await temporaryRoot("actual");
    const parent = await temporaryRoot("links");
    const linkedRoot = join(parent, "linked-agent-root");
    await symlink(actual, linkedRoot);
    await expect(new FileAgentRunStore(linkedRoot).put(snapshot(1)))
      .rejects.toThrow(/^Agent run storage unavailable$/u);

    const parentTarget = await temporaryRoot("parent-target");
    const parentHolder = await temporaryRoot("parent-holder");
    const linkedParent = join(parentHolder, "linked-parent");
    await symlink(parentTarget, linkedParent);
    await expect(new FileAgentRunStore(join(linkedParent, "agent")).put(snapshot(1)))
      .rejects.toThrow(/^Agent run storage unavailable$/u);

    const rootWithLinkedRuns = await temporaryRoot("runs-link");
    const externalRuns = await temporaryRoot("external-runs");
    await symlink(externalRuns, runsRoot(rootWithLinkedRuns));
    await expect(new FileAgentRunStore(rootWithLinkedRuns).put(snapshot(1)))
      .rejects.toThrow(/^Agent run storage unavailable$/u);

    const targetRoot = await temporaryRoot("target-link");
    await mkdir(runsRoot(targetRoot), { mode: 0o700 });
    const external = join(targetRoot, "external.json");
    await writeFile(external, JSON.stringify(snapshot(1)), { mode: 0o600 });
    await symlink(external, runPath(targetRoot));
    await expect(new FileAgentRunStore(targetRoot).get(RUN_ID))
      .rejects.toThrow(/^Agent run storage unavailable$/u);

    const hardlinkRoot = await temporaryRoot("hardlink");
    const hardlinkStore = new FileAgentRunStore(hardlinkRoot);
    await hardlinkStore.put(snapshot(1));
    await link(runPath(hardlinkRoot), join(hardlinkRoot, "alias.json"));
    await expect(hardlinkStore.get(RUN_ID)).rejects.toThrow(/^Agent run storage unavailable$/u);
  });

  test("rejects non-regular run targets", async () => {
    const root = await temporaryRoot("nonregular");
    await mkdir(runsRoot(root), { mode: 0o700 });
    await mkdir(runPath(root), { mode: 0o700 });

    await expect(new FileAgentRunStore(root).get(RUN_ID))
      .rejects.toThrow(/^Agent run storage unavailable$/u);
  });

  test("serializes concurrent puts and exposes only complete old-or-new snapshots", async () => {
    const root = await temporaryRoot("atomic");
    const store = new FileAgentRunStore(root);
    await store.put(snapshot(1));
    const observed: number[] = [];
    let writing = true;
    const reader = (async () => {
      while (writing) {
        const bytes = await readFile(runPath(root), "utf8");
        observed.push((JSON.parse(bytes) as { revision: number }).revision);
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    })();

    const oldRead = store.get(RUN_ID);
    const puts = Array.from({ length: 24 }, (_unused, index) => store.put(snapshot(index + 2)));
    const portReads = Array.from({ length: 8 }, () => store.get(RUN_ID));
    await Promise.all(puts);
    const storedReads = await Promise.all([oldRead, ...portReads]);
    writing = false;
    await reader;

    expect((await store.get(RUN_ID))?.revision).toBe(25);
    expect(storedReads.map((run) => run?.revision)).toEqual([1, ...Array.from({ length: 8 }, () => 25)]);
    expect(observed.length).toBeGreaterThan(0);
    expect(observed.every((revision) => Number.isInteger(revision) && revision >= 1 && revision <= 25)).toBe(true);
    expect((await readdir(runsRoot(root))).filter((entry) => entry.includes(".tmp-"))).toEqual([]);
  });

  test("cleans failed unique temporary files and preserves the accepted revision", async () => {
    const root = await temporaryRoot("cleanup");
    const store = new FileAgentRunStore(root);
    await store.put(snapshot(3));

    await expect(store.put(snapshot(2))).rejects.toThrow(/^Agent run storage unavailable$/u);
    await expect(store.put(snapshot(3, { summary: "divergent" })))
      .rejects.toThrow(/^Agent run storage unavailable$/u);
    await expect(store.put(snapshot(4))).resolves.toBeUndefined();

    expect((await store.get(RUN_ID))?.summary).toBe("revision-4");
    expect(await readdir(runsRoot(root))).toEqual([`${RUN_ID}.v1.json`]);
  });

  test("serializes separate store instances that share one trusted root", async () => {
    const root = await temporaryRoot("shared-root");
    const first = new FileAgentRunStore(root);
    const second = new FileAgentRunStore(root);
    await first.put(snapshot(1));

    await Promise.all([first.put(snapshot(2)), second.put(snapshot(3))]);

    expect((await first.get(RUN_ID))?.revision).toBe(3);
    await expect(second.put(structuredClone(snapshot(3)))).resolves.toBeUndefined();
  });
});
