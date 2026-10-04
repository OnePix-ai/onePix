import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { readFrozenEntry } from "../../compatibility/frozen-run.mjs";
import {
  canonicalJson,
  writeCanonicalJsonAtomic,
} from "../../release/canonical-json.mjs";

export const RELEASE_HARDENING_PERFORMANCE_PROTOCOL = Object.freeze({
  measured_runs: 30,
  warmup_runs: 5,
});

const subjectPolicies = Object.freeze({
  ffmpeg_path: 1.10,
  offline_pipeline: 1.15,
});
const subjectIds = Object.freeze(["offline_pipeline", "ffmpeg_path"]);
const pinnedLegacyCommit = "848b054e4fae40dabc62ec58e960b573e83793ac";
const candidatePattern = /^[a-f0-9]{40}$/u;
const digestPattern = /^[a-f0-9]{64}$/u;
const versionPattern = /^[A-Za-z0-9][A-Za-z0-9.+_-]{0,127}$/u;
const decimalPattern = /^(?:0|[1-9][0-9]{0,19})$/u;
const repositoryRoot = resolve(import.meta.dirname, "../../..");
const legacyBaselineEntry = Object.freeze({
  path: "legacy-performance-baseline.json",
  sha256: "f0782d8eaa2f370a7a5d334f5fcebc332d8ae5a29c17de171cc821fdd911ddb9",
});

function fail(message) {
  throw new TypeError(`ReleaseHardening performance ${message}`);
}

function plainRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(value, keys) {
  return plainRecord(value) &&
    Object.keys(value).sort().join("\n") === [...keys].sort().join("\n");
}

function freeze(value) {
  if (Array.isArray(value)) {
    for (const entry of value) freeze(entry);
  } else if (plainRecord(value)) {
    for (const entry of Object.values(value)) freeze(entry);
  }
  return Object.freeze(value);
}

function digest(value, label) {
  if (typeof value !== "string" || !digestPattern.test(value)) {
    fail(`${label} digest is invalid`);
  }
  return value;
}

function positiveNumber(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    fail(`${label} must be a positive finite number`);
  }
  return value;
}

function parseLegacyPerformanceBaselineShape(value) {
  if (!exactKeys(value, ["schema_version", "source_commit", "subjects"]) ||
    value.schema_version !== 1 || value.source_commit !== pinnedLegacyCommit ||
    !Array.isArray(value.subjects) || value.subjects.length !== subjectIds.length) {
    fail("legacy baseline shape or source commit is invalid");
  }
  const subjects = value.subjects.map((subject, index) => {
    const expectedId = subjectIds[index];
    if (!exactKeys(subject, ["id", "median_ms", "output_sha256", "p95_ms"]) ||
      subject.id !== expectedId) {
      fail("legacy baseline subject inventory is invalid");
    }
    const medianMs = positiveNumber(subject.median_ms, `${expectedId} baseline median`);
    const p95Ms = positiveNumber(subject.p95_ms, `${expectedId} baseline p95`);
    if (p95Ms < medianMs) fail(`${expectedId} baseline p95 precedes median`);
    return {
      id: expectedId,
      median_ms: medianMs,
      output_sha256: digest(subject.output_sha256, `${expectedId} baseline output`),
      p95_ms: p95Ms,
    };
  });
  return freeze({
    schema_version: 1,
    source_commit: pinnedLegacyCommit,
    subjects,
  });
}

export const legacyPerformanceBaseline = parseLegacyPerformanceBaselineShape(
  await readFrozenEntry(
    join(repositoryRoot, "tests", "fixtures", "release-hardening"),
    legacyBaselineEntry,
  ),
);

export function parseLegacyPerformanceBaseline(value) {
  const parsed = parseLegacyPerformanceBaselineShape(value);
  if (canonicalJson(parsed) !== canonicalJson(legacyPerformanceBaseline)) {
    fail("legacy baseline differs from the frozen repository identity");
  }
  return legacyPerformanceBaseline;
}

