import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  releaseArtifactManifestV1Schema,
} from "@onepix/release/artifact";
import {
  releaseCandidateIdentity,
  releaseCandidateManifestV1Schema,
} from "@onepix/release/identity";

import { canonicalJson, writeCanonicalJsonAtomic } from "../../release/canonical-json.mjs";
import {
  createReleaseArtifactManifest,
  writeReleaseArtifactManifest,
} from "../../release/artifact-manifest.mjs";
import { assertReleaseObservationSafe } from "../../release/release-environment.mjs";
import { validateReleaseTargetVerification } from "../../release/verify-target.mjs";
import { parseLifecycleReport } from "./lifecycle-policy.mjs";
import { createLongRunReport } from "./long-run.mjs";
import {
  legacyPerformanceBaseline,
  parsePerformanceReport,
} from "./performance-report.mjs";
import { createStartupReport } from "./startup.mjs";
import { parseUpdateFixtureReport } from "./update-report.mjs";
import { parseNativeFsGuardSmokeResult } from "../../native-fs-guard/smoke.mjs";

export const RELEASE_HARDENING_TRUSTED_TARGETS = Object.freeze([
  "darwin-x64",
  "darwin-arm64",
  "win32-x64",
  "linux-x64",
]);

const candidatePattern = /^[a-f0-9]{40}$/u;
const digestPattern = /^[a-f0-9]{64}$/u;
const safePathPattern = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/u;
const maximumEvidenceAgeMs = 24 * 60 * 60 * 1_000;
const maximumFutureSkewMs = 5 * 60 * 1_000;

function fail(message) {
  throw new TypeError(message);
}

function plainRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(value, keys, label) {
  if (
    !plainRecord(value) ||
    Object.keys(value).sort().join("\n") !== [...keys].sort().join("\n")
  ) {
    fail(`ReleaseHardening ${label} is invalid`);
  }
  return value;
}

