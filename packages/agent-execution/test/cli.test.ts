import { execFile } from "node:child_process";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { runAgentCli } from "../src/index.js";

const execFileAsync = promisify(execFile);
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

const RUN_ID = `run_${"a".repeat(32)}`;
const TASK_ID = `agtask_${"b".repeat(32)}`;

function runArtifact() {
  const budget = {
    max_approval_points: 1,
    max_cost_microunits: 100_000,
    max_time_ms: 60_000,
    max_tool_calls: 4,
  };
  return {
    approval: {
      approval_id: "approval-cli-test",
      approved_commands: [{ id: "pipeline.execute", version: "1.0.0" }],
      budget,
      bundle_digest: "c".repeat(64),
    },
    autonomy: {
      allow_safe_local_reads: true,
      allow_safe_local_writes: false,
      max_parallel_workers: 1,
    },
    budget,
    goal: "Create one video.",
    learning_context: {
      admitted_commands: [{ id: "pipeline.execute", version: "1.0.0" }],
      configuration_facts: [],
      library_scope: { kind: "global" },
      pipeline: { id: "standard", version: "1.0.0" },
      render_styles: [],
      schema_version: 1,
      skills: [{ id: "script-to-video", version: "1.0.0" }],
      template_bundles: [],
    },
    required_artifact_kinds: ["video"],
    run_id: RUN_ID,
    schema_version: 1,
    tasks: [{
      allocated_write_paths: [],
      allowed_commands: [{ id: "pipeline.execute", version: "1.0.0" }],
      depends_on: [],
      goal: "Execute the workflow.",
      id: TASK_ID,
      max_retries: 1,
      max_turns: 4,
      required_artifact_kinds: ["video"],
      skill: { id: "script-to-video", version: "1.0.0" },
      worker_role: "script-to-video-worker",
    }],
  };
}

function io(files: Readonly<Record<string, string>> = {}) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const reads: string[] = [];
  const readLimits: number[] = [];
  return {
    io: {
      async readText(path: string, maxBytes: number) {
        reads.push(path);
        readLimits.push(maxBytes);
        const value = files[path];
        if (value === undefined) throw new Error("missing");
        return value;
      },
      stderr(value: string) { stderr.push(value); },
      stdout(value: string) { stdout.push(value); },
    },
    reads,
    readLimits,
    stderr,
    stdout,
  };
}

describe("onePix Agent CLI boundary", () => {
  it("runs the real package entry under the supported Node runtime", async () => {
    const { stdout } = await execFileAsync(
      process.execPath,
      [
        "--experimental-transform-types",
        "--import",
        "./scripts/register-typescript-relative-loader.mjs",
        "scripts/onepix-agent.mjs",
        "capabilities",
      ],
      { cwd: repositoryRoot, encoding: "utf8", timeout: 20_000 },
    );

    expect(JSON.parse(stdout)).toMatchObject({
      commands: expect.arrayContaining(["pipeline.execute@1.0.0"]),
      schema_version: 1,
      skills: expect.arrayContaining(["library-management@1.0.0"]),
    });
  });

  it("prints the exact sorted reviewed Skill and command capability catalog", async () => {
    const harness = io();

    const code = await runAgentCli(["capabilities"], harness.io);

    expect(code).toBe(0);
    expect(JSON.parse(harness.stdout.join(""))).toEqual({
      commands: [
        "browser.close@1.0.0",
        "browser.find@1.0.0",
        "browser.follow@1.0.0",
        "browser.open@1.0.0",
        "browser.read@1.0.0",
        "library.change-request@1.0.0",
        "library.draft-upsert@1.0.0",
        "library.read@1.0.0",
        "pipeline.execute@1.0.0",
        "render-style.create@1.0.0",
        "render-style.list@1.0.0",
        "render-style.remove@1.0.0",
        "render-style.update@1.0.0",
        "web.search@1.0.0",
        "workspace.create-directory@1.0.0",
        "workspace.list@1.0.0",
        "workspace.move@1.0.0",
        "workspace.read-text@1.0.0",
        "workspace.remove@1.0.0",
        "workspace.write-text@1.0.0",
      ],
      schema_version: 1,
      skills: [
        "action-transfer@1.0.0",
        "audio-transcription@1.0.0",
        "asset-based@1.0.0",
        "batch@1.0.0",
        "browser-research@1.0.0",
        "configuration-management@1.0.0",
        "digital-human@1.0.0",
        "image-to-video@1.0.0",
        "library-management@1.0.0",
        "research-synthesis@1.0.0",
        "screenplay-writing@1.0.0",
        "script-to-video@1.0.0",
        "video-production-planning@1.0.0",
        "web-research@1.0.0",
        "workspace-authoring@1.0.0",
      ],
    });
    expect(harness.stderr).toEqual([]);
  });

  it("validates only the explicitly named JSON run artifact", async () => {
    const harness = io({ "fixtures/run.json": JSON.stringify(runArtifact()) });

    const code = await runAgentCli(["validate", "fixtures/run.json"], harness.io);

    expect(code).toBe(0);
    expect(harness.reads).toEqual(["fixtures/run.json"]);
    expect(harness.readLimits).toEqual([4 * 1_024 * 1_024]);
    expect(JSON.parse(harness.stdout.join(""))).toEqual({
      ok: true,
      run_id: RUN_ID,
      schema_version: 1,
      tasks: 1,
    });
  });

  it("fails closed for malformed artifacts and unknown commands", async () => {
    const malformed = io({ "run.json": JSON.stringify({ ...runArtifact(), shell: true }) });
    expect(await runAgentCli(["validate", "run.json"], malformed.io)).toBe(1);
    expect(malformed.stderr.join(""))
      .toBe("Agent run artifact is invalid.\n");
    expect(malformed.stdout).toEqual([]);

    const unknown = io();
    expect(await runAgentCli(["run", "run.json"], unknown.io)).toBe(2);
    expect(unknown.stderr.join(""))
      .toBe("Usage: onepix-agent capabilities | validate <run.json>\n");
    expect(unknown.reads).toEqual([]);
  });

  it("rejects duplicate JSON keys instead of accepting the last value", async () => {
    const source = JSON.stringify(runArtifact()).replace(
      `"run_id":"${RUN_ID}"`,
      `"run_id":"${RUN_ID}","run_id":"${RUN_ID}"`,
    );
    const duplicate = io({ "run.json": source });

    expect(await runAgentCli(["validate", "run.json"], duplicate.io)).toBe(1);
    expect(duplicate.stderr).toEqual(["Agent run artifact is invalid.\n"]);
  });

  it("rejects an oversized run artifact before parsing JSON", async () => {
    const oversized = io({ "run.json": " ".repeat(4 * 1_024 * 1_024 + 1) });

    expect(await runAgentCli(["validate", "run.json"], oversized.io)).toBe(1);
    expect(oversized.stderr).toEqual(["Agent run artifact is invalid.\n"]);
  });
});
