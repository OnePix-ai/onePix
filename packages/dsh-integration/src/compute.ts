import { realpath } from "node:fs/promises";
import { Context } from "@deepseek-ai/cordis";
import { scrubbedParentEnv, type SubprocessOutputRead } from "@deepseek-ai/dsh-subprocess";
import LocalSubprocessRuntime from "@deepseek-ai/dsh-subprocess-local";
import { z } from "zod";

const program = z.object({
  language: z.enum(["shell", "python", "javascript"]),
  code: z.string().max(16_384).refine(code =>
    code.trim() !== "" && !code.includes("\0") && code.isWellFormed() && Buffer.byteLength(code) <= 16_384),
}).strict();

type Program = z.infer<typeof program>;
const python = "/Library/Developer/CommandLineTools/Library/Frameworks/Python3.framework";
const javascript = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc";

// DSH's read-only file policy permits host reads and does not isolate the network.
// Install deny-by-default Seatbelt before consuming any input. Only the chosen
// interpreter can exec. Fork, network, IPC, host data and file writes stay denied.
function profile(language: Program["language"]) {
  return `(version 1)
(deny default)
(import "dyld-support.sb")
(allow process-exec (literal (param "INTERPRETER")))
(allow file-read* file-map-executable
  (literal (param "INTERPRETER"))
  (subpath "/usr/lib")
  (subpath "/System/Library"))
(allow file-read* (literal "/dev/urandom") (literal "/dev/random"))
(allow sysctl-read (sysctl-name-prefix "hw.") (sysctl-name-prefix "kern.os"))
${language === "python" ? `
(allow file-read-metadata (path-ancestors "${python}"))
(allow file-read* file-map-executable (subpath "${python}"))` : ""}`;
}

async function interpreter({ language, code }: Program) {
  switch (language) {
    case "shell":
      return { path: "/bin/bash", args: ["--noprofile", "--norc", "-s"], stdin: code };
    case "python": {
      const path = await realpath(python + "/Versions/Current/Resources/Python.app/Contents/MacOS/Python");
      if (!path.startsWith(python + "/Versions/")) throw Error("unexpected_python_path");
      return { path, args: ["-I", "-S", "-B", "-"], stdin: code };
    }
    case "javascript": {
      const path = await realpath(javascript);
      if (!/^\/(?:System\/Volumes\/Preboot\/Cryptexes\/OS\/)?System\/Library\/Frameworks\/JavaScriptCore\.framework\/Versions\/[A-Z]\/Helpers\/jsc$/u.test(path)) {
        throw Error("unexpected_jsc_path");
      }
      return {
        path, args: ["--useJIT=false", "-e", "const console={log:print}; eval(JSON.parse(readline()))"],
        stdin: JSON.stringify(code) + "\n",
      };
    }
  }
}

// A fixed bootstrap sets hard limits and replaces itself. Model text is
// exclusively on stdin, never in a launcher argument, environment or file.
const bootstrap = [
  "ulimit -t 6", "ulimit -n 64", "ulimit -u 0", "ulimit -c 0", "ulimit -f 0",
  'exec "$@"',
].join(" && ");

// Replacement characters can expand binary output after DSH decodes its byte tail.
function boundedText({ text, lossy }: SubprocessOutputRead) {
  const { read } = new TextEncoder().encodeInto(text, new Uint8Array(8192));
  return { text: text.slice(0, read), lossy: lossy || read < text.length };
}

async function run(ctx: Context, input: Program, signal: AbortSignal) {
  const target = await interpreter(input);
  await ctx.plugin(LocalSubprocessRuntime);
  signal.throwIfAborted();
  const deadline = AbortSignal.timeout(5_000);
  const handle = ctx.subprocess.spawn({
    argv: [
      "/bin/bash", "--noprofile", "--norc", "-c", bootstrap, "compute",
      "/usr/bin/sandbox-exec", "-D", "INTERPRETER=" + target.path, "-p", profile(input.language),
      target.path, ...target.args,
    ],
    cwd: "/",
    env: {
      ...Object.fromEntries(Object.keys(scrubbedParentEnv()).map(name => [name, undefined])),
      PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8",
    },
    stdio: { stdin: { data: target.stdin }, stdout: { maxBytes: 8192 }, stderr: { maxBytes: 8192 } },
    graceMs: 150, signal: AbortSignal.any([signal, deadline]),
  });
  const outcome = await handle.done;
  signal.throwIfAborted();
  const stdout = boundedText(handle.collected.stdout!.readFrom(0));
  const stderr = boundedText(handle.collected.stderr!.readFrom(0));
  if (/^(?:sandbox-exec:|compute: line \d+:)/u.test(stderr.text)) throw Error("sandbox_launch_failed");
  return {
    exit_code: deadline.aborted ? null : outcome.exitCode,
    stdout: stdout.text, stderr: stderr.text,
    truncated: stdout.lossy || stderr.lossy, timed_out: deadline.aborted,
  };
}

/** No unconfined fallback. DSH owns collection, cancellation and process cleanup. */
export async function runIsolatedCompute(input: Program, signal: AbortSignal) {
  signal.throwIfAborted();
  const parsed = program.safeParse(input);
  if (!parsed.success) throw Error("compute_input_invalid");
  if (process.platform !== "darwin") throw Error("compute_sandbox_unavailable");
  const ctx = new Context();
  try {
    try {
      return await run(ctx, parsed.data, signal);
    } finally {
      await ctx.fiber.dispose();
    }
  } catch {
    signal.throwIfAborted();
    throw Error("compute_sandbox_unavailable");
  }
}
