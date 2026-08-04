import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";

import {
  canonicalJson,
  writeCanonicalJsonAtomic,
} from "../release/canonical-json.mjs";

export const m8PerformanceProtocol = Object.freeze({
  measured_pairs: 30,
  warmup_pairs: 5,
});

const subjectPolicies = Object.freeze({
  ffmpeg_path: 1.10,
  offline_pipeline: 1.15,
});
const candidatePattern = /^[a-f0-9]{40}$/u;
const digestPattern = /^[a-f0-9]{64}$/u;
const versionPattern = /^[A-Za-z0-9][A-Za-z0-9.+_-]{0,127}$/u;
const decimalPattern = /^(?:0|[1-9][0-9]{0,19})$/u;
const pinnedPythonCommit = "848b054e4fae40dabc62ec58e960b573e83793ac";

function fail(message) {
  throw new TypeError(`M8 performance ${message}`);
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

function nonNegativeInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) {
    fail(`${label} must be a non-negative integer`);
  }
  return value;
}

export function performancePairOrder(pairIndex) {
  if (!Number.isSafeInteger(pairIndex) || pairIndex < 0) {
    fail("pair index is invalid");
  }
  return pairIndex % 2 === 0 ? "python-first" : "typescript-first";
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
  if (
    completed <= started ||
    duration <= 0n ||
    completed - started !== duration ||
    duration > 3_600_000_000_000n
  ) {
    fail(`${label} monotonic duration is invalid`);
  }
  return freeze({
    completed_ns: completed.toString(),
    duration_ns: duration.toString(),
    started_ns: started.toString(),
  });
}

function parsePairs(value, expectedCount, label) {
  if (!Array.isArray(value) || value.length !== expectedCount) {
    fail(`${label} requires exactly ${
      expectedCount === 30 ? "thirty measured pairs" : "five warmup pairs"
    }`);
  }
  return freeze(value.map((sample, index) => {
    if (!exactKeys(sample, [
      "order",
      "output_sha256",
      "pair_index",
      "python",
      "typescript",
    ])) {
      fail(`${label} raw sample shape is invalid`);
    }
    if (
      sample.pair_index !== index ||
      sample.order !== performancePairOrder(index)
    ) {
      fail(`${label} pair order is invalid`);
    }
    return {
      order: sample.order,
      output_sha256: digest(sample.output_sha256, `${label} output`),
      pair_index: index,
      python: parseTiming(sample.python, `${label} Python`),
      typescript: parseTiming(sample.typescript, `${label} TypeScript`),
    };
  }));
}

function parseRuntime(value, implementation) {
  if (!exactKeys(value, [
    "executable_sha256",
    "implementation",
    "version",
  ])) {
    fail(`${implementation} runtime identity is invalid`);
  }
  if (
    value.implementation !== implementation ||
    typeof value.version !== "string" ||
    !versionPattern.test(value.version)
  ) {
    fail(`${implementation} runtime identity is invalid`);
  }
  return freeze({
    executable_sha256: digest(
      value.executable_sha256,
      `${implementation} executable`,
    ),
    implementation,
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
  ])) {
    fail("FFmpeg runtime identity is invalid");
  }
  if (
    !["darwin-arm64", "darwin-x64", "win32-x64"].includes(value.target) ||
    value.version !== "8.0.1"
  ) {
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
  "python_runtime",
  "samples",
  "shared_runtime",
  "typescript_runtime",
  "warmups",
]);

