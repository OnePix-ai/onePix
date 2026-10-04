import { describe, expect, it } from "vitest";

import {
  compareValue,
  normalizeStandardPipelineProgress,
} from "../support/semantic-comparator.js";
import {
  STANDARD_PIPELINE_REFERENCE_SCENARIOS,
  loadStandardPipelineGolden,
  projectStandardPipelinePythonSemantics,
  projectStandardPipelineTypeScriptSemantics,
  runStandardPipelineFixture,
} from "../support/standard-pipeline-fixtures.js";

describe("Standard pipeline Python/TypeScript semantic Golden", () => {
  it("keeps the reviewed Standard pipeline scenario catalog sorted and candidate-independent", () => {
    expect(STANDARD_PIPELINE_REFERENCE_SCENARIOS).toEqual([
      "batch.continue-after-failure",
      "error.cancel",
      "standard.bgm.loop",
      "standard.bgm.none",
      "standard.bgm.truncate",
      "standard.fixed.empty",
      "standard.fixed.line",
      "standard.fixed.paragraph",
      "standard.fixed.sentence",
      "standard.generate.single",
      "standard.persistence-warning",
      "standard.runninghub.concurrent",
      "template.image.landscape",
      "template.static.portrait",
      "template.video.square",
    ]);
    expect(Object.isFrozen(STANDARD_PIPELINE_REFERENCE_SCENARIOS)).toBe(true);
  });

  for (const scenarioId of STANDARD_PIPELINE_REFERENCE_SCENARIOS) {
    it(`matches the reviewed Python semantic surface for ${scenarioId}`, async () => {
      const reviewed = await loadStandardPipelineGolden(scenarioId);
      const candidate = await runStandardPipelineFixture(scenarioId, { seed: 1 });

      expect(reviewed.index.schema_version).toBe(1);
      expect(reviewed.entry.sha256).toBe(reviewed.goldenSha256);
      expect(reviewed.golden.scenario_id).toBe(scenarioId);
      expect(reviewed.golden.implementation).toBe("python-0.3.0");

      const reference = projectStandardPipelinePythonSemantics(reviewed.golden);
      const actual = projectStandardPipelineTypeScriptSemantics(candidate);
      const differences = compareValue("", reference, actual);

      if (scenarioId === "standard.fixed.empty") {
        expect(actual.outcome).toEqual({
          code: "INPUT_INVALID",
          message: "Standard text must be non-blank",
          retryable: false,
        });
        expect(reference.outcome).toEqual({
          frame_count: 0,
          status: "completed",
        });
        expect(differences).not.toHaveLength(0);
        expect(
          differences.every(({ pointer }) => pointer.startsWith("/outcome/")),
        ).toBe(true);
      } else {
        expect(differences).toEqual([]);
      }
    });
  }

  it("is deterministic for the same scenario and seed", async () => {
    const first = await runStandardPipelineFixture("standard.runninghub.concurrent", { seed: 1 });
    const second = await runStandardPipelineFixture("standard.runninghub.concurrent", { seed: 1 });

    expect(projectStandardPipelineTypeScriptSemantics(first)).toEqual(
      projectStandardPipelineTypeScriptSemantics(second),
    );
  });

  it("binds service order to observed TypeScript calls", async () => {
    const reviewed = await loadStandardPipelineGolden("standard.fixed.line");
    const fixture = await runStandardPipelineFixture("standard.fixed.line", { seed: 1 });

    expect(fixture.serviceCalls).toContain("generate_title");
    const withoutTitleCall = {
      ...fixture,
      serviceCalls: fixture.serviceCalls.filter((call) => call !== "generate_title"),
    };
    expect(
      compareValue(
        "",
        projectStandardPipelinePythonSemantics(reviewed.golden),
        projectStandardPipelineTypeScriptSemantics(withoutTitleCall),
      ),
    ).not.toEqual([]);
  });

  it("binds generated Storyboard text and prompts to exact observed values", async () => {
    const reviewed = await loadStandardPipelineGolden("standard.generate.single");
    const original = projectStandardPipelinePythonSemantics(reviewed.golden);

    for (const field of ["narration", "image_prompt"] as const) {
      const mutation = structuredClone(reviewed.golden);
      const storyboard = mutation.storyboard as Record<string, unknown>;
      const frames = storyboard.frames as Array<Record<string, unknown>>;
      frames[0]![field] = `mutated-${field}`;
      expect(projectStandardPipelinePythonSemantics(mutation).storyboard).not.toEqual(
        original.storyboard,
      );
    }

    const fixture = await runStandardPipelineFixture("standard.generate.single", { seed: 1 });
    const actual = projectStandardPipelineTypeScriptSemantics(fixture);
    for (const field of ["narration", "image_prompt"] as const) {
      const mutation = structuredClone(fixture);
      const output = mutation.output as Record<string, unknown>;
      const storyboard = output.storyboard as Record<string, unknown>;
      const frames = storyboard.frames as Array<Record<string, unknown>>;
      frames[0]![field] = `mutated-${field}`;
      expect(projectStandardPipelineTypeScriptSemantics(mutation).storyboard).not.toEqual(
        actual.storyboard,
      );
    }
  });

  it("derives the Python seed from the reviewed Golden input", async () => {
    const reviewed = await loadStandardPipelineGolden("standard.generate.single");
    const original = projectStandardPipelinePythonSemantics(reviewed.golden);
    const mutation = structuredClone(reviewed.golden);
    const input = mutation.input as Record<string, unknown>;
    const params = input.params as Record<string, unknown>;
    params.seed = 2;

    expect(projectStandardPipelinePythonSemantics(mutation).metadata).not.toEqual(
      original.metadata,
    );
  });

  it("binds RunningHub actions to cumulative source progress and Main projection", async () => {
    const fixture = await runStandardPipelineFixture("standard.runninghub.concurrent", { seed: 1 });
    const progress = Object.fromEntries(
      fixture.progress.map((record) => [record.action, record]),
    );

    expect(progress["frame.0.start"]).toMatchObject({
      consumed_stage_progress: [],
      projected_progress: 0.625,
      source_type: "stage.started",
    });
    expect(progress["frame.1.start"]).toMatchObject({
      consumed_stage_progress: [],
      projected_progress: 0.625,
      source_type: "stage.started",
    });
    expect(progress["frame.1.complete"]).toMatchObject({
      consumed_stage_progress: [0.1, 0.2, 0.3, 0.4],
      projected_progress: 0.675,
      source_type: "stage.progress",
    });
    expect(progress["frame.0.complete"]).toMatchObject({
      consumed_stage_progress: [
        0.1,
        0.2,
        0.3,
        0.4,
        0.5,
        0.6,
        0.7,
        0.8,
        0.9,
      ],
      projected_progress: 0.7375,
      source_type: "stage.progress",
    });
  });

  it("projects actual Golden artifact records", async () => {
    const reviewed = await loadStandardPipelineGolden("standard.fixed.line");
    const artifactMutation = structuredClone(reviewed.golden);
    const artifact = artifactMutation.artifacts[0] as Record<string, unknown>;
    artifact.kind = "mutated-output";
    expect(() => projectStandardPipelinePythonSemantics(artifactMutation)).toThrow(
      /Python artifact/iu,
    );
  });

  it("derives Python stage order from causal sequence evidence", async () => {
    const reviewed = await loadStandardPipelineGolden("standard.fixed.line");
    const original = projectStandardPipelinePythonSemantics(reviewed.golden);
    const orderMutation = structuredClone(reviewed.golden);
    const progress = orderMutation.progress_events as Array<Record<string, unknown>>;
    const split = progress.find((record) => record.event_type === "splitting_script");
    const title = progress.find((record) => record.event_type === "generating_title");
    expect(split).toBeDefined();
    expect(title).toBeDefined();
    [split!.sequence, title!.sequence] = [title!.sequence, split!.sequence];
    expect(projectStandardPipelinePythonSemantics(orderMutation).stage_order).not.toEqual(
      original.stage_order,
    );
  });

  it("fails closed on arbitrary legacy or stage-relative progress records", () => {
    expect(() =>
      normalizeStandardPipelineProgress("python", [
        {
          action: null,
          event_type: "splitting_script",
          extra_info: null,
          frame_current: null,
          frame_total: null,
          progress: 0.05,
          sequence: 2,
          step: null,
        },
        {
          action: null,
          event_type: "invented_progress",
          extra_info: null,
          frame_current: null,
          frame_total: null,
          progress: 0.06,
          sequence: 3,
          step: null,
        },
      ]),
    ).toThrow(/Unsupported Python progress event/iu);

    expect(() =>
      normalizeStandardPipelineProgress("typescript", [
        {
          action: "invented progress",
          event_type: "progress",
          progress: 0.2,
          stage: "setup_environment",
        },
      ]),
    ).toThrow(/TypeScript progress event/iu);

    expect(() =>
      normalizeStandardPipelineProgress("typescript", [
        {
          action: "frame.0.start",
          consumed_stage_progress: [0.5],
          projected_progress: 0.7,
          source_type: "stage.progress",
          stage: "produce_assets",
        },
      ]),
    ).toThrow(/TypeScript Main projection/iu);

    expect(() =>
      normalizeStandardPipelineProgress("typescript", [
        {
          action: "frame.0.complete",
          consumed_stage_progress: [0.2, 0.4, 0.6, 0.7],
          projected_progress: 0.7125,
          source_type: "stage.progress",
          stage: "produce_assets",
        },
      ]),
    ).toThrow(/TypeScript frame completion source/iu);

    expect(() =>
      normalizeStandardPipelineProgress("python", [
        {
          action: "invented",
          event_type: "generating_title",
          extra_info: null,
          frame_current: null,
          frame_total: null,
          progress: 0.01,
          sequence: 4,
          step: null,
        },
      ]),
    ).toThrow(/Unsupported Python progress event/iu);
  });
});
