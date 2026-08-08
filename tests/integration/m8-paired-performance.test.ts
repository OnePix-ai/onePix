import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  m8PerformanceSubjectDefinitions,
  runPairedPerformanceProtocol,
} from "../../scripts/m8/paired-performance.mjs";
import {
  m8PerformanceProtocol,
  parsePerformanceReport,
} from "../../scripts/m8/performance-report.mjs";

const temporaryRoots: string[] = [];
const hash = (value: string) => value.repeat(64);

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(temporaryRoots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

function legacyBaseline() {
  return {
    schema_version: 1 as const,
    source_commit: "848b054e4fae40dabc62ec58e960b573e83793ac" as const,
    subjects: [
      {
        id: "offline_pipeline" as const,
        median_ms: 100,
        output_sha256: hash("4"),
        p95_ms: 100,
      },
      {
        id: "ffmpeg_path" as const,
        median_ms: 200,
        output_sha256: hash("5"),
        p95_ms: 200,
      },
    ] as const,
  };
}

function identities() {
  return {
    host: {
      architecture: "x64",
      cpu: "Fixture CPU",
      os_platform: "darwin",
      os_release: "25.0.0",
    },
    subjects: m8PerformanceSubjectDefinitions.map((definition) => ({
      fixture_sha256: hash(definition.id === "offline_pipeline" ? "c" : "d"),
      id: definition.id,
      shared_runtime: definition.id === "ffmpeg_path"
        ? {
            configuration_sha256: hash("f"),
            ffmpeg_sha256: hash("1"),
            ffprobe_sha256: hash("2"),
            target: "darwin-x64" as const,
            version: "8.0.1" as const,
          }
        : null,
      typescript_runtime: {
        executable_sha256: hash("b"),
        implementation: "typescript" as const,
        version: "v24.13.0",
      },
    })),
  };
}

function validSample(request: { implementation: string; subject: { id: string } }) {
  const duration = request.subject.id === "offline_pipeline" ? 110_000_000 : 210_000_000;
  return {
    completed_ns: String(1_000_000_000 + duration),
    external_request_count: 0,
    output_sha256: hash(request.subject.id === "offline_pipeline" ? "4" : "5"),
    paid_operation_count: 0,
    started_ns: "1000000000",
  };
}

describe("M8 frozen-baseline performance runner", () => {
  it("runs deterministic TypeScript-only samples for both subjects", async () => {
    const calls: Array<{
      implementation: string;
      phase: string;
      sampleIndex?: number;
      subject: string;
    }> = [];
    const inspectIdentities = vi.fn(async () => identities());
    const report = await runPairedPerformanceProtocol({
      candidateSha: "9".repeat(40),
      inspectIdentities,
      legacyBaseline: legacyBaseline(),
      runSample: async (request) => {
        calls.push({
          implementation: request.implementation,
          phase: request.phase,
          sampleIndex: request.sampleIndex,
          subject: request.subject.id,
        });
        return validSample(request);
      },
    });

    expect(inspectIdentities).toHaveBeenCalledTimes(2);
    expect(calls).toHaveLength(
      m8PerformanceSubjectDefinitions.length *
        (m8PerformanceProtocol.warmup_runs + m8PerformanceProtocol.measured_runs),
    );
    expect(calls.every(({ implementation }) => implementation === "typescript")).toBe(true);
    expect(calls.slice(0, m8PerformanceProtocol.warmup_runs).map(({ sampleIndex }) => sampleIndex))
      .toEqual([0, 1, 2, 3, 4]);
    expect(report.identities.legacy_baseline).toMatchObject({
      schema_version: 1,
      source_commit: "848b054e4fae40dabc62ec58e960b573e83793ac",
    });
    expect(report.subjects.every(({ samples }) => samples.length === 30)).toBe(true);
  });

  it("rejects identity drift, missing results, output drift, network, and paid work", async () => {
    const before = identities();
    const drifted = identities();
    drifted.subjects[0]!.fixture_sha256 = hash("8");
    let inspections = 0;
    await expect(runPairedPerformanceProtocol({
      candidateSha: "9".repeat(40),
      inspectIdentities: async () => inspections++ === 0 ? before : drifted,
      legacyBaseline: legacyBaseline(),
      runSample: validSample,
    })).rejects.toThrow(/identity drift/iu);

    for (const override of [
      null,
      { output_sha256: hash("7") },
      { external_request_count: 1 },
      { paid_operation_count: 1 },
    ]) {
      await expect(runPairedPerformanceProtocol({
        candidateSha: "9".repeat(40),
        inspectIdentities: async () => identities(),
        legacyBaseline: legacyBaseline(),
        runSample: async (request) => {
          const result = validSample(request);
          const sampleIndex = request.sampleIndex;
          if (
            request.subject.id === "offline_pipeline" &&
            request.phase === "measured" &&
            sampleIndex === 0 &&
            request.implementation === "typescript"
          ) {
            return override === null ? undefined : { ...result, ...override };
          }
          return result;
        },
      })).rejects.toThrow();
    }
  });

  it("writes one report only after the complete protocol passes", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m8-frozen-performance-"));
    temporaryRoots.push(root);
    const outputPath = join(root, "performance.json");

    await runPairedPerformanceProtocol({
      candidateSha: "9".repeat(40),
      inspectIdentities: async () => identities(),
      legacyBaseline: legacyBaseline(),
      outputPath,
      runSample: async (request) => validSample(request),
    });

    expect(parsePerformanceReport(
      JSON.parse(await readFile(outputPath, "utf8")),
    ).summary).toMatchObject({
      local_status: "PASS",
      subject_count: 2,
      trusted_status: "TRUSTED_DEFERRED",
    });
  });
});
