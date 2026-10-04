import {
  spawn as nodeSpawn,
  type ChildProcess,
  type ChildProcessByStdio,
} from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  lstat,
  mkdtemp,
  open,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  sep,
  win32 as windowsPath,
} from "node:path";
import { Readable, type Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { isProxy } from "node:util/types";

import type {
  MediaDiagnostic,
  MediaDiagnosticCode,
} from "../contracts/diagnostic.js";
import { redactMediaText } from "./redaction.js";
import type { VerifiedFfmpegRuntime } from "./runtime-verifier.js";

const gracefulTerminationMs = 1_500;
const forcedTerminationMs = 5_000;
const failedTerminationSettlementMs = 1_000;
const maxLogBytes = 256 * 1_024;
const maxArgumentBytes = 4_096;
const maxArgvItems = 256;
const maxCandidatePaths = 64;
const maxUserTextItems = 64;
const maxBinaryInputBytes = 128 * 1_024 * 1_024;
const binaryInputChunkBytes = 64 * 1_024;
const maxWindowsJobAssemblyBytes = 4 * 1_024 * 1_024;
const maxWindowsJobProcessEnvelopeCharacters = 16 * 1_024 * 1_024;
const windowsJobAssemblyCompileTimeoutMs = 120_000;
const windowsJobAssemblyRootPrefix = "onepix-windows-job-";
const windowsJobReadyMarker = "onepix-job-ready";
const textEncoder = new TextEncoder();
const windowsJobProcess = Symbol("onepix.windows-job-process");
const mediaProcessInputCompletion = Symbol("onepix.media-process-input");
const uint8ArrayFill = Uint8Array.prototype.fill;
const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype) as object;
const typedArrayBuffer = Object.getOwnPropertyDescriptor(
  typedArrayPrototype,
  "buffer",
)?.get;
const typedArrayByteLength = Object.getOwnPropertyDescriptor(
  typedArrayPrototype,
  "byteLength",
)?.get;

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
  readonly stdio: readonly ["ignore" | "pipe", "pipe", "pipe"];
  readonly windowsHide: true;
}

export interface MediaProcessSpawnPreparation {
  readonly assembly?: WindowsJobAssemblyBytes;
  readonly redactionRoots: readonly string[];
}

export interface WindowsJobAssemblyBytes {
  readonly base64: string;
  readonly sha256: string;
  readonly size: number;
}

export type MediaProcessPrepareSpawn = (
) => Promise<MediaProcessSpawnPreparation>;

export type MediaProcessSpawn = (
  executable: string,
  argv: readonly string[],
  options: MediaProcessSpawnOptions,
  preparation: MediaProcessSpawnPreparation,
  binaryInput: Uint8Array | null,
) => SupervisedChild;

export interface MediaProcessSupervisorDependencies {
  readonly persistCandidateRoot?: MediaProcessPersistCandidateRoot;
  readonly persistQuarantineRename?: MediaProcessPersistQuarantineRename;
  readonly prepareSpawn?: MediaProcessPrepareSpawn;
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

export interface PreparedWindowsJobAssembly
  extends MediaProcessSpawnPreparation {
  readonly assembly: WindowsJobAssemblyBytes;
}

export interface WindowsJobCompilerInvocation {
  readonly argv: readonly string[];
  readonly executable: string;
}

export interface WindowsJobAssemblyCacheDependencies {
  readonly compile: () => Promise<PreparedWindowsJobAssembly>;
  readonly verify: (
    preparation: PreparedWindowsJobAssembly,
  ) => Promise<boolean>;
}

export class WindowsJobAssemblyCache {
  readonly #compile: WindowsJobAssemblyCacheDependencies["compile"];
  #pending: Promise<PreparedWindowsJobAssembly> | undefined;
  #prepared: PreparedWindowsJobAssembly | undefined;
  readonly #verify: WindowsJobAssemblyCacheDependencies["verify"];

  constructor(dependencies: WindowsJobAssemblyCacheDependencies) {
    this.#compile = dependencies.compile;
    this.#verify = dependencies.verify;
  }

  prepare(): Promise<PreparedWindowsJobAssembly> {
    if (this.#pending !== undefined) {
      return this.#pending;
    }
    const operation = this.#prepareOnce();
    const shared = operation.finally(() => {
      if (this.#pending === shared) {
        this.#pending = undefined;
      }
    });
    this.#pending = shared;
    return shared;
  }

  async #prepareOnce(): Promise<PreparedWindowsJobAssembly> {
    if (
      this.#prepared !== undefined &&
      await this.#verify(this.#prepared)
    ) {
      return this.#prepared;
    }
    const prepared = ownPreparedWindowsJobAssembly(await this.#compile());
    this.#prepared = prepared;
    return prepared;
  }
}

export interface MediaProcessRunRequest {
  readonly argv: readonly string[];
  readonly binaryInput?: MediaProcessBinaryInput;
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

export interface MediaProcessBinaryInput {
  readonly bytes: Uint8Array;
  readonly maxBytes: number;
}

export interface MediaProcessSuccess {
  readonly exitCode: 0;
  readonly ok: true;
  readonly stderr: string;
  readonly stdout: string;
}

export interface MediaProcessFailure {
  readonly diagnostic: MediaDiagnostic;
  readonly ok: false;
}

export type MediaProcessResult = MediaProcessFailure | MediaProcessSuccess;

interface OwnedMediaProcessRequest {
  readonly argv: readonly string[];
  readonly binaryInput: OwnedMediaProcessBinaryInput | null;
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

interface OwnedMediaProcessBinaryInput {
  readonly bytes: Uint8Array;
  readonly maxBytes: number;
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

interface ProcessInputFailure {
  readonly kind: "input-failure";
}

interface InterruptionRace {
  dispose(): void;
  readonly promise: Promise<ProcessInterruption>;
}

type SpawnPreparationOutcome =
  | {
      readonly kind: "prepared";
      readonly preparation: MediaProcessSpawnPreparation;
    }
  | { readonly kind: "cancelled" }
  | { readonly kind: "failed" };

export type SupervisedChild =
  | ChildProcessByStdio<null, Readable, Readable>
  | ChildProcessByStdio<Writable, Readable, Readable>;

export class MediaProcessSupervisor {
  readonly #ffmpegPath: string;
  readonly #ffprobePath: string;
  readonly #persistCandidateRoot: MediaProcessPersistCandidateRoot;
  readonly #persistQuarantineRename: MediaProcessPersistQuarantineRename;
  readonly #prepareSpawn: MediaProcessPrepareSpawn;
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
    this.#prepareSpawn =
      dependencies.prepareSpawn ??
      (dependencies.spawn === undefined
        ? prepareDefaultMediaProcessSpawn
        : prepareEmptyMediaProcessSpawn);
    this.#renameCandidateRoot =
      dependencies.renameCandidateRoot ?? rename;
    this.#spawn = dependencies.spawn ?? defaultMediaProcessSpawn;
    this.#terminateProcessTree =
      dependencies.terminateProcessTree ?? terminateProcessTree;
    this.#workspaceRoot = options.workspaceRoot;
  }

