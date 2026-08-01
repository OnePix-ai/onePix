import { spawn } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";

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

export function createM5AWindowsCleanupScript(rootPid) {
  if (!Number.isSafeInteger(rootPid) || rootPid <= 0) {
    throw new TypeError("M5A Windows process-tree root PID is invalid");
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

export function resolveM5AWindowsCleanupExecutable(
  environment = process.env,
  dependencies = {},
) {
  const systemRoot = environment?.SystemRoot ?? environment?.SYSTEMROOT;
  if (typeof systemRoot !== "string" || !isAbsolute(systemRoot)) {
    throw new TypeError("M5A Windows cleanup executable is invalid");
  }
  const candidate = join(
    systemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const metadata = (dependencies.lstatSync ?? lstatSync)(candidate);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new TypeError("M5A Windows cleanup executable is invalid");
  }
  const executable = (dependencies.realpathSync ?? realpathSync)(candidate);
  if (typeof executable !== "string" || !isAbsolute(executable)) {
    throw new TypeError("M5A Windows cleanup executable is invalid");
  }
  return executable;
}

export function isM5AWindowsCleanupInvocation(args, options) {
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
    args[4] === createM5AWindowsCleanupScript(rootPid);
}

async function forceWindowsTree(pid, options) {
  const executable = options.windowsCleanupExecutable ??
    resolveM5AWindowsCleanupExecutable(options.environment);
  if (typeof executable !== "string" || !isAbsolute(executable)) {
    throw new TypeError("M5A Windows cleanup executable is invalid");
  }
  const cleanup = (options.spawnProcess ?? spawn)(
    executable,
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      createM5AWindowsCleanupScript(pid),
    ],
    { shell: false, stdio: "ignore", windowsHide: true },
  );
  if (!(await waitForClose(cleanup, options.forceTerminationMs))) {
    cleanup.kill("SIGKILL");
    await waitForClose(cleanup, options.forceTerminationMs);
    throw new Error(`M5A Windows process-tree cleanup timed out for root ${pid}`);
  }
  if (cleanup.exitCode !== 0) {
    throw new Error(`M5A Windows process-tree cleanup failed for root ${pid}`);
  }
}

function signalPosixGroup(child, pid, signal, killProcess) {
  try {
    killProcess(-pid, signal);
  } catch (error) {
    if (error?.code !== "ESRCH" && !child.kill(signal)) {
      throw new Error(`M5A cannot send ${signal} to owned process group ${pid}`);
    }
  }
}

export async function terminateM5AProcessTree(child, options = {}) {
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
    if (!rootExited) {
      child.kill();
      if (!immediate) await waitForClose(child, gracefulTerminationMs);
    }
    await forceWindowsTree(pid, { ...options, forceTerminationMs });
    if (!rootExited && !(await waitForClose(child, forceTerminationMs))) {
      throw new Error(`M5A Windows process tree ${pid} did not exit`);
    }
    return;
  }
  if (options.ownedProcessGroup === false) {
    const signal = immediate ? "SIGKILL" : "SIGTERM";
    if (!child.kill(signal) && !childExited(child, rootExited)) {
      throw new Error(`M5A cannot send ${signal} to owned process ${pid}`);
    }
    if (
      !rootExited &&
      !(await waitForClose(
        child,
        immediate ? forceTerminationMs : gracefulTerminationMs,
      ))
    ) {
      if (!child.kill("SIGKILL")) {
        throw new Error(`M5A cannot send SIGKILL to owned process ${pid}`);
      }
      if (!(await waitForClose(child, forceTerminationMs))) {
        throw new Error(`M5A POSIX process ${pid} did not exit after SIGKILL`);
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
  ))) throw new Error(`M5A POSIX process group ${pid} did not exit after SIGKILL`);
}
