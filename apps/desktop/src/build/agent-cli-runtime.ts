import { execFileSync } from "node:child_process";
import { lstat, mkdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { build } from "esbuild";
import { hostPackageMetadata } from "../../../../packages/dsh-integration/packaging.mjs";
import { compiledRunner } from "./compiled-runner.js";

export function cliBuildInfo(repositoryRoot: string) {
  let build_commit: string | null = null;
  try {
    const sha = execFileSync("git", ["rev-parse","--verify","HEAD"], {
      cwd:repositoryRoot, encoding:"utf8", stdio:["ignore","pipe","ignore"], timeout:3000,
    }).trim();
    if (/^[a-f0-9]{40}$/.test(sha)) build_commit = sha;
  } catch { /* Source archives may have no Git metadata. */ }
  const epoch = Number(process.env.SOURCE_DATE_EPOCH);
  const timestamp = Number.isSafeInteger(epoch) && epoch >= 0 && epoch <= 8.64e12 ? epoch*1000 : Date.now();
  return {build_commit, build_time:new Date(timestamp).toISOString()};
}

export function agentCliRuntimeAssets(repositoryRoot: string, output: string, info = cliBuildInfo(repositoryRoot)) {
  return {
    name: "onepix-agent-cli-runtime",
    async closeBundle() {
      const stat = await lstat(output).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      });
      if (stat?.isSymbolicLink()) throw Error("agent_cli_runtime_output_symlink");
      await rm(output, { recursive: true, force: true });

      const engineRequire = createRequire(join(repositoryRoot, "packages/node-engine/package.json"));
      const harness = join(output, "harness");
      await mkdir(join(harness, "lib"), { recursive: true });
      await Promise.all([
        writeFile(join(harness, "package.json"), hostPackageMetadata(repositoryRoot)),
        build({
          absWorkingDir: repositoryRoot,
          entryPoints: [engineRequire.resolve("@onepix/dsh-integration")],
          outfile: join(harness, "lib", "host.js"),
          plugins: [compiledRunner],
          bundle: true, platform: "node", format: "esm", target: "node22", minify: true, keepNames: true,
        }),
        // The caller's Node process cannot load app.asar or Electron bindings.
        // Native styles use the verified worker shipped in the document runtime.
        build({
          absWorkingDir: repositoryRoot,
          define: { __ONEPIX_CLI_BUILD_INFO__: JSON.stringify(info), __ONEPIX_CLI_BUILD_VERSION__: JSON.stringify(engineRequire(join(repositoryRoot, "package.json")).version) },
          entryPoints: ["scripts/onepix-agent.mjs"],
          outdir: output, outExtension: { ".js": ".mjs" },
          splitting: true, minify: true, keepNames: true,
          bundle: true, platform: "node", format: "esm", target: "node22",
          banner: { js: 'import { createRequire as cliRequire } from "node:module"; const require = cliRequire(import.meta.url);' },
          plugins: [{
            name: "onepix-cli-host",
            setup(plugin) {
              plugin.onResolve({ filter: /^@onepix\/dsh-integration$/ }, () => ({
                path: "./harness/lib/host.js", external: true,
              }));
            },
          }],
        }),
      ]);
    },
  };
}
