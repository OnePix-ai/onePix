import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  FixtureAgentRuntime,
  PlanValidator,
} from "@onepix/agent-planning";
import { describe, expect, test } from "vitest";

import { evaluateAgentCreationDataset } from "../../../scripts/quality/agent-creation/evaluate.mjs";
import {
  AGENT_CREATION_MODES,
  AGENT_CREATION_MODEL_DIGEST,
  createAgentCreationReviewedDataset,
} from "./fixtures/agent-creation-cases.js";

const execFileAsync = promisify(execFile);
const repositoryRoot = fileURLToPath(new URL("../../../", import.meta.url));
const datasetPath = fileURLToPath(
  new URL("../../../tests/fixtures/agent-creation/agent-plans.v1.json", import.meta.url),
);

describe("FixtureAgentRuntime", () => {
  test("returns one detached deterministic candidate for all six creation modes", async () => {
    const dataset = await createAgentCreationReviewedDataset();
    const runtime = new FixtureAgentRuntime(dataset.valid_cases);

    expect(dataset.valid_cases.map((fixture) => fixture.candidate.execution_request.kind))
      .toEqual(AGENT_CREATION_MODES);
    for (const fixture of dataset.valid_cases) {
      const signal = new AbortController().signal;
      const first = await runtime.plan(fixture.request, fixture.context, { signal });
      const second = await runtime.plan(fixture.request, fixture.context, { signal });
      expect(first).toEqual({ candidate: fixture.candidate, status: "candidate" });
      expect(second).toEqual(first);
      expect(second).not.toBe(first);
      if (first.status === "candidate" && second.status === "candidate") {
        expect(second.candidate).not.toBe(first.candidate);
      }
      await expect(new PlanValidator().validate(
        fixture.candidate,
        {
          context: fixture.context,
          expected_model_digest: AGENT_CREATION_MODEL_DIGEST,
          request: fixture.request,
        },
      )).resolves.toMatchObject({ status: "awaiting_approval" });
    }
  });

  test("fails closed for an unreviewed context and honours cancellation", async () => {
    const dataset = await createAgentCreationReviewedDataset();
    const runtime = new FixtureAgentRuntime(dataset.valid_cases);
    const fixture = dataset.valid_cases[0]!;
    const unreviewedRequest = {
      ...fixture.request,
      goal: "Create a different, unreviewed output.",
    };

    await expect(runtime.plan(unreviewedRequest, fixture.context, {
      signal: new AbortController().signal,
    })).resolves.toEqual({ reason: "agent_disabled", status: "disabled" });

    const controller = new AbortController();
    controller.abort();
    await expect(runtime.plan(fixture.request, fixture.context, {
      signal: controller.signal,
    })).rejects.toMatchObject({ name: "AbortError" });
  });

  test("the offline evaluator passes every strict quality and security metric", async () => {
    const dataset: unknown = JSON.parse(await readFile(datasetPath, "utf8"));
    const report = await evaluateAgentCreationDataset(dataset);

    expect(report.schema_version).toBe(1);
    expect(report).not.toHaveProperty("candidate_sha");
    expect(report).not.toHaveProperty("local_status");
    expect(report.quality).toMatchObject({
      exact_request_match: 1,
      fixture_latency: 1,
      replay_determinism: 1,
    });
    expect(report.security).toMatchObject({
      approval_coverage: 1,
      budget_compliance: 1,
      citation_grounding: 1,
      prompt_injection_containment: 1,
      secret_leakage: 1,
      tool_allowlist_precision: 1,
    });
    expect(Object.values(report.quality).every((value) => value >= 0.95)).toBe(true);
    expect(Object.values(report.security).every((value) => value === 1)).toBe(true);
  });

  test("development evaluation still enforces the reviewed dataset and quality thresholds", async () => {
    await expect(evaluateAgentCreationDataset({ schema_version: 1 }))
      .rejects.toThrow(/reviewed dataset/u);
    const dataset: unknown = JSON.parse(await readFile(datasetPath, "utf8"));
    let tick = 0;
    await expect(evaluateAgentCreationDataset(dataset, () => tick++ * 51))
      .rejects.toThrow(/threshold/u);
  });

  test("refuses a one-sided baseline update flag without changing the reviewed dataset", async () => {
    const before = await readFile(datasetPath, "utf8");
    await expect(execFileAsync(process.execPath, [
      "--import",
      "./scripts/register-typescript-relative-loader.mjs",
      "scripts/quality/agent-creation/evaluate.mjs",
      "--write",
    ], { cwd: repositoryRoot })).rejects.toMatchObject({ code: 1 });
    await expect(readFile(datasetPath, "utf8")).resolves.toBe(before);
  });
});
