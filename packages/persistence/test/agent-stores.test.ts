import {
  chmod,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  agentGoalRequestSchema,
  agentSessionSchema,
  agentTraceLinkSchema,
} from "@onepix/agent-contracts";
import {
  FileAgentSessionStore,
  FileAgentTraceStore,
  recoverInterruptedAgentStoreWrites,
} from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "onepix-agent-stores-"));
});

afterEach(async () => {
  await chmod(root, 0o700).catch(() => undefined);
  await rm(root, { force: true, recursive: true });
});

const sessionId = `agt_${"1".repeat(32)}`;
const goal = agentGoalRequestSchema.parse({
  budget: {
    max_approval_points: 1,
    max_cost_microunits: 10_000,
    max_time_ms: 60_000,
    max_tool_calls: 2,
  },
  capability_requirements: ["video-generation"],
  constraints: { language: "en" },
  context_scopes: [{ id: "launch", kind: "project" }],
  desired_artifact_kinds: ["video"],
  goal: "Create a reviewed launch video.",
  prompt_version: "1.0.0",
  schema_version: 1,
  skill_set_version: "1.0.0",
});

function session(revision: number, status: "idle" | "planning" = "idle") {
  return agentSessionSchema.parse({
    agent_session_id: sessionId,
    created_at: "2026-08-05T00:00:00.000Z",
    goal_request: goal,
    revision,
    schema_version: 1,
    status,
    updated_at: `2026-08-05T00:00:0${revision}.000Z`,
  });
}

describe("file-backed Agent stores", () => {
  test("persists canonical 0600 session envelopes with compare-and-swap", async () => {
    const store = new FileAgentSessionStore(root);
    expect(await store.save(session(0), null)).toBe(true);
    expect(await store.save(session(1, "planning"), 0)).toBe(true);
    expect(await store.save(session(1), 0)).toBe(false);
    await expect(store.get(sessionId)).resolves.toEqual(session(1, "planning"));

    const directory = join(root, "agent-sessions");
    const [fileName] = (await readdir(directory)).filter((name) => name.endsWith(".json"));
    const path = join(directory, fileName!);
    const bytes = await readFile(path, "utf8");
    expect(bytes.endsWith("\n")).toBe(true);
    expect(bytes.slice(0, -1)).not.toMatch(/\n|  /u);
    expect(Object.keys(JSON.parse(bytes))).toEqual(["digest", "record", "schema_version"]);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  test("serializes concurrent approval claims and rejects invalid identifiers", async () => {
    const store = new FileAgentSessionStore(root);
    await store.save(session(0), null);
    const claims = await Promise.all([
      store.save(session(1, "planning"), 0),
      store.save(session(1, "planning"), 0),
    ]);

    expect(claims.sort()).toEqual([false, true]);
    await expect(store.get("../../escape")).rejects.toThrow("invalid_identifier");
  });

  test("lists validated sessions in deterministic identifier order for recovery", async () => {
    const store = new FileAgentSessionStore(root);
    const secondId = `agt_${"2".repeat(32)}`;
    const second = agentSessionSchema.parse({
      ...session(0),
      agent_session_id: secondId,
    });
    await store.save(second, null);
    await store.save(session(0), null);

    await expect(store.list()).resolves.toEqual([session(0), second]);
  });

  test("keeps trace links immutable and idempotent", async () => {
    const store = new FileAgentTraceStore(root);
    const event = agentTraceLinkSchema.parse({
      agent_session_id: sessionId,
      bundle_digest: "a".repeat(64),
      pipeline_task_id: "task_agent_pipeline",
      plan_id: `pln_${"2".repeat(32)}`,
      schema_version: 1,
      type: "agent.pipeline-linked",
    });

    await store.append(event);
    await store.append(event);
    await expect(store.append({ ...event, bundle_digest: "b".repeat(64) }))
      .rejects.toThrow("immutable_trace_conflict");
    await expect(store.get(sessionId)).resolves.toEqual(event);
  });

  test("quarantines interrupted temporary files during recovery", async () => {
    const store = new FileAgentSessionStore(root);
    await store.save(session(0), null);
    const directory = join(root, "agent-sessions");
    await writeFile(
      join(directory, ".r1111111111111111111111111111111111111111111111111111111111.json.fixture.tmp"),
      "partial",
      { mode: 0o600 },
    );

    await expect(recoverInterruptedAgentStoreWrites(root)).resolves.toEqual({ quarantined: 1 });
    expect((await readdir(directory)).some((name) => name.endsWith(".tmp"))).toBe(false);
  });
});