  async run(request: MediaProcessRunRequest): Promise<MediaProcessResult> {
    const ownedRequest = ownRequest(request);
    try {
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
    );
    if (!(await initializeCandidateHandoff(
      candidates,
      this.#persistCandidateRoot,
    ))) {
      return candidateCleanupFailure(ownedRequest.correlationId);
    }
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

    const preparationOutcome = await waitForSpawnPreparation(
      this.#prepareSpawn,
      ownedRequest.signal,
    );
    if (preparationOutcome.kind === "cancelled") {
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
    let spawnPreparation: MediaProcessSpawnPreparation;
    try {
      if (preparationOutcome.kind === "failed") {
        throw new Error("Media process spawn preparation failed");
      }
      spawnPreparation = ownMediaProcessSpawnPreparation(
        preparationOutcome.preparation,
      );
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
        "Media process launcher could not be prepared",
      );
    }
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
      ...spawnPreparation.redactionRoots,
    ]);

    let child: SupervisedChild;
    try {
      child = this.#spawn(
        executable,
        ownedRequest.argv,
        Object.freeze({
          cwd,
          detached: process.platform !== "win32",
          env: controlledEnvironment(temporaryRoot),
          shell: false,
          stdio: Object.freeze([
            ownedRequest.binaryInput === null ? "ignore" : "pipe",
            "pipe",
            "pipe",
          ] as const),
          windowsHide: true,
        }),
        spawnPreparation,
        ownedRequest.binaryInput?.bytes ?? null,
      );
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

    const inputCompletion = mediaInputCompletionForChild(
      child,
      ownedRequest.binaryInput?.bytes ?? null,
    );
    return await superviseChild(
      child,
      inputCompletion,
      ownedRequest,
      candidates,
      workspaceRoot,
      redactionRoots,
      this.#renameCandidateRoot,
      this.#persistQuarantineRename,
      this.#terminateProcessTree,
    );
    } finally {
      if (ownedRequest.binaryInput !== null) {
        zeroBytes(ownedRequest.binaryInput.bytes);
      }
    }
  }
}

