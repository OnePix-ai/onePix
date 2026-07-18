import {
  spawn as nodeSpawn,
  type ChildProcess,
  type ChildProcessByStdio,
} from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, open, realpath, rename } from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  sep,
} from "node:path";
import type { Readable } from "node:stream";

import type {
  M3Diagnostic,
  M3DiagnosticCode,
} from "../contracts/diagnostic.js";
import { redactMediaText } from "./redaction.js";
import type { VerifiedFfmpegRuntime } from "./runtime-verifier.js";

const gracefulTerminationMs = 1_500;
const forcedTerminationMs = 5_000;
const maxLogBytes = 256 * 1_024;
const maxArgumentBytes = 4_096;
const maxArgvItems = 256;
const maxCandidatePaths = 64;
const maxUserTextItems = 64;
const textEncoder = new TextEncoder();

export type MediaProcessExecutable = "ffmpeg" | "ffprobe";

export const mediaCandidateQuarantinePolicy = Object.freeze({
  markerName: ".onepix-candidate-quarantine.json",
  prefix: ".onepix-candidate-cleanup-",
  version: 1 as const,
});

export interface MediaProcessSupervisorOptions {
  readonly runtime: VerifiedFfmpegRuntime;
  readonly workspaceRoot: string;
}

export interface MediaProcessSpawnOptions {
  readonly cwd: string;
  readonly detached: boolean;
  readonly env: Readonly<Record<string, string>>;
  readonly shell: false;
  readonly stdio: readonly ["ignore", "pipe", "pipe"];
  readonly windowsHide: true;
}

export type MediaProcessSpawn = (
  executable: string,
  argv: readonly string[],
  options: MediaProcessSpawnOptions,
) => SupervisedChild;

export interface MediaProcessSupervisorDependencies {
  readonly persistCandidateRoot?: MediaProcessPersistCandidateRoot;
  readonly persistQuarantineRename?: MediaProcessPersistQuarantineRename;
  readonly renameCandidateRoot?: MediaProcessRenameCandidateRoot;
  readonly spawn?: MediaProcessSpawn;
  readonly terminateProcessTree?: MediaProcessTerminateTree;
}

export type MediaProcessPersistCandidateRoot = (
  candidateRoot: string,
) => Promise<void>;

export type MediaProcessPersistQuarantineRename = (
  workspaceRoot: string,
  quarantinePath: string,
) => Promise<void>;

export type MediaProcessRenameCandidateRoot = (
  source: string,
  destination: string,
) => Promise<void>;

export type MediaProcessTerminateTree = (
  child: ChildProcess,
) => Promise<void>;

export interface MediaProcessRunRequest {
  readonly argv: readonly string[];
  readonly candidatePaths?: readonly string[];
  readonly candidateRoot?: string;
  readonly correlationId: string;
  readonly cwd: string;
  readonly executable: MediaProcessExecutable;
  readonly logBudgetBytes: number;
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
  readonly userText?: readonly string[];
}

export interface MediaProcessSuccess {
  readonly exitCode: 0;
  readonly ok: true;
  readonly stderr: string;
  readonly stdout: string;
}

export interface MediaProcessFailure {
  readonly diagnostic: M3Diagnostic;
  readonly ok: false;
}

export type MediaProcessResult = MediaProcessFailure | MediaProcessSuccess;

interface OwnedMediaProcessRequest {
  readonly argv: readonly string[];
  readonly candidatePaths: readonly string[];
  readonly candidateRoot: string | null;
  readonly correlationId: string;
  readonly cwd: string;
  readonly executable: MediaProcessExecutable;
  readonly logBudgetBytes: number;
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
  readonly userText: readonly string[];
}

interface ValidatedCandidates {
  readonly paths: readonly string[];
  readonly root: ValidatedCandidateRoot | null;
}

interface ValidatedCandidateRoot {
  readonly canonicalPath: string;
}

interface ProcessExit {
  readonly exitCode?: number;
  readonly kind: "exit";
  readonly spawnError: boolean;
}

interface ProcessInterruption {
  readonly kind: "interruption";
  readonly reason: "cancelled" | "timeout";
}

interface InterruptionRace {
  dispose(): void;
  readonly promise: Promise<ProcessInterruption>;
}

