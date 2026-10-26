import { spawnSync } from "node:child_process";
import { lstat, readdir } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

// Parse the bytes on disk after all bundler hooks finish. --check never runs a
// module body, resolves its imports, or loads Electron/provider dependencies.
const output = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), "../apps/desktop/out"));
class CheckFailure extends Error {
  constructor(path, kind) { super(kind); this.path = path; this.kind = kind; }
}
const fail = (path, kind) => { throw new CheckFailure(path, kind); };
const displayPath = path => (relative(output, path).split(sep).join("/") || ".").replace(/[\x00-\x1f\x7f]/gu, "?").slice(0, 256);
async function stat(path) {
  const entry = await lstat(path).catch(error => fail(path, error?.code === "ENOENT" ? "output_missing" : "output_unavailable"));
  if (entry.isSymbolicLink()) fail(path, "output_symlink");
  return entry;
}
async function collect(path) {
  const entry = await stat(path);
  if (!entry.isDirectory()) fail(path, "output_not_directory");
  const names = await readdir(path).catch(() => fail(path, "output_unavailable"));
  const files = [];
  for (const name of names.sort()) {
    const child = join(path, name), item = await stat(child);
    if (item.isDirectory()) files.push(...await collect(child));
    else if (!item.isFile()) fail(child, "output_not_regular");
    else if (/\.(?:js|mjs|cjs)$/u.test(name)) files.push(child);
  }
  return files;
}
try {
  if (process.argv.length > 3) fail(output, "invalid_arguments");
  if (!(await stat(output)).isDirectory()) fail(output, "output_not_directory");
  const files = [];
  for (const subtree of ["main", "preload", "renderer"]) {
    const directory = join(output, subtree), emitted = await collect(directory);
    if (!emitted.length) fail(directory, "output_empty");
    files.push(...emitted);
  }
  for (const file of files) {
    // Ignore parser stderr: it includes compiled source lines. Report only the
    // generated relative file and a finite failure kind to the build caller.
    const result = spawnSync(process.execPath, ["--check", file], {
      stdio: "ignore", timeout: 10_000, env: { ...process.env, NODE_OPTIONS: "" },
    });
    if (result.error || result.signal || result.status !== 0) fail(file, result.status === 1 && !result.error && !result.signal ? "syntax_invalid" : "parser_failed");
  }
  process.stdout.write(`desktop_javascript_check_passed ${files.length}\n`);
} catch (error) {
  const path = error instanceof CheckFailure ? displayPath(error.path) : ".";
  const kind = error instanceof CheckFailure ? error.kind : "check_unavailable";
  process.stderr.write(`desktop_javascript_check_failed ${path} ${kind}\n`);
  process.exitCode = 1;
}