function median(sorted) {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

export function summarizePerformanceSeries(durationNanoseconds) {
  if (!Array.isArray(durationNanoseconds) || durationNanoseconds.length === 0) {
    fail("statistics require raw samples");
  }
  const milliseconds = durationNanoseconds.map((value, index) => {
    if (!Number.isSafeInteger(value) || value <= 0) {
      fail(`sample ${index} duration is invalid`);
    }
    return value / 1_000_000;
  }).sort((left, right) => left - right);
  const sampleMedian = median(milliseconds);
  const deviations = milliseconds
    .map((value) => Math.abs(value - sampleMedian))
    .sort((left, right) => left - right);
  return freeze({
    mad_ms: median(deviations),
    p50_ms: milliseconds[Math.ceil(milliseconds.length * 0.50) - 1],
    p95_ms: milliseconds[Math.ceil(milliseconds.length * 0.95) - 1],
    sample_count: milliseconds.length,
  });
}

function parseTiming(value, label) {
  if (!exactKeys(value, ["completed_ns", "duration_ns", "started_ns"])) {
    fail(`${label} timing shape is invalid`);
  }
  for (const field of ["completed_ns", "duration_ns", "started_ns"]) {
    if (typeof value[field] !== "string" || !decimalPattern.test(value[field])) {
      fail(`${label} monotonic timing is invalid`);
    }
  }
  const started = BigInt(value.started_ns);
  const completed = BigInt(value.completed_ns);
  const duration = BigInt(value.duration_ns);
  if (completed <= started || duration <= 0n || completed - started !== duration ||
    duration > 3_600_000_000_000n) {
    fail(`${label} monotonic duration is invalid`);
  }
  return freeze({
    completed_ns: completed.toString(),
    duration_ns: duration.toString(),
    started_ns: started.toString(),
  });
}

function parseSamples(value, expectedCount, label, baselineDigest) {
  if (!Array.isArray(value) || value.length !== expectedCount) {
    fail(`${label} requires exactly ${
      expectedCount === 30 ? "thirty measured runs" : "five warmup runs"
    }`);
  }
  return freeze(value.map((sample, index) => {
    if (!exactKeys(sample, ["output_sha256", "sample_index", "typescript"])) {
      fail(`${label} raw sample shape is invalid`);
    }
    if (sample.sample_index !== index) fail(`${label} sample order is invalid`);
    const outputSha256 = digest(sample.output_sha256, `${label} output`);
    if (outputSha256 !== baselineDigest) {
      fail(`${label} output differs from legacy baseline`);
    }
    return {
      output_sha256: outputSha256,
      sample_index: index,
      typescript: parseTiming(sample.typescript, `${label} TypeScript`),
    };
  }));
}

function parseRuntime(value) {
  if (!exactKeys(value, ["executable_sha256", "implementation", "version"]) ||
    value.implementation !== "typescript" || typeof value.version !== "string" ||
    !versionPattern.test(value.version)) {
    fail("TypeScript runtime identity is invalid");
  }
  return freeze({
    executable_sha256: digest(value.executable_sha256, "TypeScript executable"),
    implementation: "typescript",
    version: value.version,
  });
}

function parseSharedRuntime(value, subjectId) {
  if (subjectId === "offline_pipeline") {
    if (value !== null) fail("offline Pipeline shared runtime must be null");
    return null;
  }
  if (!exactKeys(value, [
    "configuration_sha256",
    "ffmpeg_sha256",
    "ffprobe_sha256",
    "target",
    "version",
  ]) || !["darwin-arm64", "darwin-x64", "win32-x64"].includes(value.target) ||
    value.version !== "8.0.1") {
    fail("FFmpeg runtime identity is invalid");
  }
  return freeze({
    configuration_sha256: digest(value.configuration_sha256, "FFmpeg configuration"),
    ffmpeg_sha256: digest(value.ffmpeg_sha256, "FFmpeg executable"),
    ffprobe_sha256: digest(value.ffprobe_sha256, "ffprobe executable"),
    target: value.target,
    version: value.version,
  });
}

const subjectInputKeys = Object.freeze([
  "external_request_count",
  "fixture_sha256",
  "id",
  "paid_operation_count",
  "samples",
  "shared_runtime",
  "typescript_runtime",
  "warmups",
]);

function parseSubject(value, expectedId, baseline) {
  if (!exactKeys(value, subjectInputKeys) || value.id !== expectedId) {
    fail("subject inventory is invalid");
  }
  if (value.external_request_count !== 0) fail("external network request was observed");
  if (value.paid_operation_count !== 0) fail("paid operation was observed");
  const warmups = parseSamples(
    value.warmups,
    RELEASE_HARDENING_PERFORMANCE_PROTOCOL.warmup_runs,
    `${expectedId} warmup`,
    baseline.output_sha256,
  );
  const samples = parseSamples(
    value.samples,
    RELEASE_HARDENING_PERFORMANCE_PROTOCOL.measured_runs,
    `${expectedId} measured`,
    baseline.output_sha256,
  );
  const typescript = summarizePerformanceSeries(
    samples.map(({ typescript: timing }) => Number(timing.duration_ns)),
  );
  const medianRatio = typescript.p50_ms / baseline.median_ms;
  const p95Ratio = typescript.p95_ms / baseline.p95_ms;
  const maxRatio = subjectPolicies[expectedId];
  if (!Number.isFinite(medianRatio) || !Number.isFinite(p95Ratio) ||
    medianRatio > maxRatio || p95Ratio > maxRatio) {
    fail(
      `${expectedId} regression exceeds ${maxRatio} ` +
        `(median=${medianRatio.toFixed(6)}, p95=${p95Ratio.toFixed(6)})`,
    );
  }
  return freeze({
    budget: {
      legacy_median_ms: baseline.median_ms,
      legacy_p95_ms: baseline.p95_ms,
      max_ratio: maxRatio,
      median_ratio: medianRatio,
      p95_ratio: p95Ratio,
      pass: true,
      typescript_median_ms: typescript.p50_ms,
      typescript_p95_ms: typescript.p95_ms,
    },
    external_request_count: 0,
    fixture_sha256: digest(value.fixture_sha256, `${expectedId} fixture`),
    id: expectedId,
    paid_operation_count: 0,
    samples,
    shared_runtime: parseSharedRuntime(value.shared_runtime, expectedId),
    statistics: {
      legacy_baseline: {
        median_ms: baseline.median_ms,
        p95_ms: baseline.p95_ms,
      },
      typescript,
    },
    status: "PASS",
    typescript_runtime: parseRuntime(value.typescript_runtime),
    warmups,
  });
}

function parseHost(value) {
  if (!exactKeys(value, ["architecture", "cpu", "os_platform", "os_release"])) {
    fail("host identity is invalid");
  }
  for (const [label, candidate] of Object.entries(value)) {
    if (typeof candidate !== "string" || candidate.length < 1 || candidate.length > 256 ||
      candidate.includes("\0") ||
      (label === "architecture" && !["arm64", "x64"].includes(candidate)) ||
      (label === "os_platform" && !["darwin", "win32"].includes(candidate))) {
      fail("host identity is invalid");
    }
  }
  return freeze({ ...value });
}

export function createPerformanceReport(input) {
  if (!exactKeys(input, ["candidate_sha", "host", "subjects"])) {
    fail("report input is invalid");
  }
  if (typeof input.candidate_sha !== "string" || !candidatePattern.test(input.candidate_sha)) {
    fail("candidate SHA is invalid");
  }
  if (!Array.isArray(input.subjects) || input.subjects.length !== subjectIds.length) {
    fail("subject inventory is invalid");
  }
  const legacyBaseline = legacyPerformanceBaseline;
  const subjects = subjectIds.map((id, index) =>
    parseSubject(input.subjects[index], id, legacyBaseline.subjects[index])
  );
  return freeze({
    candidate_sha: input.candidate_sha,
    host: parseHost(input.host),
    identities: {
      legacy_baseline: legacyBaseline,
    },
    protocol: RELEASE_HARDENING_PERFORMANCE_PROTOCOL,
    schema_version: 1,
    subjects,
    summary: {
      local_status: "PASS",
      subject_count: subjects.length,
      trusted_status: "TRUSTED_DEFERRED",
    },
  });
}

export function parsePerformanceReport(value) {
  if (!exactKeys(value, [
    "candidate_sha",
    "host",
    "identities",
    "protocol",
    "schema_version",
    "subjects",
    "summary",
  ]) || value.schema_version !== 1 || !Array.isArray(value.subjects)) {
    fail("report shape is invalid");
  }
  if (
    canonicalJson(value.identities?.legacy_baseline) !==
      canonicalJson(legacyPerformanceBaseline)
  ) {
    fail("report legacy baseline differs from the frozen repository identity");
  }
  const report = createPerformanceReport({
    candidate_sha: value.candidate_sha,
    host: value.host,
    subjects: value.subjects.map((subject) => Object.fromEntries(
      subjectInputKeys.map((key) => [key, subject?.[key]]),
    )),
  });
  if (canonicalJson(report) !== canonicalJson(value)) {
    fail("report is not canonical or internally consistent");
  }
  return report;
}

export async function writePerformanceReport(path, value) {
  const report = parsePerformanceReport(value);
  await mkdir(dirname(path), { mode: 0o700, recursive: true });
  await writeCanonicalJsonAtomic(path, report, {
    prefix: ".onepix-release-hardening-performance-report-",
  });
}
