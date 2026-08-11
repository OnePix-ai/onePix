import { spawn } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, win32 } from "node:path";

const windowsCleanupExecutable =
  "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";

function delay(milliseconds) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}

function processGroupExists(pid, platform, killProcess) {
  if (platform === "win32") return false;
  try {
    killProcess(-pid, 0);
    return true;
  } catch (error) {
    return error?.code !== "ESRCH";
  }
}

function childExited(child, rootExited = false) {
  return rootExited || child.exitCode !== null && child.exitCode !== undefined ||
    child.signalCode !== null && child.signalCode !== undefined;
}

async function waitForPosixTree(
  child,
  pid,
  timeoutMs,
  platform,
  killProcess,
  rootExited = false,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (
      childExited(child, rootExited) &&
      !processGroupExists(pid, platform, killProcess)
    ) return true;
    await delay(25);
  }
  return childExited(child, rootExited) &&
    !processGroupExists(pid, platform, killProcess);
}

function waitForClose(child, timeoutMs) {
  if (childExited(child)) return Promise.resolve(true);
  return new Promise((resolveClose) => {
    const finish = (value) => {
      clearTimeout(timer);
      child.removeListener("close", onClose);
      child.removeListener("error", onError);
      resolveClose(value);
    };
    const onClose = () => finish(true);
    const onError = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    child.once("close", onClose);
    child.once("error", onError);
  });
}

export function createPROVIDER_COREWindowsCleanupScript(rootPid) {
  if (!Number.isSafeInteger(rootPid) || rootPid <= 0) {
    throw new TypeError("PROVIDER_CORE Windows process-tree root PID is invalid");
  }
  return `
$ErrorActionPreference = 'Stop'
$owned = [System.Collections.Generic.HashSet[uint32]]::new()
[void]$owned.Add([uint32]${rootPid})
function Expand-OwnedProcesses($processes, $owned) {
  do {
    $changed = $false
    foreach ($candidate in $processes) {
      if ($owned.Contains([uint32]$candidate.ParentProcessId)) {
        if ($owned.Add([uint32]$candidate.ProcessId)) { $changed = $true }
      }
    }
  } while ($changed)
}
for ($round = 0; $round -lt 8; $round++) {
  $processes = @(Get-CimInstance Win32_Process)
  Expand-OwnedProcesses $processes $owned
  foreach ($target in @($processes | Where-Object { $owned.Contains([uint32]$_.ProcessId) })) {
    Stop-Process -Id $target.ProcessId -Force -ErrorAction SilentlyContinue
  }
  Start-Sleep -Milliseconds 100
}
$finalProcesses = @(Get-CimInstance Win32_Process)
$ownedCountBeforeFinal = $owned.Count
Expand-OwnedProcesses $finalProcesses $owned
$remaining = @($finalProcesses | Where-Object { $owned.Contains([uint32]$_.ProcessId) })
foreach ($target in $remaining) {
  Stop-Process -Id $target.ProcessId -Force -ErrorAction SilentlyContinue
}
if (($owned.Count -ne $ownedCountBeforeFinal) -or ($remaining.Count -gt 0)) { exit 1 }
exit 0
`.trim();
}

export function resolvePROVIDER_COREWindowsCleanupExecutable(
  _environment = process.env,
  dependencies = {},
) {
  const candidate = windowsCleanupExecutable;
  const metadata = (dependencies.lstatSync ?? lstatSync)(candidate);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new TypeError("PROVIDER_CORE Windows cleanup executable is invalid");
  }
  const executable = (dependencies.realpathSync ?? realpathSync)(candidate);
  if (
    typeof executable !== "string" ||
    !win32.isAbsolute(executable) ||
    win32.normalize(executable).toLowerCase() !==
      win32.normalize(candidate).toLowerCase()
  ) {
    throw new TypeError("PROVIDER_CORE Windows cleanup executable is invalid");
  }
  return executable;
}

