// Exercise published packages in a disposable workspace. This does not change
// a product dependency, the working tree, or any user workspace.
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../packages/dsh-integration/", import.meta.url));
const manifest = JSON.parse(await readFile(join(source, "package.json"), "utf8"));
const target = process.argv[2] ?? manifest.dependencies["@deepseek-ai/dsh-agent-loop"];
if (!/^\d+\.\d+\.\d+(?:-rc\.\d+)?$/u.test(target)) throw Error("Pass one exact DSH version");
for (const key of Object.keys(manifest.dependencies)) {
  if (key.startsWith("@deepseek-ai/dsh-")) manifest.dependencies[key] = target;
}
const cwd = await mkdtemp(join(tmpdir(), "onepix-upgrade-"));
const vendor = fileURLToPath(new URL("../node_modules/", import.meta.url));
const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const cases = ["production-loop.test.ts", "workspace.test.ts", "skills.test.ts", "web.test.ts"];
try {
  await cp(join(source, "src"), join(cwd, "src"), { recursive: true });
  await writeFile(join(cwd, "package.json"), JSON.stringify(manifest));
  await writeFile(join(cwd, "pnpm-workspace.yaml"), [
    "autoInstallPeers: false",
    "packageExtensions:",
    "  '@deepseek-ai/dsh-client-store@" + target + "':",
    "    dependencies:",
    "      zustand: '4.5.7'",
    "      immer: '10.2.0'",
    "",
  ].join("\n"));
  execFileSync(pnpm, ["install", "--ignore-scripts", "--no-frozen-lockfile"], { cwd, stdio: "inherit" });
  await symlink(join(vendor, "vitest"), join(cwd, "node_modules", "vitest"), "junction");
  for (const name of cases) await cp(join(source, "test", name), join(cwd, "test", name));
  execFileSync(process.execPath, [join(vendor, "vitest/vitest.mjs"), "run", "--maxWorkers=1", ...cases], { cwd, stdio: "inherit" });
  console.log("DSH compatibility passed", target);
} finally {
  await rm(cwd, { recursive: true, force: true });
}