function parseSubject(value, expectedId) {
  if (!exactKeys(value, subjectInputKeys) || value.id !== expectedId) {
    fail("subject inventory is invalid");
  }
  if (value.external_request_count !== 0) {
    fail("external network request was observed");
  }
  if (value.paid_operation_count !== 0) {
    fail("paid operation was observed");
  }
  const warmups = parsePairs(
    value.warmups,
    m8PerformanceProtocol.warmup_pairs,
    `${expectedId} warmup`,
  );
  const samples = parsePairs(
    value.samples,
    m8PerformanceProtocol.measured_pairs,
    `${expectedId} measured`,
  );
  const outputDigests = new Set(
    [...warmups, ...samples].map(({ output_sha256 }) => output_sha256),
  );
  if (outputDigests.size !== 1) {
    fail(`${expectedId} output identity drifted across raw samples`);
  }
  const pythonDurations = samples.map(({ python }) => Number(python.duration_ns));
  const typescriptDurations = samples.map(({ typescript }) =>
    Number(typescript.duration_ns)
  );
  const python = summarizePerformanceSeries(pythonDurations);
  const typescript = summarizePerformanceSeries(typescriptDurations);
  const ratio = typescript.p95_ms / python.p95_ms;
  const maxRatio = subjectPolicies[expectedId];
  if (!Number.isFinite(ratio) || ratio > maxRatio) {
    fail(
      `${expectedId} p95 ratio ${ratio.toFixed(6)} exceeds ${maxRatio} ` +
        `(python=${python.p95_ms.toFixed(6)}ms, ` +
        `typescript=${typescript.p95_ms.toFixed(6)}ms)`,
    );
  }
  return freeze({
    budget: {
      max_ratio: maxRatio,
      pass: true,
      python_p95_ms: python.p95_ms,
      ratio,
      typescript_p95_ms: typescript.p95_ms,
    },
    external_request_count: 0,
    fixture_sha256: digest(value.fixture_sha256, `${expectedId} fixture`),
    id: expectedId,
    paid_operation_count: 0,
    python_runtime: parseRuntime(value.python_runtime, "python"),
    samples,
    shared_runtime: parseSharedRuntime(value.shared_runtime, expectedId),
    statistics: { python, typescript },
    status: "PASS",
    typescript_runtime: parseRuntime(value.typescript_runtime, "typescript"),
    warmups,
  });
}

function parseHost(value) {
  if (!exactKeys(value, [
    "architecture",
    "cpu",
    "os_platform",
    "os_release",
  ])) {
    fail("host identity is invalid");
  }
  for (const [label, candidate] of Object.entries(value)) {
    if (
      typeof candidate !== "string" ||
      candidate.length < 1 ||
      candidate.length > 256 ||
      candidate.includes("\0") ||
      (label === "architecture" && !["arm64", "x64"].includes(candidate)) ||
      (label === "os_platform" && !["darwin", "win32"].includes(candidate))
    ) {
      fail("host identity is invalid");
    }
  }
  return freeze({ ...value });
}

function parsePythonReference(value) {
  if (!exactKeys(value, [
    "commit",
    "source_tree_sha256",
    "verified_files",
  ]) || value.commit !== pinnedPythonCommit) {
    fail("Python reference identity is invalid");
  }
  return freeze({
    commit: value.commit,
    source_tree_sha256: digest(value.source_tree_sha256, "Python source tree"),
    verified_files: nonNegativeInteger(value.verified_files, "Python verified files"),
  });
}

export function createPerformanceReport(input) {
  if (!exactKeys(input, [
    "candidate_sha",
    "host",
    "python_reference",
    "subjects",
  ])) {
    fail("report input is invalid");
  }
  if (typeof input.candidate_sha !== "string" || !candidatePattern.test(input.candidate_sha)) {
    fail("candidate SHA is invalid");
  }
  if (!Array.isArray(input.subjects) || input.subjects.length !== 2) {
    fail("subject inventory is invalid");
  }
  const subjects = [
    parseSubject(input.subjects[0], "offline_pipeline"),
    parseSubject(input.subjects[1], "ffmpeg_path"),
  ];
  return freeze({
    candidate_sha: input.candidate_sha,
    host: parseHost(input.host),
    protocol: m8PerformanceProtocol,
    python_reference: parsePythonReference(input.python_reference),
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
    "protocol",
    "python_reference",
    "schema_version",
    "subjects",
    "summary",
  ]) || value.schema_version !== 1) {
    fail("report shape is invalid");
  }
  if (!Array.isArray(value.subjects)) fail("subject inventory is invalid");
  const report = createPerformanceReport({
    candidate_sha: value.candidate_sha,
    host: value.host,
    python_reference: value.python_reference,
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
    prefix: ".onepix-m8-performance-report-",
  });
}
