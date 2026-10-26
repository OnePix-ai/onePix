import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";

const cli = resolve("scripts/check-desktop-javascript.mjs");
const roots: string[] = [];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "onepix-emitted-js-"));
  roots.push(root);
  await writeFile(join(root, "package.json"), JSON.stringify({ type: "module" }));
  for (const [path, source] of Object.entries({
    "main/index.js": "import 'node:fs'; export const ready = true;",
    "main/utility.js": "const events = []; events.push('ready');",
    "preload/index.mjs": "export const preload = true;",
    "renderer/assets/index.js": "export const renderer = true;",
  })) await put(root, path, source);
  return root;
}
async function put(root: string, path: string, source: string) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), source);
}
function check(root: string) {
  return spawnSync(process.execPath, [cli, root], { encoding: "utf8", timeout: 15_000, env: { ...process.env, NODE_OPTIONS: "" } });
}
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

it("fails after-write validation for the actual malformed Utility byte without printing compiled source", async () => {
  const root = await fixture();
  await put(root, "main/utility.js", "const events = [];\n    $ events.push('SECRET_COMPILED_VALUE');");
  const result = check(root);
  expect(result.status).toBe(1);
  expect(result.stderr.trim()).toBe("desktop_javascript_check_failed main/utility.js syntax_invalid");
  expect(result.stderr).not.toContain("SECRET_COMPILED_VALUE");
  expect(result.stdout).toBe("");
});

it("parses valid ESM, CJS, and nested chunks without executing their bodies", async () => {
  const root = await fixture();
  const marker = join(root, "must-not-execute");
  await put(root, "main/chunks/worker.js", `import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'executed'); throw Error('never execute'); export const value = 1;`);
  await put(root, "main/chunks/legacy.cjs", "module.exports = { value: 1 }; throw Error('never execute');");
  await put(root, "renderer/assets/entry.mjs", "export const element = globalThis.document?.createElement('div');");
  await put(root, "renderer/assets/site.css", "this is not JavaScript");
  const result = check(root);
  expect(result.status).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout.trim()).toBe("desktop_javascript_check_passed 7");
  await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
});

it.each(["main/chunks/broken.js", "preload/chunks/broken.cjs", "renderer/assets/broken.js"])("checks every emitted subtree including %s", async path => {
  const root = await fixture();
  await put(root, path, "export const broken = ;");
  const result = check(root);
  expect(result.status).toBe(1);
  expect(result.stderr.trim()).toBe(`desktop_javascript_check_failed ${path} syntax_invalid`);
});

it.each(["file", "directory"] as const)("rejects an output %s symlink before following it outside the emitted tree", async kind => {
  const root = await fixture();
  const outside = await mkdtemp(join(tmpdir(), "onepix-outside-js-"));
  roots.push(outside);
  await put(outside, "secret.js", "SECRET_OUTSIDE_VALUE");
  await symlink(kind === "file" ? join(outside, "secret.js") : outside, join(root, "main", "linked"), kind === "file" ? "file" : "dir");
  const result = check(root);
  expect(result.status).toBe(1);
  expect(result.stderr.trim()).toBe("desktop_javascript_check_failed main/linked output_symlink");
  expect(result.stderr).not.toContain("SECRET_OUTSIDE_VALUE");
});

it("requires every desktop output subtree and a regular output root", async () => {
  const root = await fixture();
  await rm(join(root, "preload"), { recursive: true });
  expect(check(root).stderr.trim()).toBe("desktop_javascript_check_failed preload output_missing");
  const link = `${root}-link`;
  roots.push(link);
  await symlink(root, link, "dir");
  expect(check(link).stderr.trim()).toBe("desktop_javascript_check_failed . output_symlink");
});

it("runs the disk parser only after electron-vite finishes writing the desktop build", async () => {
  const desktop = JSON.parse(await readFile(resolve("apps/desktop/package.json"), "utf8")) as { scripts: { build: string } };
  expect(desktop.scripts.build).toBe("electron-vite build && node ../../scripts/check-desktop-javascript.mjs");
});
