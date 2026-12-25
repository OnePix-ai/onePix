import LocalSubprocessRuntime from "@deepseek-ai/dsh-subprocess-local";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as dsh from "../src/index.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const compute = (language: "shell" | "python" | "javascript", code: string, signal = new AbortController().signal) =>
  dsh.runIsolatedCompute({ language, code }, signal);

it("refuses oversized, empty, or malformed programs before DSH dispatch", async () => {
  const spawn = vi.spyOn(LocalSubprocessRuntime.prototype, "spawn");
  for (const input of [
    { language: "shell", code: "   " },
    { language: "shell", code: "echo \0" },
    { language: "python", code: "素".repeat(6_000) },
    { language: "shell", code: "pwd", cwd: "/tmp" },
    { language: "bash", code: "pwd" },
  ]) {
    await expect(dsh.runIsolatedCompute(input as Parameters<typeof dsh.runIsolatedCompute>[0], new AbortController().signal))
      .rejects.toThrow("compute_input_invalid");
  }
  await expect(compute("shell", "echo 10", AbortSignal.abort(Error("cancelled")))).rejects.toThrow("cancelled");
  expect(spawn).not.toHaveBeenCalled();
});

it("does not retry an unavailable sandbox or disclose a host diagnostic", async () => {
  const spawn = vi.spyOn(LocalSubprocessRuntime.prototype, "spawn").mockImplementation(() => {
    throw Error("private host path");
  });
  vi.stubEnv("UNRELATED_SESSION_DATA", "private");
  const script = "echo 'user input'";
  await expect(compute("shell", script)).rejects.toThrow(/^compute_sandbox_unavailable$/u);
  if (process.platform !== "darwin") {
    expect(spawn).not.toHaveBeenCalled();
    return;
  }
  expect(spawn).toHaveBeenCalledTimes(1);
  const [spec] = spawn.mock.calls[0]!;
  expect(spec.argv).toContain("/usr/bin/sandbox-exec");
  expect(spec.argv.join(" ")).not.toContain(script);
  expect(spec.cwd).toBe("/");
  expect(spec.env?.UNRELATED_SESSION_DATA).toBeUndefined();
  expect(spec.stdio.stdout).toEqual({ maxBytes: 8192 });
  expect(spec.stdio.stderr).toEqual({ maxBytes: 8192 });
});

// Restricted CI/macOS automation can deny installation of a nested Seatbelt profile.
// Run these probes on an ordinary macOS host with Command Line Tools installed.
describe.runIf(process.platform === "darwin" && process.env.ONEPIX_VERIFY_SEATBELT === "1")("macOS isolated compute", () => {
  it.each([
    ["shell", "echo $((6 * 7))"],
    ["python", "import math; print(math.prod([6, 7]))"],
    ["javascript", "console.log(6 * 7)"],
  ] as const)("executes %s through the system sandbox", async (language, code) => {
    expect(await compute(language, code)).toEqual({
      exit_code: 0, stdout: "42\n", stderr: "", truncated: false, timed_out: false,
    });
  });

  it("blocks file reads, creation, process creation, network access and ambient credentials", async () => {
    vi.stubEnv("UNRELATED_SESSION_DATA", "private");
    const probe = await compute("python", `
import os, socket
assert "UNRELATED_SESSION_DATA" not in os.environ
for operation in [
    lambda: open("/private/etc/hosts"),
    lambda: open("/tmp/onepix-compute-denied", "x"),
    lambda: socket.socket().bind(("127.0.0.1", 0))
]:
    try:
        operation()
    except PermissionError:
        continue
    raise RuntimeError("unexpected authority")
try:
    os.fork()
except (BlockingIOError, PermissionError):
    pass
else:
    raise RuntimeError("unexpected process creation")
print("isolated")`);
    expect(probe).toMatchObject({ exit_code: 0, stdout: "isolated\n", stderr: "" });
  });

  it("does not expand malformed binary output beyond the UTF-8 budget", async () => {
    const result = await compute("python", "import sys; sys.stdout.buffer.write(b'\\xff'*8192)");
    expect(result.exit_code).toBe(0);
    expect(Buffer.byteLength(result.stdout)).toBeLessThanOrEqual(8192);
    expect(result.truncated).toBe(true);
  });

  it("preserves caller cancellation while the interpreter is running", async () => {
    const controller = new AbortController();
    const reason = Error("stop task");
    const timer = setTimeout(() => controller.abort(reason), 150);
    try {
      await expect(compute("shell", "while :; do :; done", controller.signal)).rejects.toBe(reason);
    } finally {
      clearTimeout(timer);
    }
  });

  it("limits both streams without spill files, preserves failures and terminates on deadline", async () => {
    const output = await compute("python", 'import sys; print("a"*10000); print("b"*10000,file=sys.stderr); sys.exit(3)');
    expect(output).toMatchObject({ truncated: true, exit_code: 3, timed_out: false });
    expect(output.stdout).toHaveLength(8192);
    expect(output.stderr).toHaveLength(8192);
    expect(await compute("shell", "while :; do :; done")).toMatchObject({ timed_out: true, exit_code: null });
  });
});