export type SupervisedChild = ChildProcessByStdio<null, Readable, Readable>;

export class MediaProcessSupervisor {
  readonly #ffmpegPath: string;
  readonly #ffprobePath: string;
  readonly #persistCandidateRoot: MediaProcessPersistCandidateRoot;
  readonly #persistQuarantineRename: MediaProcessPersistQuarantineRename;
  readonly #renameCandidateRoot: MediaProcessRenameCandidateRoot;
  readonly #spawn: MediaProcessSpawn;
  readonly #terminateProcessTree: MediaProcessTerminateTree;
  readonly #workspaceRoot: string;

  constructor(
    options: MediaProcessSupervisorOptions,
    dependencies: MediaProcessSupervisorDependencies = {},
  ) {
    if (!isAbsolute(options.workspaceRoot)) {
      throw new Error("Media task workspace must be absolute");
    }
    if (
      !isAbsolute(options.runtime.ffmpegPath) ||
      !isAbsolute(options.runtime.ffprobePath)
    ) {
      throw new Error("Verified media runtime paths must be absolute");
    }
    this.#ffmpegPath = options.runtime.ffmpegPath;
    this.#ffprobePath = options.runtime.ffprobePath;
    this.#persistCandidateRoot =
      dependencies.persistCandidateRoot ?? persistCandidateRoot;
    this.#persistQuarantineRename =
      dependencies.persistQuarantineRename ?? persistQuarantineRename;
    this.#renameCandidateRoot =
      dependencies.renameCandidateRoot ?? rename;
    this.#spawn = dependencies.spawn ?? defaultMediaProcessSpawn;
    this.#terminateProcessTree =
      dependencies.terminateProcessTree ?? terminateProcessTree;
    this.#workspaceRoot = options.workspaceRoot;
  }

