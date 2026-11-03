import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { nativeFsGuardRepositoryRoot } from "./manifest.mjs";
import { formatNativeFsGuardProcessDiagnostic, runOwnedNativeFsGuardProcess, verifyNativeFsGuardBundle } from "./verify.mjs";
import { writeCanonicalJsonAtomic } from "../release/canonical-json.mjs";

const maximumOutputBytes = 1024 * 1024;

function fail(message) {
  throw new TypeError(`Native filesystem guard smoke ${message}`);
}

export function parseNativeFsGuardSmokeResult(value) {
  if (
    value === null || typeof value !== "object" || Array.isArray(value) ||
    Object.keys(value).sort().join("\n") !== [
      "artifacts",
      "no_overwrite",
      "schema_version",
      "target",
    ].join("\n") ||
    value.artifacts !== 2 || value.no_overwrite !== true || value.schema_version !== 1 ||
    !["darwin-arm64", "darwin-x64", "linux-x64", "win32-x64"].includes(value.target)
  ) {
    fail("result is invalid");
  }
  return Object.freeze({ ...value });
}

function artifact(index, relativePath, bytes) {
  return {
    byte_count: bytes.byteLength,
    index,
    relative_path: relativePath,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

function manifestSha256(artifacts) {
  const hash = createHash("sha256");
  for (const entry of artifacts) {
    const index = Buffer.allocUnsafe(4);
    index.writeUInt32BE(entry.index);
    const path = Buffer.from(entry.relative_path, "utf8");
    const pathLength = Buffer.allocUnsafe(8);
    pathLength.writeBigUInt64BE(BigInt(path.byteLength));
    const byteCount = Buffer.allocUnsafe(8);
    byteCount.writeBigUInt64BE(BigInt(entry.byte_count));
    hash.update(index);
    hash.update(pathLength);
    hash.update(path);
    hash.update(byteCount);
    hash.update(entry.sha256, "ascii");
  }
  return hash.digest("hex");
}

function publicationFrames(artifacts, bytes, attempt, slot) {
  const frames = [
    { frame_sequence: 0, protocol_version: "2.0", type: "hello" },
    {
      attempt_id: attempt,
      expected_revision: 1,
      frame_sequence: 1,
      manifest_sha256: manifestSha256(artifacts),
      output_owner_task_id: "native-smoke-owner",
      project_id: "onepix-native-smoke",
      slot,
      task_id: "native-smoke-task",
      type: "publish",
    },
    { artifacts, frame_sequence: 2, type: "manifest" },
  ];
  let sequence = 3;
  for (let index = 0; index < artifacts.length; index += 1) {
    frames.push({
      base64: bytes[index].toString("base64"),
      chunk_sequence: 0,
      frame_sequence: sequence++,
      index,
      type: "chunk",
    });
  }
  frames.push({ frame_sequence: sequence, type: "commit" });
  return `${frames.map((frame) => JSON.stringify(frame)).join("\n")}\n`;
}

function runPublication(binaryPath, target, leaseRoot, projectRoot, input) {
  const windows = target === "win32-x64";
  const args = ["publish", "--lease-root", leaseRoot, "--project-root", projectRoot];
  if (windows) {
    args.push(
      "--control-input-handle", "stdio-input",
      "--control-output-handle", "stdio-output",
    );
  }
  return runOwnedNativeFsGuardProcess({
    args,
    command: binaryPath,
    input,
    maximumOutputBytes,
    options: {
      detached: false,
      env: { LANG: "C.UTF-8", LC_ALL: "C.UTF-8" },
      shell: false,
      stdio: windows ? ["overlapped", "overlapped", "pipe"] : ["pipe", "pipe", "pipe"],
      windowsHide: true,
    },
    timeoutMs: 10_000,
  });
}

export async function smokeNativeFsGuard(input) {
  const repositoryRoot = resolve(input.repositoryRoot ?? nativeFsGuardRepositoryRoot());
  const verified = await verifyNativeFsGuardBundle({
    repositoryRoot,
    target: input.target,
  });
  const temporaryRoot = join(repositoryRoot, ".cache");
  await mkdir(temporaryRoot, { recursive: true, mode: 0o700 });
  const root = await mkdtemp(join(temporaryRoot, "onepix-native-smoke-"));
  const leaseRoot = join(root, "leases");
  const projectRoot = join(root, "project");
  try {
    await Promise.all([
      mkdir(leaseRoot, { recursive: true }),
      mkdir(projectRoot, { recursive: true }),
    ]);
    const firstBytes = [Buffer.from("alpha\n"), Buffer.from("beta\n")];
    const firstArtifacts = [
      artifact(0, "first.txt", firstBytes[0]),
      artifact(1, "nested/second.txt", firstBytes[1]),
    ];
    const first = await runPublication(
      verified.binaryPath,
      input.target,
      leaseRoot,
      projectRoot,
      publicationFrames(firstArtifacts, firstBytes, "smoke-attempt-one", 0),
    );
    if (first.code !== 0 || first.signal !== null || first.stderr.length !== 0 ||
        !first.stdout.includes('"type":"committed"')) {
      fail(`two-file publication failed: ${formatNativeFsGuardProcessDiagnostic(first)}`);
    }
    const finalRoot = join(projectRoot, "onepix-output", "native-smoke-owner", "media", "native-smoke-task");
    const before = await Promise.all([
      readFile(join(finalRoot, "first.txt")),
      readFile(join(finalRoot, "nested/second.txt")),
    ]);
    if (!before[0].equals(firstBytes[0]) || !before[1].equals(firstBytes[1])) {
      fail(`published bytes changed: ${formatNativeFsGuardProcessDiagnostic(first)}`);
    }
    const replacementBytes = [Buffer.from("replacement\n")];
    const replacementArtifacts = [artifact(0, "first.txt", replacementBytes[0])];
    const conflict = await runPublication(
      verified.binaryPath,
      input.target,
      leaseRoot,
      projectRoot,
      publicationFrames(replacementArtifacts, replacementBytes, "smoke-attempt-two", 1),
    );
    if (conflict.code === 0 || !conflict.stdout.includes('"code":"TARGET_EXISTS"')) {
      fail(`existing-target attempt did not fail closed: ${formatNativeFsGuardProcessDiagnostic(conflict)}`);
    }
    const after = await Promise.all([
      readFile(join(finalRoot, "first.txt")),
      readFile(join(finalRoot, "nested/second.txt")),
    ]);
    if (!after[0].equals(before[0]) || !after[1].equals(before[1])) {
      fail(`existing target was overwritten: ${formatNativeFsGuardProcessDiagnostic(conflict)}`);
    }
    return parseNativeFsGuardSmokeResult({
      artifacts: 2,
      no_overwrite: true,
      schema_version: 1,
      target: input.target,
    });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

function parseCli(args) {
  const values = args.filter((value) => value !== "--");
  if ((values.length !== 2 && values.length !== 4) || values[0] !== "--target" ||
      (values.length === 4 && values[2] !== "--output")) {
    fail("usage: smoke.mjs --target <runtime-target> [--output <evidence-path>]");
  }
  return { outputPath: values[3], target: values[1] };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const command = parseCli(process.argv.slice(2));
  smokeNativeFsGuard({ target: command.target }).then(async (result) => {
    if (command.outputPath !== undefined) {
      await mkdir(dirname(command.outputPath), { recursive: true, mode: 0o700 });
      await writeCanonicalJsonAtomic(command.outputPath, result, {
        prefix: ".onepix-native-smoke-",
      });
    }
    process.stdout.write(
      `NATIVE_FS_GUARD_SMOKE_PASS target=${result.target} artifacts=${result.artifacts} no_overwrite=1\n`,
    );
  }).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
