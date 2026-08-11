import { spawn } from "node:child_process";

import { terminatePROVIDER_COREProcessTree } from "./process-tree.mjs";

const defaultMaximumBytes = 16 * 1024 * 1024;

function validBound(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

export function runPROVIDER_COREBoundedProcess(executable, args, options = {}) {
  const maxStdoutBytes =
    options.maxStdoutBytes ?? defaultMaximumBytes;
  const maxStderrBytes =
    options.maxStderrBytes ?? defaultMaximumBytes;
  const maxTotalBytes =
    options.maxTotalBytes ?? defaultMaximumBytes;
  if (
    !validBound(maxStdoutBytes) ||
    !validBound(maxStderrBytes) ||
    !validBound(maxTotalBytes)
  ) {
    throw new TypeError("PROVIDER_CORE child output limit is invalid");
  }
  const maxInputBytes = options.maxInputBytes ?? defaultMaximumBytes;
  const timeoutMs = options.timeoutMs ?? 15 * 60 * 1_000;
  const gracefulTerminationMs = options.gracefulTerminationMs ?? 1_500;
  const forceTerminationMs = options.forceTerminationMs ?? 5_000;
  if (
    !validBound(maxInputBytes) ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    !Number.isSafeInteger(gracefulTerminationMs) ||
    gracefulTerminationMs < 0 ||
    !Number.isSafeInteger(forceTerminationMs) ||
    forceTerminationMs < 1
  ) {
    throw new TypeError("PROVIDER_CORE child input limit is invalid");
  }
  const inputValue = options.input;
  let input;
  if (inputValue !== undefined) {
    const inputBytes = typeof inputValue === "string"
      ? Buffer.byteLength(inputValue)
      : Buffer.isBuffer(inputValue) || ArrayBuffer.isView(inputValue)
        ? inputValue.byteLength
        : undefined;
    if (inputBytes === undefined) {
      throw new TypeError("PROVIDER_CORE child input is invalid");
    }
    if (inputBytes > maxInputBytes) {
      throw new RangeError("PROVIDER_CORE child input exceeds limit");
    }
    input = Buffer.from(inputValue);
  }
  if ((input?.length ?? 0) > maxInputBytes) {
    throw new RangeError("PROVIDER_CORE child input exceeds limit");
  }
  const spawnProcess = options.spawnProcess ?? spawn;
  const child = spawnProcess(executable, args, {
    cwd: options.cwd,
    detached: (options.platform ?? process.platform) !== "win32",
    env: options.env,
    shell: false,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  const stdout = [];
  const stderr = [];
  let stdoutBytes = 0;
  let stderrBytes = 0;
  let overflow;
  let settled = false;

  return new Promise((resolvePromise, rejectPromise) => {
    let terminating = false;
    const terminate = async (error, immediate = false) => {
      if (terminating || settled) return;
      terminating = true;
      clearTimeout(deadline);
      try {
        await (options.terminateProcessTree ?? terminatePROVIDER_COREProcessTree)(child, {
          forceTerminationMs,
          gracefulTerminationMs,
          immediate,
          platform: options.platform ?? process.platform,
        });
      } catch (cleanupError) {
        settled = true;
        rejectPromise(new AggregateError([error, cleanupError], error.message));
        return;
      }
      if (!settled) {
        settled = true;
        rejectPromise(error);
      }
    };
    const terminateForOverflow = () => {
      if (overflow !== undefined) return;
      overflow = new RangeError("PROVIDER_CORE child output exceeds limit");
      void terminate(overflow, true);
    };
    const collect = (target, kind, chunk) => {
      if (overflow !== undefined) return;
      const bytes = Buffer.from(chunk);
      const nextStdout = stdoutBytes + (kind === "stdout" ? bytes.length : 0);
      const nextStderr = stderrBytes + (kind === "stderr" ? bytes.length : 0);
      if (
        nextStdout > maxStdoutBytes ||
        nextStderr > maxStderrBytes ||
        nextStdout + nextStderr > maxTotalBytes
      ) {
        terminateForOverflow();
        return;
      }
      stdoutBytes = nextStdout;
      stderrBytes = nextStderr;
      target.push(bytes);
      options.onChunk?.(kind, bytes);
    };
    child.stdout.on("data", (chunk) => collect(stdout, "stdout", chunk));
    child.stderr.on("data", (chunk) => collect(stderr, "stderr", chunk));
    child.once("error", (error) => {
      if (settled || terminating) return;
      clearTimeout(deadline);
      settled = true;
      rejectPromise(error);
    });
    child.once("close", (code, signal) => {
      if (settled || terminating) return;
      clearTimeout(deadline);
      if (overflow !== undefined) {
        settled = true;
        rejectPromise(overflow);
        return;
      }
      const result = Object.freeze({
        code,
        signal,
        stderr: Buffer.concat(stderr, stderrBytes),
        stdout: Buffer.concat(stdout, stdoutBytes),
      });
      if (child.pid === undefined) {
        settled = true;
        resolvePromise(result);
        return;
      }
      if ((options.platform ?? process.platform) === "win32") {
        settled = true;
        resolvePromise(result);
        return;
      }
      terminating = true;
      void (async () => {
        try {
          await (options.terminateProcessTree ?? terminatePROVIDER_COREProcessTree)(child, {
            forceTerminationMs,
            gracefulTerminationMs,
            platform: options.platform ?? process.platform,
            rootExited: true,
          });
        } catch (cleanupError) {
          settled = true;
          rejectPromise(cleanupError);
          return;
        }
        settled = true;
        resolvePromise(result);
      })();
    });
    const deadline = setTimeout(() => {
      void terminate(new Error("PROVIDER_CORE child phase deadline exceeded"));
    }, timeoutMs);
    if (input !== undefined) child.stdin.end(input);
  });
}