  async run(request: MediaProcessRunRequest): Promise<MediaProcessResult> {
    const ownedRequest = ownRequest(request);
    const workspaceRoot = await validateWorkspaceRoot(this.#workspaceRoot);
    const cwd = await validateOwnedDirectory(
      ownedRequest.cwd,
      workspaceRoot,
      false,
      "CWD",
    );
    const temporaryRoot = await validateOwnedDirectory(
      join(this.#workspaceRoot, ".tmp"),
      workspaceRoot,
      true,
      "temporary directory",
    );
    const candidates = await validateCandidates(
      ownedRequest.candidatePaths,
      ownedRequest.candidateRoot,
      workspaceRoot,
      [cwd, temporaryRoot],
      this.#persistCandidateRoot,
    );
    if (ownedRequest.signal.aborted) {
      if (
        !(await cleanupCandidates(
          candidates,
          workspaceRoot,
          this.#renameCandidateRoot,
          this.#persistQuarantineRename,
        ))
      ) {
        return candidateCleanupFailure(ownedRequest.correlationId);
      }
      return interruptionFailure(
        ownedRequest.correlationId,
        "cancelled",
      );
    }

    const executable =
      ownedRequest.executable === "ffmpeg"
        ? this.#ffmpegPath
        : this.#ffprobePath;
    const redactionRoots = Object.freeze([
      this.#workspaceRoot,
      workspaceRoot,
      temporaryRoot,
      this.#ffmpegPath,
      this.#ffprobePath,
      dirname(this.#ffmpegPath),
      dirname(this.#ffprobePath),
    ]);

    let child: SupervisedChild;
    try {
      child = this.#spawn(executable, ownedRequest.argv, Object.freeze({
        cwd,
        detached: process.platform !== "win32",
        env: controlledEnvironment(temporaryRoot),
        shell: false,
        stdio: Object.freeze(["ignore", "pipe", "pipe"] as const),
        windowsHide: true,
      }));
    } catch {
      if (
        !(await cleanupCandidates(
          candidates,
          workspaceRoot,
          this.#renameCandidateRoot,
          this.#persistQuarantineRename,
        ))
      ) {
        return candidateCleanupFailure(ownedRequest.correlationId);
      }
      return diagnosticFailure(
        ownedRequest.correlationId,
        "MEDIA_PROCESS_FAILED",
        "Media process could not start",
      );
    }

    return superviseChild(
      child,
      ownedRequest,
      candidates,
      workspaceRoot,
      redactionRoots,
      this.#renameCandidateRoot,
      this.#persistQuarantineRename,
      this.#terminateProcessTree,
    );
  }
}

export async function terminateProcessTree(child: ChildProcess): Promise<void> {
  if (child.pid === undefined) {
    return;
  }
  if (process.platform === "win32") {
    await terminateWindowsProcessTree(child.pid);
    if ((await waitForChildClose(child, forcedTerminationMs)) === undefined) {
      throw new Error("Owned Windows media process did not report exit");
    }
    return;
  }

  const pid = child.pid;
  signalPosixProcessGroup(child, pid, "SIGTERM");
  if (await waitForPosixProcessTreeExit(child, pid, gracefulTerminationMs)) {
    return;
  }
  signalPosixProcessGroup(child, pid, "SIGKILL");
  if (!(await waitForPosixProcessTreeExit(child, pid, forcedTerminationMs))) {
    throw new Error("Owned media process tree did not exit");
  }
}

export function createWindowsProcessTreeTerminationScript(
  rootPid: number,
): string {
  if (!Number.isSafeInteger(rootPid) || rootPid <= 0) {
    throw new Error("Invalid Windows process-tree root PID");
  }
  return `
$ErrorActionPreference = 'Stop'
$owned = [System.Collections.Generic.Dictionary[uint32,string]]::new()

function Get-ProcessIdentity($candidate) {
  return [string]$candidate.CreationDate
}

function New-ProcessIndex($processes) {
  $index = @{}
  foreach ($candidate in $processes) {
    $index[[uint32]$candidate.ProcessId] = $candidate
  }
  return $index
}

function Test-OwnedProcess($candidate, $owned) {
  $processId = [uint32]$candidate.ProcessId
  return (
    $owned.ContainsKey($processId) -and
    $owned[$processId] -eq (Get-ProcessIdentity $candidate)
  )
}

function Expand-OwnedProcesses($processes, $owned) {
  do {
    $changed = $false
    $processIndex = New-ProcessIndex $processes
    foreach ($candidate in $processes) {
      $parentId = [uint32]$candidate.ParentProcessId
      if (!$owned.ContainsKey($parentId)) { continue }
      $parent = $processIndex[$parentId]
      if ($null -eq $parent -or !(Test-OwnedProcess $parent $owned)) { continue }
      $processId = [uint32]$candidate.ProcessId
      $identity = Get-ProcessIdentity $candidate
      if ([string]::IsNullOrEmpty($identity)) { continue }
      if ($owned.ContainsKey($processId)) {
        if ($owned[$processId] -ne $identity) { continue }
      } else {
        $owned.Add($processId, $identity)
        $changed = $true
      }
    }
  } while ($changed)
}

$initialProcesses = @(Get-CimInstance Win32_Process)
$initialIndex = New-ProcessIndex $initialProcesses
$root = $initialIndex[[uint32]${rootPid}]
if ($null -eq $root) { exit 1 }
$rootIdentity = Get-ProcessIdentity $root
if ([string]::IsNullOrEmpty($rootIdentity)) { exit 1 }
$owned.Add([uint32]${rootPid}, $rootIdentity)
Expand-OwnedProcesses $initialProcesses $owned
foreach ($target in @($initialProcesses | Where-Object { Test-OwnedProcess $_ $owned })) {
  Stop-Process -Id $target.ProcessId -ErrorAction SilentlyContinue
}
Start-Sleep -Milliseconds ${gracefulTerminationMs}

for ($round = 0; $round -lt 8; $round++) {
  $processes = @(Get-CimInstance Win32_Process)
  Expand-OwnedProcesses $processes $owned
  foreach ($target in @($processes | Where-Object { Test-OwnedProcess $_ $owned })) {
    Stop-Process -Id $target.ProcessId -Force -ErrorAction SilentlyContinue
  }
  Start-Sleep -Milliseconds 100
}
$finalProcesses = @(Get-CimInstance Win32_Process)
$ownedCountBeforeFinal = $owned.Count
Expand-OwnedProcesses $finalProcesses $owned
$remaining = @($finalProcesses | Where-Object { Test-OwnedProcess $_ $owned })
foreach ($target in $remaining) {
  Stop-Process -Id $target.ProcessId -Force -ErrorAction SilentlyContinue
}
if (($owned.Count -ne $ownedCountBeforeFinal) -or ($remaining.Count -gt 0)) { exit 1 }
exit 0
`.trim();
}

const defaultMediaProcessSpawn: MediaProcessSpawn = (
  executable,
  argv,
  options,
) =>
  nodeSpawn(executable, argv, {
    cwd: options.cwd,
    detached: options.detached,
    env: options.env,
    shell: options.shell,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: options.windowsHide,
  });

async function superviseChild(
  child: SupervisedChild,
  request: OwnedMediaProcessRequest,
  candidates: ValidatedCandidates,
  workspaceRoot: string,
  redactionRoots: readonly string[],
  renameCandidateRoot: MediaProcessRenameCandidateRoot,
  persistRename: MediaProcessPersistQuarantineRename,
  terminateOwnedProcessTree: MediaProcessTerminateTree,
): Promise<MediaProcessResult> {
  let acceptingOutput = true;
  const stdout = new ByteTailBuffer(maxLogBytes);
  const stderr = new ByteTailBuffer(maxLogBytes);
  child.stdout.on("data", (chunk: Buffer | string) => {
    if (acceptingOutput) {
      stdout.append(chunk);
    }
  });
  child.stderr.on("data", (chunk: Buffer | string) => {
    if (acceptingOutput) {
      stderr.append(chunk);
    }
  });

  const exit = waitForProcessExit(child);
  const interruption = createInterruptionRace(
    request.signal,
    request.timeoutMs,
  );
  const first = await Promise.race([exit, interruption.promise]);
  interruption.dispose();
  acceptingOutput = false;

  if (first.kind === "interruption") {
    let terminationFailed = false;
    try {
      await terminateOwnedProcessTree(child);
    } catch {
      terminationFailed = true;
    }
    await exit;
    const cleanupComplete = await cleanupCandidates(
      candidates,
      workspaceRoot,
      renameCandidateRoot,
      persistRename,
    );
    if (terminationFailed) {
      return diagnosticFailure(
        request.correlationId,
        "MEDIA_PROCESS_FAILED",
        "Media process termination failed",
      );
    }
    if (!cleanupComplete) {
      return candidateCleanupFailure(request.correlationId);
    }
    return interruptionFailure(request.correlationId, first.reason);
  }

  const rawOutput = {
    stderr: stderr.toDiagnosticString(
      maximumPrivateValueBytes(redactionRoots, request.userText),
    ),
    stdout: stdout.toString(),
  };
  if (!first.spawnError && first.exitCode === 0) {
    return Object.freeze({
      exitCode: 0,
      ok: true,
      stderr: boundedUtf8Tail(
        Buffer.from(stderr.toString()),
        request.logBudgetBytes,
      ),
      stdout: boundedUtf8Tail(
        Buffer.from(rawOutput.stdout),
        request.logBudgetBytes,
      ),
    });
  }

  if (
    !(await cleanupCandidates(
      candidates,
      workspaceRoot,
      renameCandidateRoot,
      persistRename,
    ))
  ) {
    return candidateCleanupFailure(request.correlationId);
  }
  return diagnosticFailure(
    request.correlationId,
    "MEDIA_PROCESS_FAILED",
    first.spawnError ? "Media process could not start" : "Media process failed",
    first.exitCode,
    boundedRedactedText(
      rawOutput.stderr,
      request.logBudgetBytes,
      redactionRoots,
      request.userText,
    ),
  );
}

function ownRequest(request: MediaProcessRunRequest): OwnedMediaProcessRequest {
  const argv = copyStringArray(request.argv, "argv", maxArgvItems);
  const candidatePaths = copyStringArray(
    request.candidatePaths ?? [],
    "candidate paths",
    maxCandidatePaths,
  );
  const candidateRoot =
    request.candidateRoot === undefined ? null : request.candidateRoot;
  const userText = copyStringArray(
    request.userText ?? [],
    "user text",
    maxUserTextItems,
  );
  const owned = Object.freeze({
    argv,
    candidatePaths,
    candidateRoot,
    correlationId: request.correlationId,
    cwd: request.cwd,
    executable: request.executable,
    logBudgetBytes: request.logBudgetBytes,
    signal: request.signal,
    timeoutMs: request.timeoutMs,
    userText,
  });
  validateRequest(owned);
  return owned;
}

function copyStringArray(
  value: readonly string[],
  label: string,
  maxItems: number,
): readonly string[] {
  if (!Array.isArray(value) || value.length > maxItems) {
    throw new Error(`Media process ${label} is invalid`);
  }
  const owned = Object.freeze([...value]);
  for (const item of owned) {
    if (
      typeof item !== "string" ||
      item.includes("\0") ||
      textEncoder.encode(item).byteLength > maxArgumentBytes
    ) {
      throw new Error(`Media process ${label} is invalid`);
    }
  }
  return owned;
}

function validateRequest(request: OwnedMediaProcessRequest): void {
  if (request.executable !== "ffmpeg" && request.executable !== "ffprobe") {
    throw new Error("Unsupported media process executable");
  }
  if (
    !Number.isSafeInteger(request.logBudgetBytes) ||
    request.logBudgetBytes <= 0 ||
    request.logBudgetBytes > maxLogBytes
  ) {
    throw new Error("Media process log budget is invalid");
  }
  if (!Number.isSafeInteger(request.timeoutMs) || request.timeoutMs <= 0) {
    throw new Error("Media process timeout is invalid");
  }
  if (
    typeof request.correlationId !== "string" ||
    !/^correlation_[a-z0-9]{26}$/u.test(request.correlationId)
  ) {
    throw new Error("Media process correlation ID is invalid");
  }
  if (
    request.candidateRoot !== null &&
    (typeof request.candidateRoot !== "string" ||
      request.candidateRoot.includes("\0") ||
      textEncoder.encode(request.candidateRoot).byteLength >
        maxArgumentBytes)
  ) {
    throw new Error("Media process candidate root is invalid");
  }
  if (!(request.signal instanceof AbortSignal)) {
    throw new Error("Media process AbortSignal is invalid");
  }
}

async function validateWorkspaceRoot(path: string): Promise<string> {
  const metadata = await lstat(path);
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw new Error("Media task workspace is invalid");
  }
  return realpath(path);
}

