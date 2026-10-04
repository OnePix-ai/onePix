import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const powershell = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";

function fail(message) {
  throw new TypeError(`ReleaseHardening process metrics ${message}`);
}

function positiveInteger(value, label) {
  if (!Number.isSafeInteger(value) || value <= 0) fail(`${label} is invalid`);
  return value;
}

async function defaultRun(command, args) {
  const result = await execFileAsync(command, [...args], {
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
    timeout: 10_000,
    windowsHide: true,
  });
  return { stderr: result.stderr, stdout: result.stdout };
}

function parsePosixProcesses(stdout) {
  return stdout.split(/\r?\n/u).flatMap((line) => {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/u);
    if (match === null) return [];
    const pid = Number(match[1]);
    const parentPid = Number(match[2]);
    return Number.isSafeInteger(pid) && Number.isSafeInteger(parentPid)
      ? [{ command: match[3], parentPid, pid }]
      : [];
  });
}

function parseWindowsProcesses(stdout) {
  let value;
  try {
    value = JSON.parse(stdout);
  } catch {
    fail("Windows process inventory is invalid");
  }
  const candidates = Array.isArray(value) ? value : [value];
  return candidates.map((entry) => ({
    command: entry?.CommandLine ?? "",
    parentPid: entry?.ParentProcessId,
    pid: entry?.ProcessId,
  })).filter(({ command, parentPid, pid }) =>
    typeof command === "string" &&
    Number.isSafeInteger(parentPid) &&
    Number.isSafeInteger(pid)
  );
}

function descendants(processes, rootPid) {
  const owned = new Set([rootPid]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const process of processes) {
      if (owned.has(process.parentPid) && !owned.has(process.pid)) {
        owned.add(process.pid);
        changed = true;
      }
    }
  }
  owned.delete(rootPid);
  return processes.filter(({ pid }) => owned.has(pid));
}

function isUtility(command) {
  return /(?:^|\s)--type=utility(?:\s|$)/u.test(command) &&
    /(?:^|\s)--utility-sub-type=node\.mojom\.NodeService(?:\s|$)/u
      .test(command);
}

export async function listOwnedProcessIds(options) {
  const parentPid = positiveInteger(options?.parentPid, "parent PID");
  const platform = options?.platform;
  const run = options?.run ?? defaultRun;
  let processes;
  if (platform === "darwin") {
    const result = await run("/bin/ps", ["-axo", "pid=,ppid=,command="]);
    processes = parsePosixProcesses(result.stdout);
  } else if (platform === "win32") {
    const script = [
      "$ErrorActionPreference='Stop'",
      "@(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine) | ConvertTo-Json -Compress",
    ].join("; ");
    const result = await run(powershell, [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      script,
    ]);
    processes = parseWindowsProcesses(result.stdout);
  } else {
    fail("platform is unsupported");
  }
  return Object.freeze(descendants(processes, parentPid).map(({ pid }) => pid).sort(
    (left, right) => left - right,
  ));
}

export async function discoverOwnedUtilityPid(options) {
  const parentPid = positiveInteger(options?.parentPid, "parent PID");
  const platform = options?.platform;
  const run = options?.run ?? defaultRun;
  let processes;
  if (platform === "darwin") {
    const result = await run("/bin/ps", ["-axo", "pid=,ppid=,command="]);
    processes = parsePosixProcesses(result.stdout);
  } else if (platform === "win32") {
    const script = [
      "$ErrorActionPreference='Stop'",
      "@(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine) | ConvertTo-Json -Compress",
    ].join("; ");
    const result = await run(powershell, [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      script,
    ]);
    processes = parseWindowsProcesses(result.stdout);
  } else {
    fail("platform is unsupported");
  }
  const utilities = descendants(processes, parentPid).filter(({ command }) =>
    isUtility(command)
  );
  if (utilities.length !== 1) {
    fail(`requires exactly one owned Utility process, found ${utilities.length}`);
  }
  return utilities[0].pid;
}

export async function readOwnedUtilityProcessMetrics(options) {
  const pid = positiveInteger(options?.pid, "Utility PID");
  const platform = options?.platform;
  const run = options?.run ?? defaultRun;
  if (platform === "darwin") {
    const rssResult = await run("/bin/ps", ["-o", "rss=", "-p", String(pid)]);
    const rssKib = Number(rssResult.stdout.trim());
    if (!Number.isSafeInteger(rssKib) || rssKib <= 0) fail("macOS RSS is invalid");
    const handlesResult = await run("/usr/sbin/lsof", [
      "-n",
      "-P",
      "-p",
      String(pid),
    ]);
    const lines = handlesResult.stdout.trim().split(/\r?\n/u).filter(Boolean);
    if (lines.length < 1 || !/^COMMAND\s+PID\s+/u.test(lines[0])) {
      fail("macOS lsof inventory is invalid");
    }
    return Object.freeze({
      active_handles: lines.length - 1,
      pid,
      rss_bytes: rssKib * 1024,
    });
  }
  if (platform === "win32") {
    const script = [
      "$ErrorActionPreference='Stop'",
      `$p=Get-Process -Id ${pid}`,
      "@{Id=$p.Id;WorkingSet64=$p.WorkingSet64;HandleCount=$p.HandleCount} | ConvertTo-Json -Compress",
    ].join("; ");
    const result = await run(powershell, [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      script,
    ]);
    let value;
    try {
      value = JSON.parse(result.stdout);
    } catch {
      fail("Windows Get-Process result is invalid");
    }
    if (
      value?.Id !== pid ||
      !Number.isSafeInteger(value?.WorkingSet64) ||
      value.WorkingSet64 <= 0 ||
      !Number.isSafeInteger(value?.HandleCount) ||
      value.HandleCount < 0
    ) {
      fail("Windows Get-Process result is invalid");
    }
    return Object.freeze({
      active_handles: value.HandleCount,
      pid,
      rss_bytes: value.WorkingSet64,
    });
  }
  fail("platform is unsupported");
}