function digest(value, label) {
  if (typeof value !== "string" || !digestPattern.test(value)) {
    fail(`ReleaseHardening ${label} digest is invalid`);
  }
  return value;
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function canonicalFileSha256(value) {
  return sha256(`${canonicalJson(value)}\n`);
}

function timestamp(value, label) {
  if (
    typeof value !== "string" ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString() !== value
  ) {
    fail(`ReleaseHardening ${label} timestamp is invalid`);
  }
  return value;
}

function assertFresh(value, now) {
  const created = Date.parse(value);
  const current = now.getTime();
  if (
    !Number.isFinite(current) ||
    created < current - maximumEvidenceAgeMs ||
    created > current + maximumFutureSkewMs
  ) {
    fail("ReleaseHardening trusted evidence is stale or has an invalid clock");
  }
}

function parseAttestationSubjects(value) {
  if (!Array.isArray(value) || value.length === 0) {
    fail("ReleaseHardening attestation subjects are incomplete");
  }
  const subjects = value.map((subject) => {
    exactKeys(subject, ["name", "sha256"], "attestation subject");
    if (
      typeof subject.name !== "string" ||
      !safePathPattern.test(subject.name) ||
      subject.name.split("/").some((segment) => segment === "" || segment === "." || segment === "..")
    ) {
      fail("ReleaseHardening attestation subject path is invalid");
    }
    return Object.freeze({
      name: subject.name,
      sha256: digest(subject.sha256, "attestation subject"),
    });
  }).sort((left, right) => Buffer.compare(Buffer.from(left.name), Buffer.from(right.name)));
  if (new Set(subjects.map(({ name }) => name)).size !== subjects.length) {
    fail("ReleaseHardening attestation subjects are duplicated");
  }
  return Object.freeze(subjects);
}

function expectedAttestationSubjects(
  artifactManifest,
  artifactManifestSha256,
  nativeFsGuard,
  targetVerificationSha256,
) {
  return Object.freeze([
    ...artifactManifest.artifacts.map(({ path, sha256: artifactSha256 }) => ({
      name: path,
      sha256: artifactSha256,
    })),
    {
      name: `manifests/${artifactManifest.runtime_target}.json`,
      sha256: artifactManifestSha256,
    },
    {
      name: nativeFsGuard.helper_file,
      sha256: nativeFsGuard.sha256,
    },
    {
      name: nativeFsGuard.manifest_file,
      sha256: nativeFsGuard.manifest_sha256,
    },
    {
      name: `verification/${artifactManifest.runtime_target}.json`,
      sha256: targetVerificationSha256,
    },
  ].sort((left, right) => Buffer.compare(Buffer.from(left.name), Buffer.from(right.name))));
}

function parseNativeFsGuardEvidence(value, target) {
  exactKeys(value, [
    "byte_size",
    "helper_file",
    "manifest_file",
    "manifest_sha256",
    "protocol_version",
    "sha256",
    "state",
    "target",
  ], "native filesystem guard evidence");
  const prefix = target === "darwin-x64"
    ? "mac/onePix.app/Contents/Resources"
    : target === "darwin-arm64"
      ? "mac-arm64/onePix.app/Contents/Resources"
      : target === "win32-x64" ? "win-unpacked/resources" : "linux-unpacked/resources";
  const directory = `${prefix}/native/onepix-fs-guard`;
  const expectedHelper = `${directory}/${target === "win32-x64"
    ? "onepix-fs-guard.exe"
    : "onepix-fs-guard"}`;
  if (value.target !== target || value.state !== "verified" || value.protocol_version !== "2.0" ||
      !Number.isSafeInteger(value.byte_size) || value.byte_size <= 0 ||
      value.byte_size > 16 * 1024 * 1024 || value.helper_file !== expectedHelper ||
      value.manifest_file !== `${directory}/manifest.json`) {
    fail("ReleaseHardening native filesystem guard evidence is invalid or misplaced");
  }
  return Object.freeze({
    byte_size: value.byte_size,
    helper_file: value.helper_file,
    manifest_file: value.manifest_file,
    manifest_sha256: digest(value.manifest_sha256, "native filesystem guard manifest"),
    protocol_version: "2.0",
    sha256: digest(value.sha256, "native filesystem guard"),
    state: "verified",
    target,
  });
}

function parseReports(value, target) {
  if (target === "linux-x64") {
    exactKeys(value, ["native_smoke_sha256"], "trusted Linux report set");
    return Object.freeze({
      native_smoke_sha256: digest(value.native_smoke_sha256, "native smoke"),
    });
  }
  exactKeys(value, [
    "lifecycle_sha256",
    "performance_sha256",
    "stability_sha256",
    "startup_sha256",
    "update_sha256",
  ], "trusted report set");
  return Object.freeze(Object.fromEntries(
    Object.entries(value).map(([key, reportDigest]) => [key, digest(reportDigest, key)]),
  ));
}

function parseNotarization(value, target) {
  if (target === "win32-x64" || target === "linux-x64") {
    exactKeys(value, ["schema_version", "state"], `${target} notarization observation`);
    if (value.schema_version !== 1 || value.state !== "not_applicable") {
      fail(`ReleaseHardening ${target} notarization observation is invalid`);
    }
    return Object.freeze({ schema_version: 1, state: "not_applicable" });
  }
  exactKeys(value, ["authority", "schema_version", "state"], "macOS notarization observation");
  if (
    value.authority !== "apple_notary" ||
    value.schema_version !== 1 ||
    value.state !== "verified"
  ) {
    fail("ReleaseHardening macOS notarization observation is invalid");
  }
  return Object.freeze({
    authority: "apple_notary",
    schema_version: 1,
    state: "verified",
  });
}

export function parseReleaseHardeningGitHubEvidence(value, expectedJob, candidateSha) {
  exactKeys(value, [
    "environment",
    "event",
    "job",
    "ref",
    "repository",
    "run_attempt",
    "run_id",
    "sha",
    "workflow_ref",
  ], "GitHub evidence");
  if (
    value.environment !== "onepix-release-approval" ||
    value.event !== "workflow_dispatch" ||
    value.job !== expectedJob ||
    value.ref !== "refs/heads/main" ||
    value.repository !== "OnePix-ai/onePix" ||
    !Number.isSafeInteger(value.run_attempt) ||
    value.run_attempt < 1 ||
    !Number.isSafeInteger(value.run_id) ||
    value.run_id < 1 ||
    value.sha !== candidateSha ||
    value.workflow_ref !==
      "OnePix-ai/onePix/.github/workflows/desktop-build.yml@refs/heads/main"
  ) {
    fail("ReleaseHardening GitHub trusted identity is invalid");
  }
  return Object.freeze({ ...value });
}

function assertTargetIdentity(candidate, artifact) {
  if (
    artifact.candidate_sha !== candidate.candidate_sha ||
    artifact.channel !== candidate.channel ||
    artifact.version !== candidate.version
  ) {
    fail("ReleaseHardening target release identity is inconsistent");
  }
  const expectedAuthority = artifact.runtime_target === "win32-x64"
    ? "windows_authenticode"
    : artifact.runtime_target === "linux-x64"
      ? "linux_package_digest"
      : "apple_developer_id";
  if (artifact.artifacts.some(({ signature }) =>
    signature.state !== "verified" || signature.authority !== expectedAuthority
  )) {
    fail("ReleaseHardening target artifact signature is not verified");
  }
}

function assertReportIdentity(report, candidate, target, label) {
  if (report.candidate_sha !== candidate.candidate_sha) {
    fail(`ReleaseHardening ${label} report candidate is invalid`);
  }
  if (
    (report.channel !== undefined && report.channel !== candidate.channel) ||
    (report.version !== undefined && report.version !== candidate.version)
  ) {
    fail(`ReleaseHardening ${label} report release identity is invalid`);
  }
  const reportTarget = report.runtime_target ?? report.target;
  if (reportTarget !== undefined && reportTarget !== target) {
    fail(`ReleaseHardening ${label} report runtime target is invalid`);
  }
  if (label === "lifecycle" && report.mode !== "protected_candidate_simulation") {
    fail("ReleaseHardening trusted lifecycle report must describe protected candidate bytes");
  }
  return report;
}

function assertPerformanceTarget(report, target) {
  const expectedHost = {
    "darwin-arm64": ["darwin", "arm64"],
    "darwin-x64": ["darwin", "x64"],
    "win32-x64": ["win32", "x64"],
  }[target];
  const ffmpeg = report.subjects.find(({ id }) => id === "ffmpeg_path");
  if (
    expectedHost === undefined ||
    canonicalJson(report.identities?.legacy_baseline) !==
      canonicalJson(legacyPerformanceBaseline) ||
    report.host.os_platform !== expectedHost[0] ||
    report.host.architecture !== expectedHost[1] ||
    ffmpeg?.shared_runtime?.target !== target
  ) {
    fail("ReleaseHardening performance report runtime target is invalid");
  }
  return report;
}

async function parseTrustedReports(paths, candidate, target) {
  if (target === "linux-x64") {
    exactKeys(paths, ["native_smoke_path"], "Linux target report paths");
    const bytes = await readRegularFile(paths.native_smoke_path, "native smoke report");
    const report = parseCanonicalJson(
      bytes.toString("utf8"),
      parseNativeFsGuardSmokeResult,
      "native smoke report",
    );
    if (report.target !== target) {
      fail("ReleaseHardening native smoke report runtime target is invalid");
    }
    return Object.freeze({ native_smoke_sha256: sha256(bytes) });
  }
  exactKeys(paths, [
    "lifecycle_path",
    "performance_path",
    "stability_path",
    "startup_path",
    "update_path",
  ], "target report paths");
  const definitions = [
    ["lifecycle", paths.lifecycle_path, parseLifecycleReport],
    ["performance", paths.performance_path, parsePerformanceReport],
    ["stability", paths.stability_path, createLongRunReport],
    ["startup", paths.startup_path, createStartupReport],
    ["update", paths.update_path, parseUpdateFixtureReport],
  ];
  const results = await Promise.all(definitions.map(async ([label, path, parser]) => {
    const bytes = await readRegularFile(path, `${label} report`);
    const report = parseCanonicalJson(
      bytes.toString("utf8"),
      parser,
      `${label} report`,
    );
    assertReportIdentity(report, candidate, target, label);
    if (label === "performance") assertPerformanceTarget(report, target);
    return [label, sha256(bytes)];
  }));
  const digests = Object.fromEntries(results);
  return Object.freeze({
    lifecycle_sha256: digests.lifecycle,
    performance_sha256: digests.performance,
    stability_sha256: digests.stability,
    startup_sha256: digests.startup,
    update_sha256: digests.update,
  });
}

export function createReleaseHardeningTrustedTargetRecord(input) {
  const candidate = releaseCandidateManifestV1Schema.parse(input.candidate_manifest);
  const artifact = releaseArtifactManifestV1Schema.parse(input.artifact_manifest);
  if (!RELEASE_HARDENING_TRUSTED_TARGETS.includes(artifact.runtime_target)) {
    fail("ReleaseHardening trusted runtime target is invalid");
  }
  assertTargetIdentity(candidate, artifact);
  const artifactManifestSha256 = canonicalFileSha256(artifact);
  const nativeFsGuard = parseNativeFsGuardEvidence(
    input.native_fs_guard,
    artifact.runtime_target,
  );
  const targetVerificationSha256 = digest(
    input.target_verification_sha256,
    "target verification",
  );
  const attestationSubjects = parseAttestationSubjects(input.attestation_subjects);
  if (
    canonicalJson(attestationSubjects) !==
      canonicalJson(expectedAttestationSubjects(
        artifact,
        artifactManifestSha256,
        nativeFsGuard,
        targetVerificationSha256,
      ))
  ) {
    fail("ReleaseHardening attestation subjects do not cover the verified artifacts and manifest");
  }
  const record = Object.freeze({
    artifact_manifest: artifact,
    artifact_manifest_sha256: artifactManifestSha256,
    attestation_subjects: attestationSubjects,
    candidate_sha: candidate.candidate_sha,
    channel: candidate.channel,
    created_at: timestamp(input.created_at, "trusted target"),
    github: parseReleaseHardeningGitHubEvidence(
      input.github,
      "package-target",
      candidate.candidate_sha,
    ),
    notarization: parseNotarization(input.notarization, artifact.runtime_target),
    native_fs_guard: nativeFsGuard,
    release_identity_sha256: releaseCandidateIdentity(candidate),
    reports: parseReports(input.reports, artifact.runtime_target),
    runtime_target: artifact.runtime_target,
    schema_version: 1,
    status: "PASS",
    target_verification_sha256: targetVerificationSha256,
    version: candidate.version,
  });
  for (const artifactRecord of artifact.artifacts) {
    assertReleaseObservationSafe({
      public_signature_identity: artifactRecord.signature.identity,
    });
  }
  const {
    artifact_manifest: _artifactManifest,
    attestation_subjects: _attestationSubjects,
    ...safeObservation
  } = record;
  assertReleaseObservationSafe(safeObservation);
  return record;
}

export async function createReleaseHardeningTargetEvidenceBundle(input) {
  exactKeys(input, [
    "artifact_paths",
    "candidate_manifest",
    "created_at",
    "github",
    "inventory_sha256",
    "native_fs_guard",
    "notarization",
    "output_root",
    "release_root",
    "report_paths",
    "runtime_target",
    "signatures",
    "target_verification_sha256",
    "update_metadata_paths",
  ], "target evidence bundle input");
  const outputRoot = resolve(input.output_root);
  await mkdir(outputRoot, { recursive: true, mode: 0o700 });
  const artifactManifest = await createReleaseArtifactManifest({
    artifactPaths: input.artifact_paths,
    candidateManifest: input.candidate_manifest,
    inventorySha256: input.inventory_sha256,
    releaseRoot: input.release_root,
    runtimeTarget: input.runtime_target,
    signatures: input.signatures,
    updateMetadataPaths: input.update_metadata_paths,
  });
  const artifactManifestSha256 = canonicalFileSha256(artifactManifest);
  const reports = await parseTrustedReports(
    input.report_paths,
    input.candidate_manifest,
    input.runtime_target,
  );
  const record = createReleaseHardeningTrustedTargetRecord({
    artifact_manifest: artifactManifest,
    attestation_subjects: expectedAttestationSubjects(
      artifactManifest,
      artifactManifestSha256,
      input.native_fs_guard,
      input.target_verification_sha256,
    ),
    candidate_manifest: input.candidate_manifest,
    created_at: input.created_at,
    github: input.github,
    notarization: input.notarization,
    native_fs_guard: input.native_fs_guard,
    reports,
    target_verification_sha256: input.target_verification_sha256,
  });
  await writeReleaseArtifactManifest(
    join(outputRoot, "artifact-manifest.json"),
    artifactManifest,
  );
  await writeReleaseHardeningTrustedTargetRecord(join(outputRoot, "target.json"), record);
  return Object.freeze({ artifact_manifest: artifactManifest, record });
}

export function validateReleaseHardeningTrustedTargetRecord(value, options) {
  exactKeys(value, [
    "artifact_manifest",
    "artifact_manifest_sha256",
    "attestation_subjects",
    "candidate_sha",
    "channel",
    "created_at",
    "github",
    "notarization",
    "native_fs_guard",
    "release_identity_sha256",
    "reports",
    "runtime_target",
    "schema_version",
    "status",
    "target_verification_sha256",
    "version",
  ], "trusted target record");
  if (value.schema_version !== 1 || value.status !== "PASS") {
    fail("ReleaseHardening trusted target status is invalid");
  }
  const candidate = releaseCandidateManifestV1Schema.parse(options.candidate_manifest);
  if (
    value.candidate_sha !== candidate.candidate_sha ||
    value.channel !== candidate.channel ||
    value.version !== candidate.version ||
    value.release_identity_sha256 !== releaseCandidateIdentity(candidate)
  ) {
    fail("ReleaseHardening trusted target candidate identity is invalid");
  }
  const expected = createReleaseHardeningTrustedTargetRecord({
    artifact_manifest: value.artifact_manifest,
    attestation_subjects: value.attestation_subjects,
    candidate_manifest: candidate,
    created_at: value.created_at,
    github: value.github,
    notarization: value.notarization,
    native_fs_guard: value.native_fs_guard,
    reports: value.reports,
    target_verification_sha256: value.target_verification_sha256,
  });
  if (value.artifact_manifest_sha256 !== expected.artifact_manifest_sha256) {
    fail("ReleaseHardening artifact manifest digest is invalid");
  }
  if (canonicalJson(value) !== canonicalJson(expected)) {
    fail("ReleaseHardening trusted target record is invalid or contradictory");
  }
  assertFresh(value.created_at, options.now ?? new Date());
  return expected;
}

export function validateReleaseHardeningTrustedTargetSet(values, options) {
  if (!Array.isArray(values) || values.length !== RELEASE_HARDENING_TRUSTED_TARGETS.length) {
    fail("ReleaseHardening trusted target set must contain exactly four complete records");
  }
  const records = values.map((value) =>
    validateReleaseHardeningTrustedTargetRecord(value, options)
  );
  if (
    canonicalJson(records.map(({ runtime_target }) => runtime_target)) !==
      canonicalJson(RELEASE_HARDENING_TRUSTED_TARGETS)
  ) {
    fail("ReleaseHardening trusted target set is incomplete, duplicated, or reordered");
  }
  return Object.freeze(records);
}

export function verifyReleaseHardeningPublicationArtifacts(recordsValue, filesValue) {
  if (!Array.isArray(recordsValue) || recordsValue.length !== RELEASE_HARDENING_TRUSTED_TARGETS.length) {
    fail("ReleaseHardening publication target records are incomplete");
  }
  const targets = recordsValue.map(({ runtime_target }) => runtime_target);
  if (canonicalJson(targets) !== canonicalJson(RELEASE_HARDENING_TRUSTED_TARGETS)) {
    fail("ReleaseHardening publication target records are incomplete");
  }
  const expected = new Map();
  for (const record of recordsValue) {
    for (const artifact of record.artifact_manifest?.artifacts ?? []) {
      expected.set(`${record.runtime_target}\0${artifact.path}`, {
        bytes: artifact.bytes,
        sha256: artifact.sha256,
      });
    }
  }
  if (!Array.isArray(filesValue) || filesValue.length !== expected.size) {
    fail("ReleaseHardening publication artifacts are incomplete or unexpected");
  }
  const observed = new Set();
  for (const file of filesValue) {
    exactKeys(file, ["bytes", "path", "runtime_target"], "publication artifact");
    const key = `${file.runtime_target}\0${file.path}`;
    const expectedArtifact = expected.get(key);
    if (expectedArtifact === undefined || observed.has(key)) {
      fail("ReleaseHardening publication artifacts are incomplete or unexpected");
    }
    const bytes = file.bytes instanceof Uint8Array
      ? file.bytes
      : fail("ReleaseHardening publication artifact bytes are invalid");
    if (
      bytes.byteLength !== expectedArtifact.bytes ||
      sha256(bytes) !== expectedArtifact.sha256
    ) {
      fail("ReleaseHardening publication artifact digest differs from verified bytes");
    }
    observed.add(key);
  }
  return Object.freeze({ artifacts: observed.size, targets: RELEASE_HARDENING_TRUSTED_TARGETS });
}

export async function writeReleaseHardeningTrustedTargetRecord(path, record) {
  await writeCanonicalJsonAtomic(path, record, {
    prefix: ".onepix-release-hardening-trusted-target-",
  });
}

export function formatReleaseHardeningAttestationChecksums(subjectsValue) {
  const subjects = parseAttestationSubjects(subjectsValue);
  return subjects.map(({ name, sha256: subjectDigest }) =>
    `${subjectDigest} *${name}\n`
  ).join("");
}

export async function writeReleaseHardeningAttestationChecksums(path, subjectsValue) {
  if (typeof path !== "string" || path.length === 0 || path.includes("\0")) {
    fail("ReleaseHardening attestation checksum output path is invalid");
  }
  const parent = dirname(path);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const temporary = join(parent, `.onepix-release-hardening-attestation-${randomUUID()}`);
  try {
    await writeFile(temporary, formatReleaseHardeningAttestationChecksums(subjectsValue), {
      flag: "wx",
      mode: 0o600,
    });
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch((error) => {
      if (error?.code !== "ENOENT") throw error;
    });
  }
}

function parseCanonicalJson(source, parser, label) {
  let value;
  try {
    value = JSON.parse(source);
  } catch {
    fail(`ReleaseHardening ${label} JSON is invalid`);
  }
  const parsed = parser(value);
  if (source !== `${canonicalJson(parsed)}\n`) {
    fail(`ReleaseHardening ${label} is not canonical JSON`);
  }
  return parsed;
}

async function readRegularFile(path, label) {
  if (typeof path !== "string" || path.length === 0 || path.includes("\0")) {
    fail(`ReleaseHardening ${label} path is invalid`);
  }
  const metadata = await lstat(path);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    fail(`ReleaseHardening ${label} must be a regular file`);
  }
  const bytes = await readFile(path);
  if (bytes.byteLength !== metadata.size) {
    fail(`ReleaseHardening ${label} changed while it was read`);
  }
  return bytes;
}