async function validateOwnedDirectory(
  path: string,
  workspaceRoot: string,
  allowRoot: boolean,
  label: string,
): Promise<string> {
  if (!isAbsolute(path)) {
    throw new Error(`Media task ${label} must be absolute`);
  }
  const candidate = await realpath(path);
  if (!isOwnedPath(workspaceRoot, candidate, allowRoot)) {
    throw new Error(`Media task ${label} is outside the owned workspace`);
  }
  const metadata = await lstat(path);
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw new Error(`Media task ${label} is invalid`);
  }
  return candidate;
}

async function validateCandidates(
  paths: readonly string[],
  requestedRoot: string | null,
  workspaceRoot: string,
  reservedDirectories: readonly string[],
  persistRoot: MediaProcessPersistCandidateRoot,
): Promise<ValidatedCandidates> {
  if ((paths.length === 0) !== (requestedRoot === null)) {
    throw new Error(
      "Media process candidate root and paths must be supplied together",
    );
  }
  if (requestedRoot === null) {
    return Object.freeze({ paths: Object.freeze([]), root: null });
  }
  const root = await validateCandidateRoot(
    requestedRoot,
    workspaceRoot,
    reservedDirectories,
  );
  const canonicalPaths = await Promise.all(
    paths.map((path) => validateCandidate(path, root.canonicalPath)),
  );
  if (new Set(canonicalPaths).size !== canonicalPaths.length) {
    throw new Error("Media process candidate paths contain duplicates");
  }
  await createCandidateQuarantineMarker(root.canonicalPath);
  await persistRoot(root.canonicalPath);
  return Object.freeze({
    paths: Object.freeze(canonicalPaths),
    root,
  });
}

