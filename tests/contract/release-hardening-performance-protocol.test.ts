import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  createPerformanceReport,
  RELEASE_HARDENING_PERFORMANCE_PROTOCOL,
  parseLegacyPerformanceBaseline,
  parsePerformanceReport,
  summarizePerformanceSeries,
  writePerformanceReport,
} from "../../scripts/quality/release-hardening/performance-report.mjs";

const temporaryRoots: string[] = [];
const digest = (value: string) => value.repeat(64);

function timing(duration: number, offset: number) {
  return {
    completed_ns: String(offset + duration),
    duration_ns: String(duration),
    started_ns: String(offset),
  };
}

function samples(count: number, duration: number, outputSha256: string) {
  return Array.from({ length: count }, (_, sampleIndex) => ({
    output_sha256: outputSha256,
    sample_index: sampleIndex,
    typescript: timing(duration + sampleIndex, 1_000_000 + sampleIndex * 10_000),
  }));
}

function legacyBaseline() {
  return {
    schema_version: 1,
    source_commit: "848b054e4fae40dabc62ec58e960b573e83793ac",
    subjects: [
      {
        id: "offline_pipeline",
        median_ms: 6.674601,
        output_sha256: "2d8866232cdb88fac7a0acce6a646619b0eac32ab1e6939fe145880362075d4f",
        p95_ms: 7.506419,
      },
      {
        id: "ffmpeg_path",
        median_ms: 111.003491,
        output_sha256: "3b99292c3ad6eca6c334445d81c8876c26fc21d0e35b2d28ce74b2260c900195",
        p95_ms: 116.091908,
      },
    ],
  };
}

function identity() {
  return {
    executable_sha256: digest("b"),
    implementation: "typescript",
    version: "v24.13.0",
  };
}

function subject(
  id: "offline_pipeline" | "ffmpeg_path",
  typescriptDuration: number,
) {
  const outputSha256 = legacyBaseline().subjects.find((entry) => entry.id === id)!.output_sha256;
  return {
    external_request_count: 0,
    fixture_sha256: digest(id === "offline_pipeline" ? "c" : "d"),
    id,
    paid_operation_count: 0,
    samples: samples(30, typescriptDuration, outputSha256),
    shared_runtime: id === "ffmpeg_path"
      ? {
          configuration_sha256: digest("a"),
          ffmpeg_sha256: digest("1"),
          ffprobe_sha256: digest("2"),
          target: "darwin-x64",
          version: "8.0.1",
        }
      : null,
    typescript_runtime: identity(),
    warmups: samples(5, typescriptDuration, outputSha256),
  };
}

function reportInput() {
  return {
    candidate_sha: "9".repeat(40),
    host: {
      architecture: "x64",
      cpu: "Fixture CPU",
      os_platform: "darwin",
      os_release: "25.0.0",
    },
    subjects: [
      subject("offline_pipeline", 6_500_000),
      subject("ffmpeg_path", 108_000_000),
    ],
  };
}

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