export function isPROVIDER_COREWindowsCleanupInvocation(args, options) {
  if (
    !Array.isArray(args) ||
    args.length !== 5 ||
    args[0] !== "-NoLogo" ||
    args[1] !== "-NoProfile" ||
    args[2] !== "-NonInteractive" ||
    args[3] !== "-Command" ||
    typeof args[4] !== "string" ||
    options === null ||
    typeof options !== "object" ||
    JSON.stringify(Object.keys(options).sort()) !==
      JSON.stringify(["shell", "stdio", "windowsHide"]) ||
    options.shell !== false ||
    options.stdio !== "ignore" ||
    options.windowsHide !== true
  ) return false;
  const match = args[4].match(/\[void\]\$owned\.Add\(\[uint32\]([1-9][0-9]{0,15})\)/u);
  if (match === null) return false;
  const rootPid = Number(match[1]);
  return Number.isSafeInteger(rootPid) &&
    args[4] === createPROVIDER_COREWindowsCleanupScript(rootPid);
}

async function forceWindowsTree(pid, options) {
  const executable = options.windowsCleanupExecutable ??
    resolvePROVIDER_COREWindowsCleanupExecutable(options.environment);
  if (typeof executable !== "string" || !isAbsolute(executable)) {
    throw new TypeError("PROVIDER_CORE Windows cleanup executable is invalid");
  }
  const cleanup = (options.spawnProcess ?? spawn)(
    executable,
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      createPROVIDER_COREWindowsCleanupScript(pid),
    ],
    { shell: false, stdio: "ignore", windowsHide: true },
  );
  if (!(await waitForClose(cleanup, options.forceTerminationMs))) {
    cleanup.kill("SIGKILL");
    await waitForClose(cleanup, options.forceTerminationMs);
    throw new Error(`PROVIDER_CORE Windows process-tree cleanup timed out for root ${pid}`);
  }
  if (cleanup.exitCode !== 0) {
    throw new Error(`PROVIDER_CORE Windows process-tree cleanup failed for root ${pid}`);
  }
}

function signalPosixGroup(child, pid, signal, killProcess) {
  try {
    killProcess(-pid, signal);
  } catch (error) {
    if (error?.code !== "ESRCH" && !child.kill(signal)) {
      throw new Error(`PROVIDER_CORE cannot send ${signal} to owned process group ${pid}`);
    }
  }
}

export async function terminatePROVIDER_COREProcessTree(child, options = {}) {
  const platform = options.platform ?? process.platform;
  const gracefulTerminationMs = options.gracefulTerminationMs ?? 1_500;
  const forceTerminationMs = options.forceTerminationMs ?? 5_000;
  const immediate = options.immediate === true;
  const rootExited = options.rootExited === true;
  if (child.pid === undefined) {
    if (rootExited) return;
    child.kill(immediate ? "SIGKILL" : "SIGTERM");
    if (!immediate && !(await waitForClose(child, gracefulTerminationMs))) {
      child.kill("SIGKILL");
    }
    await waitForClose(child, forceTerminationMs);
    return;
  }
  const pid = child.pid;
  if (platform === "win32") {
    if (childExited(child, rootExited)) return;
    await forceWindowsTree(pid, { ...options, forceTerminationMs });
    if (!(await waitForClose(child, forceTerminationMs))) {
      throw new Error(`PROVIDER_CORE Windows process tree ${pid} did not exit`);
    }
    return;
  }
  if (options.ownedProcessGroup === false) {
    const signal = immediate ? "SIGKILL" : "SIGTERM";
    if (!child.kill(signal) && !childExited(child, rootExited)) {
      throw new Error(`PROVIDER_CORE cannot send ${signal} to owned process ${pid}`);
    }
    if (
      !rootExited &&
      !(await waitForClose(
        child,
        immediate ? forceTerminationMs : gracefulTerminationMs,
      ))
    ) {
      if (!child.kill("SIGKILL")) {
        throw new Error(`PROVIDER_CORE cannot send SIGKILL to owned process ${pid}`);
      }
      if (!(await waitForClose(child, forceTerminationMs))) {
        throw new Error(`PROVIDER_CORE POSIX process ${pid} did not exit after SIGKILL`);
      }
    }
    return;
  }
  const killProcess = options.killProcess ?? process.kill.bind(process);
  if (!immediate) {
    signalPosixGroup(child, pid, "SIGTERM", killProcess);
    if (await waitForPosixTree(
      child,
      pid,
      gracefulTerminationMs,
      platform,
      killProcess,
      rootExited,
    )) return;
  }
  signalPosixGroup(child, pid, "SIGKILL", killProcess);
  if (!(await waitForPosixTree(
    child,
    pid,
    forceTerminationMs,
    platform,
    killProcess,
    rootExited,
  ))) throw new Error(`PROVIDER_CORE POSIX process group ${pid} did not exit after SIGKILL`);
}