export async function terminateProcessTree(child: ChildProcess): Promise<void> {
  if (child.pid === undefined) {
    return;
  }
  if (process.platform === "win32") {
    if (!isWindowsJobProcess(child)) {
      throw new Error("Windows media process is not Job Object supervised");
    }
    if (
      !child.kill() &&
      child.exitCode === null &&
      child.signalCode === null
    ) {
      throw new Error("Unable to terminate Windows media Job Object");
    }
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

const windowsJobProcessTypeDefinition = String.raw`
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class OnePixJobProcess
{
    private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
    private const uint CREATE_SUSPENDED = 0x00000004;
    private const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
    private const uint CREATE_NO_WINDOW = 0x08000000;
    private const uint STARTF_USESTDHANDLES = 0x00000100;
    private const uint INFINITE = 0xFFFFFFFF;
    private const uint WAIT_FAILED = 0xFFFFFFFF;
    private const int JobObjectExtendedLimitInformation = 9;
    private static IntPtr jobHandle = IntPtr.Zero;
    private static bool traceEnabled = false;

    [StructLayout(LayoutKind.Sequential)]
    private struct IO_COUNTERS
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFO
    {
        public uint cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public uint dwX;
        public uint dwY;
        public uint dwXSize;
        public uint dwYSize;
        public uint dwXCountChars;
        public uint dwYCountChars;
        public uint dwFillAttribute;
        public uint dwFlags;
        public ushort wShowWindow;
        public ushort cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION
    {
        public IntPtr hProcess;
        public IntPtr hThread;
        public uint pid;
        public uint tid;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateJobObject(
        IntPtr jobAttributes,
        string name
    );

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(
        IntPtr job,
        int informationClass,
        ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION information,
        uint informationLength
    );

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(
        IntPtr job,
        IntPtr process
    );

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern bool CreateProcessW(
        string applicationName,
        StringBuilder commandLine,
        IntPtr processAttributes,
        IntPtr threadAttributes,
        bool inheritHandles,
        uint creationFlags,
        string environment,
        string currentDirectory,
        ref STARTUPINFO startupInfo,
        out PROCESS_INFORMATION processInformation
    );

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint ResumeThread(IntPtr thread);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(
        IntPtr handle,
        uint milliseconds
    );

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(
        IntPtr process,
        out uint exitCode
    );

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateProcess(
        IntPtr process,
        uint exitCode
    );

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetStdHandle(int standardHandle);

    public static int Run(
        string executable,
        string[] arguments,
        string currentDirectory,
        string[] environmentEntries,
        bool trace
    )
    {
        traceEnabled = trace;
        jobHandle = CreateConfiguredJob();
        var startup = new STARTUPINFO();
        startup.cb = (uint)Marshal.SizeOf(typeof(STARTUPINFO));
        startup.dwFlags = STARTF_USESTDHANDLES;
        startup.hStdInput = GetStdHandle(-10);
        startup.hStdOutput = GetStdHandle(-11);
        startup.hStdError = GetStdHandle(-12);
        var process = new PROCESS_INFORMATION();
        var commandLine = BuildCommandLine(executable, arguments);
        var environment = BuildEnvironmentBlock(environmentEntries);
        var created = CreateProcessW(
            executable,
            commandLine,
            IntPtr.Zero,
            IntPtr.Zero,
            true,
            CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW,
            environment,
            currentDirectory,
            ref startup,
            out process
        );
        if (!created)
        {
            throw Win32Failure("CreateProcessW");
        }
        Trace("onepix-job-stage:process-created");

        try
        {
            if (ResumeThread(process.hThread) == UInt32.MaxValue)
            {
                TerminateProcess(process.hProcess, 1);
                throw Win32Failure("ResumeThread");
            }
            Trace("onepix-job-stage:process-resumed");
            if (WaitForSingleObject(process.hProcess, INFINITE) == WAIT_FAILED)
            {
                TerminateProcess(process.hProcess, 1);
                throw Win32Failure("WaitForSingleObject");
            }
            uint exitCode;
            if (!GetExitCodeProcess(process.hProcess, out exitCode))
            {
                throw Win32Failure("GetExitCodeProcess");
            }
            Trace("onepix-job-stage:process-exited");
            return unchecked((int)exitCode);
        }
        finally
        {
            CloseHandle(process.hThread);
            CloseHandle(process.hProcess);
        }
    }

    private static IntPtr CreateConfiguredJob()
    {
        var job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero)
        {
            throw Win32Failure("CreateJobObject");
        }
        Trace("onepix-job-stage:job-created");
        var information = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        information.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if (!SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            ref information,
            (uint)Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION))
        ))
        {
            var error = Win32Failure("SetInformationJobObject");
            CloseHandle(job);
            throw error;
        }
        Trace("onepix-job-stage:job-configured");
        if (!AssignProcessToJobObject(job, GetCurrentProcess()))
        {
            var error = Win32Failure("AssignProcessToJobObject");
            CloseHandle(job);
            throw error;
        }
        Trace("onepix-job-stage:job-assigned");
        return job;
    }

    private static void Trace(string stage)
    {
        if (traceEnabled)
        {
            Console.Error.WriteLine(stage);
        }
    }

    private static StringBuilder BuildCommandLine(
        string executable,
        string[] arguments
    )
    {
        var commandLine = new StringBuilder(QuoteArgument(executable));
        foreach (var argument in arguments)
        {
            commandLine.Append(' ');
            commandLine.Append(QuoteArgument(argument));
        }
        return commandLine;
    }

    private static string QuoteArgument(string argument)
    {
        if (argument.Length > 0 &&
            argument.IndexOfAny(new char[] { ' ', '\t', '\n', '\v', '"' }) < 0)
        {
            return argument;
        }
        var quoted = new StringBuilder();
        quoted.Append('"');
        var backslashes = 0;
        foreach (var character in argument)
        {
            if (character == '\\')
            {
                backslashes += 1;
                continue;
            }
            if (character == '"')
            {
                quoted.Append('\\', backslashes * 2 + 1);
                quoted.Append('"');
                backslashes = 0;
                continue;
            }
            quoted.Append('\\', backslashes);
            backslashes = 0;
            quoted.Append(character);
        }
        quoted.Append('\\', backslashes * 2);
        quoted.Append('"');
        return quoted.ToString();
    }

    private static string BuildEnvironmentBlock(string[] entries)
    {
        var block = new StringBuilder();
        foreach (var entry in entries)
        {
            if (entry.IndexOf('\0') >= 0)
            {
                throw new ArgumentException("Environment entry contains NUL");
            }
            block.Append(entry);
            block.Append('\0');
        }
        if (entries.Length == 0)
        {
            block.Append('\0');
        }
        block.Append('\0');
        return block.ToString();
    }

    private static Win32Exception Win32Failure(string operation)
    {
        return new Win32Exception(
            Marshal.GetLastWin32Error(),
            operation + " failed"
        );
    }
}
`.trim();

export function createWindowsJobProcessTypeDefinition(): string {
  return windowsJobProcessTypeDefinition;
}

export function createWindowsJobProcessScript(): string {
  return String.raw`
$ErrorActionPreference = 'Stop'
$traceEnabled = $env:ONEPIX_WINDOWS_JOB_TRACE -eq '1'
function Write-OnePixJobTrace([string]$stage) {
  if ($traceEnabled) {
    [Console]::Error.WriteLine($stage)
  }
}
Write-OnePixJobTrace 'onepix-job-stage:script-started'
[Console]::Error.WriteLine('${windowsJobReadyMarker}')
function Read-OnePixExact([System.IO.Stream]$stream, [int]$count) {
  $buffer = [byte[]]::new($count)
  $offset = 0
  while ($offset -lt $count) {
    $read = $stream.Read($buffer, $offset, $count - $offset)
    if ($read -le 0) {
      throw 'Incomplete onePix Windows Job Object input'
    }
    $offset += $read
  }
  return $buffer
}
$inputStream = [Console]::OpenStandardInput()
$ascii = [System.Text.Encoding]::ASCII
$envelopeLengthHex = $ascii.GetString((Read-OnePixExact $inputStream 8)).Substring(0, 8)
$envelopeLength = [Convert]::ToInt32($envelopeLengthHex, 16)
if ($envelopeLength -le 0 -or $envelopeLength -gt 16777216) {
  throw 'Invalid onePix Windows Job Object envelope length'
}
$envelopeBase64 = $ascii.GetString((Read-OnePixExact $inputStream $envelopeLength))
$envelopeBytes = [Convert]::FromBase64String($envelopeBase64)
$utf8 = [System.Text.UTF8Encoding]::new($false, $true)
$envelope = $utf8.GetString($envelopeBytes) | ConvertFrom-Json
$assemblyBase64 = [string]$envelope.assembly
if ([string]::IsNullOrWhiteSpace($assemblyBase64)) {
  throw 'Missing onePix Windows Job Object assembly bytes'
}
$assemblyBytes = [Convert]::FromBase64String($assemblyBase64)
[System.Reflection.Assembly]::Load($assemblyBytes) | Out-Null
Write-OnePixJobTrace 'onepix-job-stage:assembly-loaded'

$payload = $envelope.payload
$stdinLength = [long]$payload.stdinLength
if ($stdinLength -lt 0 -or $stdinLength -gt ${maxBinaryInputBytes}) {
  throw 'Invalid onePix Windows Job Object stdin length'
}
Write-OnePixJobTrace 'onepix-job-stage:payload-decoded'
$environmentEntries = @(
  $payload.environment.PSObject.Properties |
    ForEach-Object { '{0}={1}' -f $_.Name, [string]$_.Value } |
    Sort-Object
)
$exitCode = [OnePixJobProcess]::Run(
  [string]$payload.executable,
  [string[]]$payload.argv,
  [string]$payload.cwd,
  [string[]]$environmentEntries,
  [bool]$traceEnabled
)
exit $exitCode
`.trim();
}

const emptyMediaProcessSpawnPreparation: MediaProcessSpawnPreparation =
  Object.freeze({
    redactionRoots: Object.freeze([]),
  });

const defaultWindowsJobAssemblyCache = new WindowsJobAssemblyCache({
  compile: compileWindowsJobAssembly,
  verify: verifyWindowsJobAssembly,
});

async function prepareDefaultMediaProcessSpawn(
): Promise<MediaProcessSpawnPreparation> {
  return process.platform === "win32"
    ? defaultWindowsJobAssemblyCache.prepare()
    : emptyMediaProcessSpawnPreparation;
}

export function prepareWindowsJobLauncher(
): Promise<MediaProcessSpawnPreparation> {
  return prepareDefaultMediaProcessSpawn();
}

async function prepareEmptyMediaProcessSpawn(
): Promise<MediaProcessSpawnPreparation> {
  return emptyMediaProcessSpawnPreparation;
}

async function waitForSpawnPreparation(
  prepare: MediaProcessPrepareSpawn,
  signal: AbortSignal,
): Promise<SpawnPreparationOutcome> {
  if (signal.aborted) {
    return Object.freeze({ kind: "cancelled" });
  }
  let removeAbortListener = (): void => {};
  const cancellation = new Promise<SpawnPreparationOutcome>((resolve) => {
    const onAbort = (): void => {
      resolve(Object.freeze({ kind: "cancelled" }));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    removeAbortListener = () => signal.removeEventListener("abort", onAbort);
    if (signal.aborted) {
      onAbort();
    }
  });
  const preparation = Promise.resolve()
    .then(prepare)
    .then<SpawnPreparationOutcome, SpawnPreparationOutcome>(
      (value) => Object.freeze({
        kind: "prepared",
        preparation: value,
      }),
      () => Object.freeze({ kind: "failed" }),
    );
  try {
    return await Promise.race([preparation, cancellation]);
  } finally {
    removeAbortListener();
  }
}

async function compileWindowsJobAssembly(
): Promise<PreparedWindowsJobAssembly> {
  const assemblyRoot = await mkdtemp(
    join(tmpdir(), windowsJobAssemblyRootPrefix),
  );
  const sourcePath = join(assemblyRoot, "onepix-job.cs");
  const assemblyPath = join(assemblyRoot, "onepix-job.dll");
  let prepared: PreparedWindowsJobAssembly;
  try {
    await writeFile(sourcePath, windowsJobProcessTypeDefinition, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    await runWindowsJobAssemblyCompiler(
      assemblyRoot,
      sourcePath,
      assemblyPath,
    );
    const metadata = await lstat(assemblyPath);
    if (
      !metadata.isFile() ||
      metadata.isSymbolicLink() ||
      metadata.nlink !== 1 ||
      metadata.size <= 0 ||
      metadata.size > maxWindowsJobAssemblyBytes
    ) {
      throw new Error("Compiled Windows media launcher is invalid");
    }
    const bytes = await readFile(assemblyPath);
    if (bytes.byteLength !== metadata.size) {
      throw new Error("Compiled Windows media launcher changed during read");
    }
    prepared = ownPreparedWindowsJobAssembly({
      assembly: Object.freeze({
        base64: bytes.toString("base64"),
        sha256: createHash("sha256").update(bytes).digest("hex"),
        size: bytes.byteLength,
      }),
      redactionRoots: Object.freeze([]),
    });
  } catch {
    await removeWindowsJobAssemblyRoot(assemblyRoot);
    throw new Error("Windows media launcher could not be compiled");
  }
  if (!(await removeWindowsJobAssemblyRoot(assemblyRoot))) {
    throw new Error("Windows media launcher could not be compiled");
  }
  return prepared;
}

async function runWindowsJobAssemblyCompiler(
  assemblyRoot: string,
  sourcePath: string,
  assemblyPath: string,
): Promise<void> {
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  const invocation = createWindowsJobCompilerInvocation(
    systemRoot,
    sourcePath,
    assemblyPath,
  );
  const child = nodeSpawn(
    invocation.executable,
    [...invocation.argv],
    {
      cwd: assemblyRoot,
      detached: false,
      env: windowsJobCompilerEnvironment(
        assemblyRoot,
        invocation.executable,
        systemRoot,
      ),
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  child.stdout.resume();
  child.stderr.resume();
  const exit = waitForProcessExit(child);
  const completed = await waitForWindowsJobCompilerExit(
    child,
    exit,
    windowsJobAssemblyCompileTimeoutMs,
  );
  if (
    completed === undefined ||
    completed.spawnError ||
    completed.exitCode !== 0
  ) {
    throw new Error("Windows media launcher compiler failed");
  }
}

export function createWindowsJobCompilerInvocation(
  systemRoot: string,
  sourcePath: string,
  assemblyPath: string,
): WindowsJobCompilerInvocation {
  if (
    !windowsPath.isAbsolute(systemRoot) ||
    !windowsPath.isAbsolute(sourcePath) ||
    !windowsPath.isAbsolute(assemblyPath) ||
    systemRoot.includes("\0") ||
    sourcePath.includes("\0") ||
    assemblyPath.includes("\0")
  ) {
    throw new Error("Windows media launcher compiler paths are invalid");
  }
  return Object.freeze({
    argv: Object.freeze([
      "/nologo",
      "/target:library",
      `/out:${assemblyPath}`,
      sourcePath,
    ]),
    executable: windowsPath.join(
      systemRoot,
      "Microsoft.NET",
      "Framework64",
      "v4.0.30319",
      "csc.exe",
    ),
  });
}

function windowsJobCompilerEnvironment(
  temporaryRoot: string,
  compilerPath: string,
  systemRoot: string,
): Readonly<Record<string, string>> {
  return Object.freeze({
    Path: [
      windowsPath.dirname(compilerPath),
      windowsPath.join(systemRoot, "System32"),
    ].join(";"),
    SystemRoot: systemRoot,
    TEMP: temporaryRoot,
    TMP: temporaryRoot,
    WINDIR: systemRoot,
  });
}

export function createWindowsJobLauncherEnvironment(
  temporaryRoot: string,
  powershellPath: string,
  systemRoot: string,
  trace: boolean,
): Readonly<Record<string, string>> {
  return Object.freeze({
    ...(trace ? { ONEPIX_WINDOWS_JOB_TRACE: "1" } : {}),
    Path: [
      windowsPath.dirname(powershellPath),
      windowsPath.join(systemRoot, "System32"),
    ].join(";"),
    SystemRoot: systemRoot,
    TEMP: temporaryRoot,
    TMP: temporaryRoot,
    WINDIR: systemRoot,
  });
}

export async function waitForWindowsJobCompilerExit(
  child: Pick<ChildProcess, "kill">,
  exit: Promise<ProcessExit>,
  timeoutMs: number,
  settlementMs = forcedTerminationMs,
): Promise<ProcessExit | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<undefined>((resolveTimeout) => {
    timer = setTimeout(() => {
      resolveTimeout(undefined);
    }, timeoutMs);
  });
  const result = await Promise.race([exit, timeout]);
  if (timer !== undefined) {
    clearTimeout(timer);
  }
  if (result !== undefined) {
    return result;
  }
  child.kill();
  if (!(await waitForExitSettlement(exit, settlementMs))) {
    throw new Error("Windows media launcher compiler did not exit");
  }
  return undefined;
}

export async function verifyWindowsJobAssembly(
  preparation: PreparedWindowsJobAssembly,
): Promise<boolean> {
  try {
    ownPreparedWindowsJobAssembly(preparation);
    return true;
  } catch {
    return false;
  }
}

async function removeWindowsJobAssemblyRoot(root: string): Promise<boolean> {
  try {
    await rm(root, {
      force: true,
      maxRetries: 3,
      recursive: true,
      retryDelay: 50,
    });
    return true;
  } catch {
    return false;
  }
}

const defaultMediaProcessSpawn: MediaProcessSpawn = (
  executable,
  argv,
  options,
  preparation,
  binaryInput,
) => {
  if (process.platform === "win32") {
    return spawnWindowsJobProcess(
      executable,
      argv,
      options,
      preparation,
      binaryInput,
    );
  }
  const child = nodeSpawn(executable, argv, {
    cwd: options.cwd,
    detached: options.detached,
    env: options.env,
    shell: options.shell,
    stdio: [...options.stdio],
    windowsHide: options.windowsHide,
  }) as SupervisedChild;
  attachMediaInputCompletion(
    child,
    binaryInput === null
      ? Promise.resolve(true)
      : child.stdin === null
        ? Promise.resolve(false)
        : streamOwnedBinaryInput(child.stdin, binaryInput),
  );
  return child;
};

function spawnWindowsJobProcess(
  executable: string,
  argv: readonly string[],
  options: MediaProcessSpawnOptions,
  preparation: MediaProcessSpawnPreparation,
  binaryInput: Uint8Array | null,
): SupervisedChild {
  const assembly = preparation.assembly;
  if (assembly === undefined) {
    throw new Error("Windows media launcher is not prepared");
  }
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  const traceWindowsJob = process.env.ONEPIX_WINDOWS_JOB_TRACE === "1";
  const powershell = windowsPath.join(
    systemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const temporaryRoot = options.env.TEMP ?? options.env.TMP ?? options.cwd;
  const child = nodeSpawn(
    powershell,
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      createWindowsJobProcessScript(),
    ],
    {
      cwd: options.cwd,
      detached: false,
      env: createWindowsJobLauncherEnvironment(
        temporaryRoot,
        powershell,
        systemRoot,
        traceWindowsJob,
      ),
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  Object.defineProperty(child, windowsJobProcess, {
    configurable: false,
    enumerable: false,
    value: true,
    writable: false,
  });
  const inputCompletion = sendWindowsJobProcessInputAfterReady(
    child,
    createWindowsJobProcessInput(
      assembly,
      executable,
      argv,
      options,
      binaryInput?.byteLength ?? 0,
    ),
    binaryInput,
    traceWindowsJob
      ? (stage) => process.stderr.write(`${stage}\n`)
      : undefined,
  );
  const supervisedChild = child as unknown as SupervisedChild;
  attachMediaInputCompletion(supervisedChild, inputCompletion);
  return supervisedChild;
}

export async function sendWindowsJobProcessInputAfterReady(
  child: ChildProcessByStdio<Writable, Readable, Readable>,
  input: string,
  binaryInput: Uint8Array | null,
  trace?: (stage: string) => void,
): Promise<boolean> {
  if (!(await waitForWindowsJobReady(child))) {
    child.stdin.destroy();
    trace?.("onepix-job-input:failed");
    return false;
  }
  trace?.("onepix-job-input:ready");
  const control = Buffer.from(input, "ascii");
  try {
    const completed = await streamOwnedInput(
      child.stdin,
      control,
      binaryInput,
    );
    trace?.(
      completed
        ? "onepix-job-input:completed"
        : "onepix-job-input:failed",
    );
    return completed;
  } finally {
    control.fill(0);
  }
}

function waitForWindowsJobReady(
  child: ChildProcessByStdio<Writable, Readable, Readable>,
): Promise<boolean> {
  let pending = "";
  return new Promise<boolean>((resolveReady) => {
    let settled = false;
    const finish = (ready: boolean): void => {
      if (settled) return;
      settled = true;
      child.stderr.off("data", onData);
      child.off("close", onClose);
      child.off("error", onError);
      child.stdin.off("close", onInputClose);
      resolveReady(ready);
    };
    const onClose = (): void => finish(false);
    const onError = (): void => finish(false);
    const onInputClose = (): void => finish(false);
    const onData = (chunk: Buffer | string): void => {
      pending += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      if (pending.includes(windowsJobReadyMarker)) {
        finish(true);
      } else {
        pending = pending.slice(-(windowsJobReadyMarker.length - 1));
      }
    };
    child.stderr.on("data", onData);
    child.once("close", onClose);
    child.once("error", onError);
    child.stdin.once("close", onInputClose);
  });
}

export function createWindowsJobProcessInput(
  assembly: WindowsJobAssemblyBytes,
  executable: string,
  argv: readonly string[],
  options: MediaProcessSpawnOptions,
  stdinLength = 0,
): string {
  if (
    !Number.isSafeInteger(stdinLength) ||
    stdinLength < 0 ||
    stdinLength > maxBinaryInputBytes
  ) {
    throw new Error("Windows media launcher stdin length is invalid");
  }
  const encodedEnvelope = Buffer.from(
    JSON.stringify({
      assembly: assembly.base64,
      payload: {
        argv,
        cwd: options.cwd,
        environment: options.env,
        executable,
        stdinLength,
      },
    }),
    "utf8",
  ).toString("base64");
  if (encodedEnvelope.length > maxWindowsJobProcessEnvelopeCharacters) {
    throw new Error("Windows media launcher input is too large");
  }
  return `${encodedEnvelope.length.toString(16).padStart(8, "0")}${encodedEnvelope}`;
}

function attachMediaInputCompletion(
  child: SupervisedChild,
  completion: Promise<boolean>,
): void {
  Object.defineProperty(child, mediaProcessInputCompletion, {
    configurable: false,
    enumerable: false,
    value: completion,
    writable: false,
  });
}

function mediaInputCompletionForChild(
  child: SupervisedChild,
  binaryInput: Uint8Array | null,
): Promise<boolean> {
  const attached = (
    child as SupervisedChild & {
      readonly [mediaProcessInputCompletion]?: Promise<boolean>;
    }
  )[mediaProcessInputCompletion];
  if (attached !== undefined) return attached;
  if (binaryInput === null) return Promise.resolve(true);
  if (child.stdin === null) return Promise.resolve(false);
  return streamOwnedBinaryInput(child.stdin, binaryInput);
}

function streamOwnedBinaryInput(
  destination: Writable,
  binaryInput: Uint8Array,
): Promise<boolean> {
  return streamOwnedInput(destination, null, binaryInput);
}

async function streamOwnedInput(
  destination: Writable,
  control: Uint8Array | null,
  binaryInput: Uint8Array | null,
): Promise<boolean> {
  destination.on("error", () => {});
  try {
    await pipeline(
      Readable.from(ownedInputChunks(control, binaryInput), {
        objectMode: false,
      }),
      destination,
    );
    return true;
  } catch {
    return false;
  }
}

async function* ownedInputChunks(
  control: Uint8Array | null,
  binaryInput: Uint8Array | null,
): AsyncGenerator<Uint8Array> {
  for (const bytes of [control, binaryInput]) {
    if (bytes === null) continue;
    for (let offset = 0; offset < bytes.byteLength; offset += binaryInputChunkBytes) {
      yield bytes.subarray(
        offset,
        Math.min(offset + binaryInputChunkBytes, bytes.byteLength),
      );
    }
  }
}

function isWindowsJobProcess(child: ChildProcess): boolean {
  return (child as ChildProcess & { [windowsJobProcess]?: boolean })[
    windowsJobProcess
  ] === true;
}

export function stripWindowsJobReadyMarker(stderr: string): string {
  for (const suffix of ["\r\n", "\n"]) {
    const line = `${windowsJobReadyMarker}${suffix}`;
    if (stderr.startsWith(line)) {
      return stderr.slice(line.length);
    }
    const embeddedLine = `\n${line}`;
    const markerOffset = stderr.indexOf(embeddedLine);
    if (markerOffset >= 0) {
      return `${stderr.slice(0, markerOffset + 1)}${stderr.slice(
        markerOffset + embeddedLine.length,
      )}`;
    }
  }
  return stderr;
}

async function superviseChild(
  child: SupervisedChild,
  inputCompletion: Promise<boolean>,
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
  const inputFailure = inputCompletion.then<ProcessInputFailure | never>(
    (completed) => completed
      ? new Promise<never>(() => {})
      : Object.freeze({ kind: "input-failure" }),
  );
  const first = await Promise.race([
    exit,
    interruption.promise,
    inputFailure,
  ]);
  interruption.dispose();
  acceptingOutput = false;

  if (first.kind === "input-failure") {
    child.stdin?.destroy();
    let terminationFailed = false;
    try {
      await terminateOwnedProcessTree(child);
    } catch {
      terminationFailed = true;
    }
    if (
      terminationFailed &&
      !(await waitForExitSettlement(
        exit,
        failedTerminationSettlementMs,
      ))
    ) {
      deferCandidateCleanup(
        exit,
        candidates,
        workspaceRoot,
        renameCandidateRoot,
        persistRename,
      );
      return diagnosticFailure(
        request.correlationId,
        "MEDIA_PROCESS_FAILED",
        "Media process termination failed",
      );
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
    return diagnosticFailure(
      request.correlationId,
      "MEDIA_PROCESS_FAILED",
      "Media process input failed",
    );
  }

  if (first.kind === "interruption") {
    child.stdin?.destroy();
    let terminationFailed = false;
    try {
      await terminateOwnedProcessTree(child);
    } catch {
      terminationFailed = true;
    }
    if (
      terminationFailed &&
      !(await waitForExitSettlement(
        exit,
        failedTerminationSettlementMs,
      ))
    ) {
      deferCandidateCleanup(
        exit,
        candidates,
        workspaceRoot,
        renameCandidateRoot,
        persistRename,
      );
      return diagnosticFailure(
        request.correlationId,
        "MEDIA_PROCESS_FAILED",
        "Media process termination failed",
      );
    }
    await exit;
    await inputCompletion;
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
    return interruptionFailure(
      request.correlationId,
      first.reason,
      boundedRedactedText(
        publicMediaProcessStderr(
          child,
          stderr.toDiagnosticString(
            maximumPrivateValueBytes(redactionRoots, request.userText),
          ),
        ),
        request.logBudgetBytes,
        redactionRoots,
        request.userText,
      ),
    );
  }

  const rawOutput = {
    stderr: publicMediaProcessStderr(
      child,
      stderr.toDiagnosticString(
        maximumPrivateValueBytes(redactionRoots, request.userText),
      ),
    ),
    stdout: stdout.toString(),
  };
  const inputCompleted = await inputCompletion;
  if (!first.spawnError && first.exitCode === 0 && inputCompleted) {
    return Object.freeze({
      exitCode: 0,
      ok: true,
      stderr: boundedUtf8Tail(
        Buffer.from(publicMediaProcessStderr(child, stderr.toString())),
        request.logBudgetBytes,
      ),
      stdout: boundedUtf8Tail(
        Buffer.from(rawOutput.stdout),
        request.logBudgetBytes,
      ),
    });
  }

  if (!first.spawnError && first.exitCode === 0) {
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
      "Media process input failed",
    );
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

function publicMediaProcessStderr(
  child: ChildProcess,
  stderr: string,
): string {
  return isWindowsJobProcess(child)
    ? stripWindowsJobReadyMarker(stderr)
    : stderr;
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
  const binaryInput = ownBinaryInput(request.binaryInput);
  try {
    const owned = Object.freeze({
      argv,
      binaryInput,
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
  } catch (error) {
    if (binaryInput !== null) zeroBytes(binaryInput.bytes);
    throw error;
  }
}

function ownBinaryInput(
  value: MediaProcessBinaryInput | undefined,
): OwnedMediaProcessBinaryInput | null {
  if (value === undefined) return null;
  if (
    typeof value !== "object" ||
    value === null ||
    isProxy(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new Error("Media process binary input is invalid");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors);
  const bytesDescriptor = descriptors.bytes;
  const maxBytesDescriptor = descriptors.maxBytes;
  if (
    keys.length !== 2 ||
    bytesDescriptor === undefined ||
    maxBytesDescriptor === undefined ||
    !("value" in bytesDescriptor) ||
    !("value" in maxBytesDescriptor) ||
    !bytesDescriptor.enumerable ||
    !maxBytesDescriptor.enumerable
  ) {
    throw new Error("Media process binary input is invalid");
  }
  const bytes = bytesDescriptor.value as unknown;
  const maxBytes = maxBytesDescriptor.value as unknown;
  if (
    typeof maxBytes !== "number" ||
    !Number.isSafeInteger(maxBytes) ||
    maxBytes <= 0 ||
    maxBytes > maxBinaryInputBytes ||
    isProxy(bytes) ||
    !(bytes instanceof Uint8Array) ||
    Object.getPrototypeOf(bytes) !== Uint8Array.prototype ||
    typedArrayBuffer === undefined ||
    typedArrayByteLength === undefined
  ) {
    throw new Error("Media process binary input is invalid");
  }
  const buffer = Reflect.apply(
    typedArrayBuffer,
    bytes,
    [],
  ) as ArrayBufferLike;
  const byteLength = Reflect.apply(
    typedArrayByteLength,
    bytes,
    [],
  ) as unknown;
  if (
    (typeof SharedArrayBuffer === "function" &&
      buffer instanceof SharedArrayBuffer) ||
    typeof byteLength !== "number" ||
    !Number.isSafeInteger(byteLength) ||
    byteLength <= 0 ||
    byteLength > maxBytes
  ) {
    throw new Error("Media process binary input is invalid");
  }
  const ownedBytes = new Uint8Array(bytes);
  if (ownedBytes.byteLength !== byteLength) {
    zeroBytes(ownedBytes);
    throw new Error("Media process binary input is invalid");
  }
  return Object.freeze({ bytes: ownedBytes, maxBytes });
}

function ownMediaProcessSpawnPreparation(
  value: MediaProcessSpawnPreparation,
): MediaProcessSpawnPreparation {
  if (typeof value !== "object" || value === null) {
    throw new Error("Media process spawn preparation is invalid");
  }
  const redactionRoots = copyStringArray(
    value.redactionRoots,
    "launcher redaction roots",
    4,
  );
  if (redactionRoots.some((root) => !isAbsolute(root))) {
    throw new Error("Media process launcher redaction root is invalid");
  }
  if (value.assembly === undefined) {
    return Object.freeze({ redactionRoots });
  }
  if (redactionRoots.length !== 0) {
    throw new Error("Media process launcher preparation is invalid");
  }
  const assembly = ownWindowsJobAssemblyBytes(value.assembly);
  return Object.freeze({ assembly, redactionRoots });
}

function ownWindowsJobAssemblyBytes(
  value: WindowsJobAssemblyBytes,
): WindowsJobAssemblyBytes {
  if (
    typeof value !== "object" ||
    value === null ||
    typeof value.base64 !== "string" ||
    typeof value.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value.sha256) ||
    typeof value.size !== "number" ||
    !Number.isSafeInteger(value.size) ||
    value.size <= 0 ||
    value.size > maxWindowsJobAssemblyBytes ||
    value.base64.length > Math.ceil(maxWindowsJobAssemblyBytes / 3) * 4 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u
      .test(value.base64)
  ) {
    throw new Error("Media process launcher preparation is invalid");
  }
  const bytes = Buffer.from(value.base64, "base64");
  if (
    bytes.byteLength !== value.size ||
    bytes.toString("base64") !== value.base64 ||
    createHash("sha256").update(bytes).digest("hex") !== value.sha256
  ) {
    throw new Error("Media process launcher preparation is invalid");
  }
  return Object.freeze({
    base64: value.base64,
    sha256: value.sha256,
    size: value.size,
  });
}

function ownPreparedWindowsJobAssembly(
  value: PreparedWindowsJobAssembly,
): PreparedWindowsJobAssembly {
  const owned = ownMediaProcessSpawnPreparation(value);
  if (owned.assembly === undefined) {
    throw new Error("Prepared Windows media launcher is incomplete");
  }
  return owned as PreparedWindowsJobAssembly;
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
  if (request.binaryInput !== null) {
    const pipeInputs = request.argv.filter((argument) => argument === "pipe:0");
    const observedCandidateIsClosed =
      request.executable === "ffprobe" &&
      request.candidatePaths.length === 1 &&
      !request.argv.includes(request.candidatePaths[0]!);
    const candidateOutputIsClosed = request.candidatePaths.length === 0 ||
      observedCandidateIsClosed || (
      request.executable === "ffmpeg" &&
      request.candidatePaths.length === 1 &&
      request.argv.at(-1) === request.candidatePaths[0] &&
      request.argv.at(-2) !== "-i" &&
      request.argv.filter((argument) => argument === request.candidatePaths[0]).length === 1
    );
    if (
      pipeInputs.length !== 1 ||
      !candidateOutputIsClosed
    ) {
      throw new Error("Media process binary input must use only pipe:0");
    }
  }
}

function zeroBytes(bytes: Uint8Array): void {
  Reflect.apply(uint8ArrayFill, bytes, [0]);
}

async function validateWorkspaceRoot(path: string): Promise<string> {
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
  return Object.freeze({
    paths: Object.freeze(canonicalPaths),
    root,
  });
}

async function initializeCandidateHandoff(
  candidates: ValidatedCandidates,
  persistRoot: MediaProcessPersistCandidateRoot,
): Promise<boolean> {
  if (candidates.root === null) {
    return true;
  }
  try {
    await createCandidateQuarantineMarker(candidates.root.canonicalPath);
    await persistRoot(candidates.root.canonicalPath);
    return true;
  } catch {
    return false;
  }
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

function deferCandidateCleanup(
  exit: Promise<ProcessExit>,
  candidates: ValidatedCandidates,
  workspaceRoot: string,
  renameCandidateRoot: MediaProcessRenameCandidateRoot,
  persistRename: MediaProcessPersistQuarantineRename,
): void {
  void exit.then(async () => {
    await cleanupCandidates(
      candidates,
      workspaceRoot,
      renameCandidateRoot,
      persistRename,
    );
  });
}

function waitForExitSettlement(
  exit: Promise<ProcessExit>,
  timeoutMs: number,
): Promise<boolean> {
  return new Promise((resolveSettlement) => {
    let settled = false;
    const finish = (closed: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolveSettlement(closed);
    };
    const timer = setTimeout(() => {
      finish(false);
    }, timeoutMs);
    void exit.then(() => {
      finish(true);
    });
  });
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

export function mediaSyncFileOpenMode(
  platform: NodeJS.Platform = process.platform,
): "r" | "r+" {
  return platform === "win32" ? "r+" : "r";
}

async function syncFile(path: string): Promise<void> {
  const file = await open(path, mediaSyncFileOpenMode());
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
  code: MediaDiagnosticCode,
  detail: string,
  exitCode?: number,
  stderrTail?: string,
): MediaProcessFailure {
  const diagnostic: MediaDiagnostic = {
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
  stderrTail?: string,
): MediaProcessFailure {
  return diagnosticFailure(
    correlationId,
    reason === "cancelled" ? "MEDIA_CANCELLED" : "MEDIA_TIMEOUT",
    reason === "cancelled"
      ? "Media process was cancelled"
      : "Media process timed out",
    undefined,
    stderrTail,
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