describe("ReleaseHardening frozen performance protocol", () => {
  it("requires five warmups and thirty deterministic TypeScript runs", () => {
    expect(RELEASE_HARDENING_PERFORMANCE_PROTOCOL).toEqual({
      measured_runs: 30,
      warmup_runs: 5,
    });
  });

  it("validates the exact frozen legacy baseline shape", () => {
    expect(parseLegacyPerformanceBaseline(legacyBaseline())).toEqual(legacyBaseline());
    for (const invalid of [
      { ...legacyBaseline(), extra: true },
      { ...legacyBaseline(), source_commit: "9".repeat(40) },
      { ...legacyBaseline(), subjects: [...legacyBaseline().subjects].reverse() },
      { ...legacyBaseline(), subjects: legacyBaseline().subjects.slice(1) },
      {
        ...legacyBaseline(),
        subjects: legacyBaseline().subjects.map((entry, index) =>
          index === 0 ? { ...entry, median_ms: 0 } : entry
        ),
      },
      {
        ...legacyBaseline(),
        subjects: legacyBaseline().subjects.map((entry, index) =>
          index === 0 ? { ...entry, p95_ms: -1 } : entry
        ),
      },
    ]) {
      expect(() => parseLegacyPerformanceBaseline(invalid)).toThrow();
    }
  });

  it("retains raw TypeScript samples and compares median and p95 to the baseline", () => {
    const values = Array.from({ length: 30 }, (_, index) =>
      (index + 1) * 1_000_000
    );
    values[29] = 1_000_000_000;
    expect(summarizePerformanceSeries(values)).toEqual({
      mad_ms: 7.5,
      p50_ms: 15,
      p95_ms: 29,
      sample_count: 30,
    });

    const report = createPerformanceReport(reportInput());
    expect(report.subjects[0]?.samples).toHaveLength(30);
    expect(report.subjects[0]?.warmups).toHaveLength(5);
    expect(report.subjects[0]?.budget).toMatchObject({
      max_ratio: 1.15,
      pass: true,
    });
    expect(report.subjects[1]?.budget).toMatchObject({
      max_ratio: 1.1,
      pass: true,
    });
    expect(parsePerformanceReport(structuredClone(report))).toEqual(report);
  });

  it("rejects caller-selected baseline timings and output identities", () => {
    const input = reportInput();
    const inflatedTiming = {
      ...legacyBaseline(),
      subjects: legacyBaseline().subjects.map((entry) => ({
          ...entry,
          median_ms: 1_000_000_000_000,
          p95_ms: 1_000_000_000_000,
        })),
    };
    expect(() => parseLegacyPerformanceBaseline(inflatedTiming))
      .toThrow(/baseline|frozen|identity/iu);
    expect(() => createPerformanceReport({
      ...input,
      legacy_baseline: inflatedTiming,
    })).toThrow(/input|baseline|frozen|identity/iu);

    const wrongOutput = digest("7");
    const outputDrift = {
      ...legacyBaseline(),
      subjects: legacyBaseline().subjects.map((entry, index) =>
          index === 0 ? { ...entry, output_sha256: wrongOutput } : entry
        ),
    };
    expect(() => parseLegacyPerformanceBaseline(outputDrift))
      .toThrow(/baseline|frozen|identity/iu);

    const report = structuredClone(createPerformanceReport(input)) as any;
    report.identities.legacy_baseline.subjects[0]!.output_sha256 = wrongOutput;
    for (const sample of [
      ...report.subjects[0]!.warmups,
      ...report.subjects[0]!.samples,
    ]) sample.output_sha256 = wrongOutput;
    expect(() => parsePerformanceReport(report)).toThrow(/baseline|frozen|identity/iu);
  });

  it("rejects missing, reordered, non-monotonic, altered, or hash-drifted samples", () => {
    const input = reportInput();
    expect(() => createPerformanceReport({
      ...input,
      subjects: input.subjects.map((value, index) =>
        index === 0 ? { ...value, samples: value.samples.slice(1) } : value
      ),
    })).toThrow(/thirty/iu);
    expect(() => createPerformanceReport({
      ...input,
      subjects: input.subjects.map((value, index) =>
        index === 0 ? { ...value, samples: [...value.samples].reverse() } : value
      ),
    })).toThrow(/sample order/iu);
    expect(() => createPerformanceReport({
      ...input,
      subjects: input.subjects.map((value, index) => index === 0
        ? {
            ...value,
            samples: value.samples.map((sample, sampleIndex) => sampleIndex === 0
              ? {
                  ...sample,
                  typescript: {
                    ...sample.typescript,
                    completed_ns: sample.typescript.started_ns,
                  },
                }
              : sample),
          }
        : value),
    })).toThrow(/monotonic/iu);
    expect(() => createPerformanceReport({
      ...input,
      subjects: input.subjects.map((value, index) => index === 0
        ? {
            ...value,
            samples: value.samples.map((sample, sampleIndex) => sampleIndex === 0
              ? { ...sample, output_sha256: digest("7") }
              : sample),
          }
        : value),
    })).toThrow(/baseline/iu);
  });

  it("fails closed on identity drift, network, paid work, or median/p95 regression", () => {
    const input = reportInput();
    for (const override of [
      { external_request_count: 1 },
      { paid_operation_count: 1 },
      { fixture_sha256: "invalid" },
      { typescript_runtime: { ...identity(), implementation: "python" } },
    ]) {
      expect(() => createPerformanceReport({
        ...input,
        subjects: input.subjects.map((value, index) => index === 0
          ? { ...value, ...override }
          : value),
      })).toThrow();
    }
    expect(() => createPerformanceReport({
      ...input,
      subjects: [subject("offline_pipeline", 9_000_000), input.subjects[1]!],
    })).toThrow(/regression/iu);
    expect(() => createPerformanceReport({
      ...input,
      subjects: [input.subjects[0]!, subject("ffmpeg_path", 130_000_000)],
    })).toThrow(/regression/iu);
  });

  it("writes candidate-bound canonical mode-0600 evidence", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-release-hardening-performance-report-"));
    temporaryRoots.push(root);
    const output = join(root, "local", "performance.json");
    const report = createPerformanceReport(reportInput());

    await writePerformanceReport(output, report);
    const first = await readFile(output, "utf8");
    await writePerformanceReport(output, structuredClone(report));

    expect(await readFile(output, "utf8")).toBe(first);
    expect(JSON.parse(first)).toEqual(report);
    expect((await stat(output)).mode & 0o777).toBe(0o600);
  });
});
