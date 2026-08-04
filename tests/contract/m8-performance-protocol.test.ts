import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  createPerformanceReport,
  m8PerformanceProtocol,
  parsePerformanceReport,
  performancePairOrder,
  summarizePerformanceSeries,
  writePerformanceReport,
} from "../../scripts/m8/performance-report.mjs";

const temporaryRoots: string[] = [];
const digest = (value: string) => value.repeat(64);

function timing(duration: number, offset: number) {
  return {
    completed_ns: String(offset + duration),
    duration_ns: String(duration),
    started_ns: String(offset),
  };
}

function pairs(count: number, pythonDuration: number, typescriptDuration: number) {
  return Array.from({ length: count }, (_, pairIndex) => ({
    order: performancePairOrder(pairIndex),
    output_sha256: digest("e"),
    pair_index: pairIndex,
    python: timing(pythonDuration + pairIndex, 1_000_000 + pairIndex * 10_000),
    typescript: timing(
      typescriptDuration + pairIndex,
      2_000_000 + pairIndex * 10_000,
    ),
  }));
}

function identity(implementation: "python" | "typescript") {
  return {
    executable_sha256: digest(implementation === "python" ? "a" : "b"),
    implementation,
    version: implementation === "python" ? "3.11.12" : "v24.13.0",
  };
}

function subject(
  id: "offline_pipeline" | "ffmpeg_path",
  pythonDuration: number,
  typescriptDuration: number,
) {
  return {
    external_request_count: 0,
    fixture_sha256: digest(id === "offline_pipeline" ? "c" : "d"),
    id,
    paid_operation_count: 0,
    python_runtime: identity("python"),
    samples: pairs(30, pythonDuration, typescriptDuration),
    shared_runtime: id === "ffmpeg_path"
      ? {
          configuration_sha256: digest("f"),
          ffmpeg_sha256: digest("1"),
          ffprobe_sha256: digest("2"),
          target: "darwin-x64",
          version: "8.0.1",
        }
      : null,
    typescript_runtime: identity("typescript"),
    warmups: pairs(5, pythonDuration, typescriptDuration),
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
    python_reference: {
      commit: "848b054e4fae40dabc62ec58e960b573e83793ac",
      source_tree_sha256: digest("3"),
      verified_files: 42,
    },
    subjects: [
      subject("offline_pipeline", 100_000_000, 114_000_000),
      subject("ffmpeg_path", 200_000_000, 219_000_000),
    ],
  };
}

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

describe("M8 paired performance protocol", () => {
  it("requires five warmups, thirty measured pairs, and alternating order", () => {
    expect(m8PerformanceProtocol).toEqual({
      measured_pairs: 30,
      warmup_pairs: 5,
    });
    expect(Array.from({ length: 6 }, (_, index) => performancePairOrder(index)))
      .toEqual([
        "python-first",
        "typescript-first",
        "python-first",
        "typescript-first",
        "python-first",
        "typescript-first",
      ]);
  });

  it("retains every raw sample and calculates p50, p95, and MAD", () => {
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

  it("rejects missing, reordered, non-monotonic, or altered raw samples", () => {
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
    })).toThrow(/pair order/iu);
    expect(() => createPerformanceReport({
      ...input,
      subjects: input.subjects.map((value, index) => index === 0
        ? {
            ...value,
            samples: value.samples.map((sample, sampleIndex) => sampleIndex === 0
              ? {
                  ...sample,
                  python: { ...sample.python, completed_ns: sample.python.started_ns },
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
              ? {
                  ...sample,
                  python: { ...sample.python, duration_ns: "1" },
                }
              : sample),
          }
        : value),
    })).toThrow(/duration/iu);
  });

  it("fails closed on fixture/runtime drift, network, paid work, or p95 regression", () => {
    const input = reportInput();
    for (const override of [
      { external_request_count: 1 },
      { paid_operation_count: 1 },
      { fixture_sha256: "invalid" },
      {
        python_runtime: {
          ...identity("python"),
          implementation: "typescript",
        },
      },
    ]) {
      expect(() => createPerformanceReport({
        ...input,
        subjects: input.subjects.map((value, index) => index === 0
          ? {
              ...value,
              ...override,
              warmups: value.warmups.map((sample) => ({
                ...sample,
                ...(override.fixture_sha256 === undefined ? {} : {
                  output_sha256: digest("7"),
                }),
              })),
            }
          : value),
      })).toThrow();
    }
    expect(() => createPerformanceReport({
      ...input,
      subjects: [
        subject("offline_pipeline", 100_000_000, 116_000_000),
        input.subjects[1]!,
      ],
    })).toThrow(/p95 ratio/iu);
    expect(() => createPerformanceReport({
      ...input,
      subjects: [
        input.subjects[0]!,
        subject("ffmpeg_path", 200_000_000, 221_000_000),
      ],
    })).toThrow(/p95 ratio/iu);
  });

  it("writes candidate-bound canonical mode-0600 evidence", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m8-performance-report-"));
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
