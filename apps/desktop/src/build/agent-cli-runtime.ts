import { execFileSync } from "node:child_process";
import { cp, lstat, mkdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { build } from "esbuild";
import { buildNodeRenderHost } from "../../../../scripts/build-node-render-host.mjs";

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
      const source = dirname(engineRequire.resolve("playwright-core/package.json"));
      const playwright = join(output, "playwright-core");
      await mkdir(join(playwright, "lib"), { recursive: true });
      // Preserve the paths used by the pinned local driver. Tool CLIs, browser
      // downloads, and developer dashboards are outside this runtime.
      const files = [
        "LICENSE", "NOTICE", "ThirdPartyNotices.txt", "browsers.json", "index.js", "package.json",
        "lib/bootstrap.js", "lib/coreBundle.js", "lib/utilsBundle.js", "lib/utilsBundle.js.LICENSE",
      ];
      await Promise.all([
        // The caller's Node process cannot load app.asar or Electron bindings.
        // Bundle the same CLI and defer the optional browser driver until render.
        build({
          absWorkingDir: repositoryRoot,
          define: { __ONEPIX_CLI_BUILD_INFO__: JSON.stringify(info), __ONEPIX_CLI_BUILD_VERSION__: JSON.stringify(engineRequire(join(repositoryRoot, "package.json")).version) },
          entryPoints: ["scripts/onepix-agent.mjs"],
          // Keep each module within the package scanner's 4 MiB limit. Place
          // chunks beside the entry so the relative Playwright path still works.
          outdir: output, outExtension: { ".js": ".mjs" },
          splitting: true, minify: true, keepNames: true,
          bundle: true, platform: "node", format: "esm", target: "node22",
          banner: { js: 'import { createRequire as cliRequire } from "node:module"; const require = cliRequire(import.meta.url);' },
          plugins: [{
            name: "onepix-node-cli-chromium",
            setup(plugin) {
              plugin.onResolve({ filter: /^playwright-core$/ }, () => ({ path: "chromium", namespace: "cli" }));
              plugin.onLoad({ filter: /^chromium$/, namespace: "cli" }, () => ({
                contents: 'export const chromium = { launch(options) { return require("./playwright-core/index.js").chromium.launch(options); } };',
              }));
              plugin.onResolve({ filter: /^\.\/playwright-core\/index\.js$/, namespace: "cli" },
                args => ({ path: args.path, external: true }));
            },
          }],
        }),
        buildNodeRenderHost(join(output, "render-host")),
        ...files.map(async name => {
          const path = join(source, name);
          if (!(await lstat(path)).isFile()) throw Error("agent_cli_playwright_asset_not_regular");
          await cp(path, join(playwright, name));
        }),
      ]);
    },
  };
}