export async function verifyReleaseHardeningPublicationRequest(value, options = {}) {
  exactKeys(value, [
    "candidate_manifest_path",
    "files",
    "record_paths",
  ], "publication verification request");
  if (
    !Array.isArray(value.record_paths) ||
    value.record_paths.length !== RELEASE_HARDENING_TRUSTED_TARGETS.length ||
    !Array.isArray(value.files)
  ) {
    fail("ReleaseHardening publication verification request is incomplete");
  }
  const [candidateBytes, ...recordBytes] = await Promise.all([
    readRegularFile(value.candidate_manifest_path, "release candidate manifest"),
    ...value.record_paths.map((path) =>
      readRegularFile(path, "trusted target record")
    ),
  ]);
  const candidate = parseCanonicalJson(
    candidateBytes.toString("utf8"),
    (candidateValue) => releaseCandidateManifestV1Schema.parse(candidateValue),
    "release candidate manifest",
  );
  const recordValues = recordBytes.map((bytes) => JSON.parse(bytes.toString("utf8")));
  const records = validateReleaseHardeningTrustedTargetSet(recordValues, {
    candidate_manifest: candidate,
    now: options.now,
  });
  for (const [index, bytes] of recordBytes.entries()) {
    if (bytes.toString("utf8") !== `${canonicalJson(records[index])}\n`) {
      fail("ReleaseHardening trusted target record is not canonical JSON");
    }
  }
  const files = await Promise.all(value.files.map(async (file) => {
    exactKeys(
      file,
      ["path", "runtime_target", "source_path"],
      "publication file request",
    );
    if (
      typeof file.path !== "string" ||
      !RELEASE_HARDENING_TRUSTED_TARGETS.includes(file.runtime_target)
    ) {
      fail("ReleaseHardening publication file request is invalid");
    }
    return {
      bytes: await readRegularFile(file.source_path, "publication artifact"),
      path: file.path,
      runtime_target: file.runtime_target,
    };
  }));
  return verifyReleaseHardeningPublicationArtifacts(records, files);
}

