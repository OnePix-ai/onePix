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

function identities() {
  return {
    host: {
      architecture: "x64",
      cpu: "Fixture CPU",
      os_platform: "darwin",
      os_release: "25.0.0",
    },
    python_reference: {
      commit: "848b054e4fae40dabc62ec58e960b573e83793ac",
      source_tree_sha256: hash("3"),
      verified_files: 42,
    },
    subjects: m8PerformanceSubjectDefinitions.map((definition) => ({
      fixture_sha256: hash(definition.id === "offline_pipeline" ? "c" : "d"),
      id: definition.id,
      python_runtime: {
        executable_sha256: hash("a"),
        implementation: "python" as const,
        version: "3.11.12",
      },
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

describe("M8 paired performance runner", () => {
  it("runs both subjects with alternating pair order and retains all samples", async () => {
    const calls: Array<{
      implementation: string;
      order: string;
      pairIndex: number;
      phase: string;
      subject: string;
    }> = [];
    let clock = 1_000_000_000;
    const inspectIdentities = vi.fn(async () => identities());
    const report = await runPairedPerformanceProtocol({
      candidateSha: "9".repeat(40),
      inspectIdentities,
      runSample: async (request) => {
        calls.push({
          implementation: request.implementation,
          order: request.order,
          pairIndex: request.pairIndex,
          phase: request.phase,
          subject: request.subject.id,
        });
        const started = clock;
        const duration = request.implementation === "python"
          ? 100_000_000
          : request.subject.id === "offline_pipeline"
            ? 110_000_000
            : 105_000_000;
        clock += duration + 1_000_000;
        return {
          completed_ns: String(started + duration),
          external_request_count: 0,
          output_sha256: hash(request.subject.id === "offline_pipeline" ? "4" : "5"),
          paid_operation_count: 0,
          started_ns: String(started),
        };
      },
    });

    expect(inspectIdentities).toHaveBeenCalledTimes(2);
    expect(calls).toHaveLength(
      m8PerformanceSubjectDefinitions.length *
        (m8PerformanceProtocol.warmup_pairs + m8PerformanceProtocol.measured_pairs) *
        2,
    );
    for (let index = 0; index < calls.length; index += 2) {
      const pair = calls.slice(index, index + 2);
      expect(pair.map(({ implementation }) => implementation)).toEqual(
        pair[0]?.order === "python-first"
          ? ["python", "typescript"]
          : ["typescript", "python"],
      );
    }
    expect(report.subjects).toHaveLength(2);
    expect(report.subjects.every(({ samples }) => samples.length === 30)).toBe(true);
  });

  it("rejects identity drift, missing results, output drift, network, and paid work", async () => {
    const validSample = async (request: {
      implementation: string;
      subject: { id: string };
    }) => ({
      completed_ns: request.implementation === "python" ? "200" : "300",
      external_request_count: 0,
      output_sha256: hash(request.subject.id === "offline_pipeline" ? "4" : "5"),
      paid_operation_count: 0,
      started_ns: request.implementation === "python" ? "100" : "190",
    });
    const before = identities();
    const drifted = identities();
    drifted.subjects[0]!.fixture_sha256 = hash("8");
    let inspections = 0;
    await expect(runPairedPerformanceProtocol({
      candidateSha: "9".repeat(40),
      inspectIdentities: async () => inspections++ === 0 ? before : drifted,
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
        runSample: async (request) => {
          const result = await validSample(request);
          if (
            request.subject.id === "offline_pipeline" &&
            request.phase === "measured" &&
            request.pairIndex === 0 &&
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
    const root = await mkdtemp(join(tmpdir(), "onepix-m8-paired-performance-"));
    temporaryRoots.push(root);
    const outputPath = join(root, "performance.json");

    await runPairedPerformanceProtocol({
      candidateSha: "9".repeat(40),
      inspectIdentities: async () => identities(),
      outputPath,
      runSample: async (request) => ({
        completed_ns: request.implementation === "python" ? "200" : "300",
        external_request_count: 0,
        output_sha256: hash(request.subject.id === "offline_pipeline" ? "4" : "5"),
        paid_operation_count: 0,
        started_ns: request.implementation === "python" ? "100" : "190",
      }),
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
