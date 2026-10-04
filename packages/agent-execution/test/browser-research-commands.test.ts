import { describe, expect, it, vi } from "vitest";

import {
  AgentCommandRegistry,
  createBrowserResearchCommandDefinitions,
  type AgentCommandRunContext,
} from "../src/index.js";

const taskId = `agtask_${"a".repeat(32)}` as const;
const commands = [
  { id: "browser.open", version: "1.0.0" as const },
  { id: "browser.read", version: "1.0.0" as const },
  { id: "browser.find", version: "1.0.0" as const },
  { id: "browser.follow", version: "1.0.0" as const },
  { id: "browser.close", version: "1.0.0" as const },
];
const snapshot = {
  canonical_url: "https://example.com/",
  content_digest: "b".repeat(64),
  links: [],
  page_id: `page_${"c".repeat(32)}`,
  retrieved_at: "2026-08-30T00:00:00.000Z",
  schema_version: 1 as const,
  text: "Evidence",
  title: "Example",
};

function fixture() {
  const browser = {
    close: vi.fn(async () => ({ closed: true as const })),
    find: vi.fn(async (_request: unknown) => ({
      matches: [],
      page_id: snapshot.page_id,
      query: "Evidence",
      schema_version: 1 as const,
    })),
    follow: vi.fn(async () => snapshot),
    open: vi.fn(async () => snapshot),
    read: vi.fn(async () => snapshot),
  };
  return {
    browser,
    registry: new AgentCommandRegistry(
      createBrowserResearchCommandDefinitions(browser),
    ),
  };
}

function context(approved = commands): AgentCommandRunContext {
  return {
    approval: {
      approval_id: "approval-browser-research",
      approved_commands: approved,
      budget: {
        max_approval_points: 2,
        max_cost_microunits: 1_000,
        max_time_ms: 30_000,
        max_tool_calls: 8,
      },
      bundle_digest: "a".repeat(64),
    },
    autonomy: {
      allow_safe_local_reads: true,
      allow_safe_local_writes: false,
      max_parallel_workers: 1,
    },
    signal: new AbortController().signal,
    task: {
      allocated_write_paths: [],
      allowed_commands: commands,
      depends_on: [],
      goal: "Inspect a public primary source.",
      id: taskId,
      max_retries: 1,
      max_turns: 8,
      required_artifact_kinds: ["research-dossier"],
      skill: { id: "browser-research", version: "1.0.0" },
      worker_role: "browser-research-worker",
    },
  };
}

describe("browser research Agent commands", () => {
  it("registers five bounded operations with explicit network approval", () => {
    const { registry } = fixture();
    expect(registry.snapshot()).toMatchObject([
      { approval: "never", id: "browser.close", side_effect: "none" },
      { approval: "never", id: "browser.find", side_effect: "local-read" },
      { approval: "always", id: "browser.follow", side_effect: "external-cost" },
      { approval: "always", id: "browser.open", side_effect: "external-cost" },
      { approval: "never", id: "browser.read", side_effect: "local-read" },
    ]);
  });

  it("opens only a canonical HTTPS URL through the admitted browser port", async () => {
    const { browser, registry } = fixture();
    await expect(registry.execute({
      command: commands[0]!,
      command_id: `cmd_${"d".repeat(32)}`,
      input: { schema_version: 1, url: "https://example.com/" },
      schema_version: 1,
      task_id: taskId,
    }, context())).resolves.toEqual(snapshot);
    expect(browser.open).toHaveBeenCalledOnce();

    await expect(registry.execute({
      command: commands[0]!,
      command_id: `cmd_${"e".repeat(32)}`,
      input: { schema_version: 1, url: "http://127.0.0.1/" },
      schema_version: 1,
      task_id: taskId,
    }, context())).rejects.toThrow();
    expect(browser.open).toHaveBeenCalledOnce();
  });

  it("requires approval before an external navigation", async () => {
    const { browser, registry } = fixture();
    await expect(registry.execute({
      command: commands[3]!,
      command_id: `cmd_${"f".repeat(32)}`,
      input: {
        link_id: "link_1",
        page_id: snapshot.page_id,
        schema_version: 1,
      },
      schema_version: 1,
      task_id: taskId,
    }, context([]))).rejects.toThrow("approved command grant");
    expect(browser.follow).not.toHaveBeenCalled();
  });
});
