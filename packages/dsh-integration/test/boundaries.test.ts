import { readFileSync, readdirSync } from "node:fs";
import { resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const owner = "packages/dsh-integration";
function manifest(path: string) {
  return JSON.parse(readFileSync(resolve(root, path, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
  };
}
const upstream = (id: string) => id.startsWith("@deepseek-ai/");

it("uses one pinned DSH release and imports only public browser or server entries", () => {
  const deps = manifest(owner).dependencies!;
  const version = deps["@deepseek-ai/dsh-agent-loop"];
  expect(version).toMatch(/^\d+\.\d+\.\d+(?:-rc\.\d+)?$/u);
  for (const [id, pin] of Object.entries(deps)) {
    if (id.startsWith("@deepseek-ai/dsh-")) expect(pin, id).toBe(version);
  }
  const violations: string[] = [];
  for (const base of ["packages", "apps"]) {
    for (const dir of readdirSync(resolve(root, base), { withFileTypes: true })) {
      if (!dir.isDirectory()) continue;
      const pkg = base + "/" + dir.name;
      const folder = resolve(root, pkg);
      if (!readdirSync(folder).includes("package.json")) continue;
      const deps = Object.keys(manifest(pkg).dependencies ?? {});
      if (pkg !== owner && deps.some(upstream)) violations.push(pkg);
      if (deps.includes("@onepix/dsh-integration") && !["apps/desktop", "packages/node-engine"].includes(pkg)) violations.push(pkg);
      if (deps.includes("@openai/agents")) violations.push(pkg);
      if (!readdirSync(folder).includes("src")) continue;
      const src = resolve(folder, "src");
      for (const name of readdirSync(src, { recursive: true, encoding: "utf8" })) {
        if (!/\.tsx?$/u.test(name)) continue;
        const file = resolve(src, name);
        const source = readFileSync(file, "utf8");
        if (!source.includes("@deepseek-ai/") && !source.includes("@onepix/dsh-integration") && pkg !== owner) continue;
        // Use the package build parser as well as the repository-wide TS import scanner.
        const parsed = buildSync({
          entryPoints: [file], write: false, bundle: true, metafile: true, platform: "neutral", external: ["*"],
        });
        for (const { path: id } of Object.values(parsed.metafile.inputs).flatMap(item => item.imports)) {
          if (upstream(id) && (pkg !== owner || !/^@deepseek-ai\/[\w-]+(?:\/client)?$/u.test(id))) violations.push(relative(root, file));
          if (pkg === owner && name.startsWith("client") && (/^node:|^electron$|^\.\.\//u.test(id) ||
              (upstream(id) && !id.includes("dsh-client-") && id !== "@deepseek-ai/cordis"))) violations.push(name);
          if (id.startsWith("@onepix/dsh-integration") && (!deps.includes("@onepix/dsh-integration") ||
              (pkg === "apps/desktop" && id !== "@onepix/dsh-integration/client"))) violations.push(name);
        }
      }
    }
  }
  expect(violations).toEqual([]);
});
