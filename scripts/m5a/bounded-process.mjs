import { spawn } from "node:child_process";

const defaultMaximumBytes = 16 * 1024 * 1024;

function validBound(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

export function runM5ABoundedProcess(executable, args, options = {}) {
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
    throw new TypeError("M5A child output limit is invalid");
  }
  const maxInputBytes = options.maxInputBytes ?? defaultMaximumBytes;
  if (!validBound(maxInputBytes)) {
    throw new TypeError("M5A child input limit is invalid");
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
      throw new TypeError("M5A child input is invalid");
    }
    if (inputBytes > maxInputBytes) {
      throw new RangeError("M5A child input exceeds limit");
    }
    input = Buffer.from(inputValue);
  }
  if ((input?.length ?? 0) > maxInputBytes) {
    throw new RangeError("M5A child input exceeds limit");
  }
  const spawnProcess = options.spawnProcess ?? spawn;
  const child = spawnProcess(executable, args, {
    cwd: options.cwd,
    env: options.env,
    shell: false,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });
  const stdout = [];
  const stderr = [];
  let stdoutBytes = 0;
  let stderrBytes = 0;
  let overflow;
  let settled = false;

  return new Promise((resolvePromise, rejectPromise) => {
    const terminateForOverflow = () => {
      if (overflow !== undefined) return;
      overflow = new RangeError("M5A child output exceeds limit");
      child.kill("SIGKILL");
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
      if (settled) return;
      settled = true;
      rejectPromise(error);
    });
    child.once("close", (code, signal) => {
      if (settled) return;
      settled = true;
      if (overflow !== undefined) {
        rejectPromise(overflow);
        return;
      }
      resolvePromise(Object.freeze({
        code,
        signal,
        stderr: Buffer.concat(stderr, stderrBytes),
        stdout: Buffer.concat(stdout, stdoutBytes),
      }));
    });
    if (input !== undefined) child.stdin.end(input);
  });
}