async function validateCandidate(
  path: string,
  candidateRoot: string,
): Promise<string> {
  if (!isAbsolute(path) || basename(path) === "") {
    throw new Error("Media process candidate path must be absolute");
  }
  if (basename(path) === mediaCandidateQuarantinePolicy.markerName) {
    throw new Error("Media process candidate path is reserved");
  }
  const parent = await realpath(dirname(path));
  const canonicalPath = join(parent, basename(path));
  if (!isOwnedPath(candidateRoot, canonicalPath, false)) {
    throw new Error(
      "Media process candidate is outside the owned candidate root",
    );
  }
  try {
    const metadata = await lstat(path);
    if (metadata.isDirectory() || metadata.isSymbolicLink()) {
      throw new Error("Media process candidate path is invalid");
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
  return canonicalPath;
}

async function validateCandidateRoot(
  path: string,
  workspaceRoot: string,
  reservedDirectories: readonly string[],
): Promise<ValidatedCandidateRoot> {
  if (!isAbsolute(path)) {
    throw new Error("Media process candidate root must be absolute");
  }
  const canonicalPath = await realpath(path);
  const ownership = relative(workspaceRoot, canonicalPath);
  if (
    ownership === "" ||
    ownership === ".." ||
    ownership.startsWith(`..${sep}`) ||
    isAbsolute(ownership) ||
    ownership.includes(sep) ||
    reservedDirectories.includes(canonicalPath)
  ) {
    throw new Error(
      "Media process candidate root must be a dedicated workspace child",
    );
  }
  const metadata = await lstat(path);
  const invalidPosixOwnership =
    process.platform !== "win32" &&
    ((metadata.mode & 0o777) !== 0o700 ||
      typeof process.getuid !== "function" ||
      metadata.uid !== process.getuid());
  if (
    !metadata.isDirectory() ||
    metadata.isSymbolicLink() ||
    invalidPosixOwnership
  ) {
    throw new Error("Media process candidate root is invalid");
  }
  return Object.freeze({
    canonicalPath,
  });
}

async function createCandidateQuarantineMarker(
  candidateRoot: string,
): Promise<void> {
  const marker = await open(
    join(candidateRoot, mediaCandidateQuarantinePolicy.markerName),
    "wx",
    0o600,
  );
  try {
    await marker.writeFile(
      JSON.stringify({
        kind: "onepix-media-candidate-quarantine",
        version: mediaCandidateQuarantinePolicy.version,
      }),
      "utf8",
    );
    await marker.sync();
  } finally {
    await marker.close();
  }
}

function isOwnedPath(
  workspaceRoot: string,
  candidate: string,
  allowRoot: boolean,
): boolean {
  const ownership = relative(workspaceRoot, candidate);
  return (
    (allowRoot || ownership !== "") &&
    ownership !== ".." &&
    !ownership.startsWith(`..${sep}`) &&
    !isAbsolute(ownership)
  );
}

function controlledEnvironment(
  temporaryRoot: string,
): Readonly<Record<string, string>> {
  return Object.freeze(
    process.platform === "win32"
      ? {
          LANG: "C.UTF-8",
          LC_ALL: "C.UTF-8",
          TEMP: temporaryRoot,
          TMP: temporaryRoot,
        }
      : {
          LANG: "C.UTF-8",
          LC_ALL: "C.UTF-8",
          TMPDIR: temporaryRoot,
        },
  );
}

function waitForProcessExit(child: ChildProcess): Promise<ProcessExit> {
  return new Promise((resolveExit) => {
    let processError = false;
    const onError = (): void => {
      processError = true;
    };
    const onClose = (exitCode: number | null): void => {
      child.removeListener("error", onError);
      resolveExit(
        Object.freeze({
          ...(exitCode === null ? {} : { exitCode }),
          kind: "exit" as const,
          spawnError: processError,
        }),
      );
    };
    child.on("error", onError);
    child.once("close", onClose);
  });
}

function createInterruptionRace(
  signal: AbortSignal,
  timeoutMs: number,
): InterruptionRace {
  let timer: NodeJS.Timeout;
  let resolved = false;
  let resolveInterruption!: (value: ProcessInterruption) => void;
  const promise = new Promise<ProcessInterruption>((resolve) => {
    resolveInterruption = resolve;
  });
  const finish = (reason: ProcessInterruption["reason"]): void => {
    if (resolved) {
      return;
    }
    resolved = true;
    resolveInterruption(Object.freeze({ kind: "interruption", reason }));
  };
  const onAbort = (): void => {
    finish("cancelled");
  };
  signal.addEventListener("abort", onAbort, { once: true });
  timer = setTimeout(() => {
    finish("timeout");
  }, timeoutMs);
  if (signal.aborted) {
    finish("cancelled");
  }
  return Object.freeze({
    dispose(): void {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    },
    promise,
  });
}

async function cleanupCandidates(
  candidates: ValidatedCandidates,
  workspaceRoot: string,
  renameCandidateRoot: MediaProcessRenameCandidateRoot,
  persistRename: MediaProcessPersistQuarantineRename,
): Promise<boolean> {
  if (candidates.root === null) {
    return true;
  }
  const quarantinePath = join(
    workspaceRoot,
    `${mediaCandidateQuarantinePolicy.prefix}${randomUUID()}`,
  );
  try {
    await renameCandidateRoot(
      candidates.root.canonicalPath,
      quarantinePath,
    );
    await persistRename(workspaceRoot, quarantinePath);
  } catch {
    return false;
  }
  // TaskMediaWorkspace owns physical deletion of the atomically isolated root.
  return true;
}

async function persistCandidateRoot(
  candidateRoot: string,
): Promise<void> {
  if (process.platform === "win32") {
    await syncFile(
      join(candidateRoot, mediaCandidateQuarantinePolicy.markerName),
    );
    return;
  }
  await syncDirectory(candidateRoot);
}

async function persistQuarantineRename(
  workspaceRoot: string,
  quarantinePath: string,
): Promise<void> {
  if (process.platform === "win32") {
    await syncFile(
      join(quarantinePath, mediaCandidateQuarantinePolicy.markerName),
    );
    return;
  }
  await syncDirectory(workspaceRoot);
}

async function syncDirectory(path: string): Promise<void> {
  const directory = await open(path, "r");
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

async function syncFile(path: string): Promise<void> {
  const file = await open(path, "r");
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}

function boundedRedactedText(
  value: string,
  maxBytes: number,
  roots: readonly string[],
  userText: readonly string[],
): string {
  return boundedUtf8Tail(
    Buffer.from(
      redactMediaText(value, {
        roots,
        ...(userText.length === 0 ? {} : { userText }),
      }),
    ),
    maxBytes,
  );
}

class ByteTailBuffer {
  #truncated = false;
  #value = Buffer.alloc(0);
  readonly maxBytes: number;

  constructor(maxBytes: number) {
    this.maxBytes = maxBytes;
  }

  append(chunk: Buffer | string): void {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (bytes.byteLength >= this.maxBytes) {
      this.#truncated ||= this.#value.byteLength > 0 || bytes.byteLength > this.maxBytes;
      this.#value = Buffer.from(
        bytes.subarray(bytes.byteLength - this.maxBytes),
      );
      return;
    }
    const combined = Buffer.concat([this.#value, bytes]);
    this.#truncated ||= combined.byteLength > this.maxBytes;
    this.#value =
      combined.byteLength <= this.maxBytes
        ? combined
        : Buffer.from(combined.subarray(combined.byteLength - this.maxBytes));
  }

  toString(): string {
    return boundedUtf8Tail(this.#value, this.maxBytes);
  }

  toDiagnosticString(privatePrefixBytes: number): string {
    if (!this.#truncated) {
      return this.toString();
    }
    let bytes = this.#value.subarray(
      Math.min(privatePrefixBytes, this.#value.byteLength),
    );
    while (
      bytes.byteLength > 0 &&
      bytes[0] !== undefined &&
      (bytes[0] & 0xc0) === 0x80
    ) {
      bytes = bytes.subarray(1);
    }
    const value = bytes.toString("utf8");
    const firstCompleteLine = value.indexOf("\n");
    return firstCompleteLine === -1 ? "" : value.slice(firstCompleteLine + 1);
  }
}

function maximumPrivateValueBytes(
  roots: readonly string[],
  userText: readonly string[],
): number {
  let maximum = 0;
  for (const value of [...roots, ...userText]) {
    maximum = Math.max(maximum, Buffer.byteLength(value));
  }
  return Math.min(maximum, maxLogBytes);
}

function boundedUtf8Tail(value: Buffer, maxBytes: number): string {
  let bytes =
    value.byteLength <= maxBytes
      ? value
      : value.subarray(value.byteLength - maxBytes);
  while (
    bytes.byteLength > 0 &&
    bytes[0] !== undefined &&
    (bytes[0] & 0xc0) === 0x80
  ) {
    bytes = bytes.subarray(1);
  }
  let text = bytes.toString("utf8");
  while (Buffer.byteLength(text) > maxBytes) {
    const encoded = Buffer.from(text);
    bytes = encoded.subarray(encoded.byteLength - maxBytes + 1);
    while (
      bytes.byteLength > 0 &&
      bytes[0] !== undefined &&
      (bytes[0] & 0xc0) === 0x80
    ) {
      bytes = bytes.subarray(1);
    }
    text = bytes.toString("utf8");
  }
  return text;
}

function diagnosticFailure(
  correlationId: string,
  code: M3DiagnosticCode,
  detail: string,
  exitCode?: number,
  stderrTail?: string,
): MediaProcessFailure {
  const diagnostic: M3Diagnostic = {
    code,
    correlation_id: correlationId,
    detail,
    retryable: false,
    stage: "media",
    ...(exitCode === undefined ? {} : { exit_code: exitCode }),
    ...(stderrTail === undefined || stderrTail === ""
      ? {}
      : { stderr_tail: stderrTail }),
  };
  return Object.freeze({
    diagnostic: Object.freeze(diagnostic),
    ok: false,
  });
}

function interruptionFailure(
  correlationId: string,
  reason: ProcessInterruption["reason"],
): MediaProcessFailure {
  return diagnosticFailure(
    correlationId,
    reason === "cancelled" ? "MEDIA_CANCELLED" : "MEDIA_TIMEOUT",
    reason === "cancelled"
      ? "Media process was cancelled"
      : "Media process timed out",
  );
}

function candidateCleanupFailure(
  correlationId: string,
): MediaProcessFailure {
  return diagnosticFailure(
    correlationId,
    "MEDIA_PROCESS_FAILED",
    "Media candidate cleanup failed",
  );
}

function signalPosixProcessGroup(
  child: ChildProcess,
  pid: number,
  signal: NodeJS.Signals,
): void {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code !== "ESRCH" &&
      !child.kill(signal)
    ) {
      throw new Error("Unable to signal owned media process tree");
    }
  }
}

async function waitForPosixProcessTreeExit(
  child: ChildProcess,
  pid: number,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (
      (child.exitCode !== null || child.signalCode !== null) &&
      !posixProcessGroupExists(pid)
    ) {
      return true;
    }
    await delay(25);
  }
  return (
    (child.exitCode !== null || child.signalCode !== null) &&
    !posixProcessGroupExists(pid)
  );
}

function posixProcessGroupExists(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

async function terminateWindowsProcessTree(rootPid: number): Promise<void> {
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  const powershell = join(
    systemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const cleanup = nodeSpawn(
    powershell,
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      createWindowsProcessTreeTerminationScript(rootPid),
    ],
    {
      env: Object.freeze({ SystemRoot: systemRoot, WINDIR: systemRoot }),
      shell: false,
      stdio: "ignore",
      windowsHide: true,
    },
  );
  const exitCode = await waitForChildClose(
    cleanup,
    gracefulTerminationMs + forcedTerminationMs,
  );
  if (exitCode !== 0) {
    cleanup.kill("SIGKILL");
    throw new Error("Windows media process-tree cleanup failed");
  }
}

async function waitForChildClose(
  child: ChildProcess,
  timeoutMs: number,
): Promise<number | undefined> {
  if (child.exitCode !== null) {
    return child.exitCode;
  }
  if (child.signalCode !== null) {
    return 0;
  }
  return new Promise((resolveClose) => {
    const finish = (value: number | undefined): void => {
      clearTimeout(timer);
      child.removeListener("close", onClose);
      child.removeListener("error", onError);
      resolveClose(value);
    };
    const onClose = (code: number | null): void => {
      finish(code ?? 0);
    };
    const onError = (): void => {
      finish(-1);
    };
    const timer = setTimeout(() => {
      finish(undefined);
    }, timeoutMs);
    child.once("close", onClose);
    child.once("error", onError);
  });
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolveDelay) => {
    setTimeout(resolveDelay, milliseconds);
  });
}