export async function createReleaseHardeningTargetEvidenceBundleFromRequest(value) {
  exactKeys(value, [
    "artifact_paths",
    "candidate_manifest_path",
    "created_at",
    "github",
    "inventory_path",
    "output_root",
    "release_root",
    "report_paths",
    "runtime_target",
    "update_metadata_paths",
    "verification_path",
  ], "target evidence collection request");
  const [candidateBytes, inventoryBytes, verificationBytes] = await Promise.all([
    readRegularFile(value.candidate_manifest_path, "release candidate manifest"),
    readRegularFile(value.inventory_path, "release inventory"),
    readRegularFile(value.verification_path, "release target verification"),
  ]);
  const candidate = parseCanonicalJson(
    candidateBytes.toString("utf8"),
    (candidateValue) => releaseCandidateManifestV1Schema.parse(candidateValue),
    "release candidate manifest",
  );
  let verificationValue;
  try {
    verificationValue = JSON.parse(verificationBytes.toString("utf8"));
  } catch {
    fail("ReleaseHardening release target verification JSON is invalid");
  }
  const verification = await validateReleaseTargetVerification(verificationValue, {
    releaseRoot: value.release_root,
  });
  if (
    verificationBytes.toString("utf8") !== `${canonicalJson(verification)}\n` ||
    verification.target !== value.runtime_target
  ) {
    fail("ReleaseHardening release target verification is not canonical or target-bound");
  }
  return createReleaseHardeningTargetEvidenceBundle({
    artifact_paths: value.artifact_paths,
    candidate_manifest: candidate,
    created_at: value.created_at,
    github: value.github,
    inventory_sha256: sha256(inventoryBytes),
    notarization: verification.notarization,
    native_fs_guard: verification.native_fs_guard,
    output_root: value.output_root,
    release_root: value.release_root,
    report_paths: value.report_paths,
    runtime_target: value.runtime_target,
    signatures: verification.signatures,
    target_verification_sha256: sha256(verificationBytes),
    update_metadata_paths: value.update_metadata_paths,
  });
}

export async function runReleaseHardeningTrustedEvidenceCli(args) {
  const values = args.filter((value) => value !== "--");
  if (values.length === 2 && values[0] === "collect-target") {
    const request = JSON.parse(
      (await readRegularFile(values[1], "target evidence request")).toString("utf8"),
    );
    const result = await createReleaseHardeningTargetEvidenceBundleFromRequest(request);
    process.stdout.write(
      `RELEASE_HARDENING_TARGET_EVIDENCE_PASS target=${result.record.runtime_target} artifacts=${result.artifact_manifest.artifacts.length}\n`,
    );
    return;
  }
  if (values.length === 2 && values[0] === "verify-publication") {
    const request = JSON.parse(await readFile(values[1], "utf8"));
    const result = await verifyReleaseHardeningPublicationRequest(request);
    process.stdout.write(
      `RELEASE_HARDENING_PUBLICATION_BYTES_VALID artifacts=${result.artifacts} targets=${result.targets.length}\n`,
    );
    return;
  }
  if (values.length === 4 && values[0] === "write-checksums") {
    const [candidateBytes, recordBytes] = await Promise.all([
      readRegularFile(values[1], "release candidate manifest"),
      readRegularFile(values[2], "trusted target record"),
    ]);
    const candidate = parseCanonicalJson(
      candidateBytes.toString("utf8"),
      (value) => releaseCandidateManifestV1Schema.parse(value),
      "release candidate manifest",
    );
    const record = parseCanonicalJson(
      recordBytes.toString("utf8"),
      (value) => validateReleaseHardeningTrustedTargetRecord(value, {
        candidate_manifest: candidate,
      }),
      "trusted target record",
    );
    await writeReleaseHardeningAttestationChecksums(values[3], record.attestation_subjects);
    process.stdout.write(
      `RELEASE_HARDENING_ATTESTATION_CHECKSUMS_PASS target=${record.runtime_target} subjects=${record.attestation_subjects.length}\n`,
    );
    return;
  }
  if (values.length !== 3 || values[0] !== "verify-record") {
    fail(
      "Usage: trusted-evidence.mjs collect-target <request.json> | verify-record <candidate.json> <record.json> | verify-publication <request.json> | write-checksums <candidate.json> <record.json> <output>",
    );
  }
  const [candidateSource, recordSource] = await Promise.all([
    readFile(values[1], "utf8"),
    readFile(values[2], "utf8"),
  ]);
  const candidate = parseCanonicalJson(
    candidateSource,
    (value) => releaseCandidateManifestV1Schema.parse(value),
    "release candidate manifest",
  );
  const record = parseCanonicalJson(
    recordSource,
    (value) => validateReleaseHardeningTrustedTargetRecord(value, {
      candidate_manifest: candidate,
    }),
    "trusted target record",
  );
  process.stdout.write(`RELEASE_HARDENING_TRUSTED_RECORD_VALID target=${record.runtime_target}\n`);
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  runReleaseHardeningTrustedEvidenceCli(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
