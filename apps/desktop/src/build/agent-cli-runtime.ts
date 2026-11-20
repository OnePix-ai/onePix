import { cp, lstat, mkdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { buildNodeRenderHost } from "../../../../scripts/build-node-render-host.mjs";

export function agentCliRuntimeAssets(repositoryRoot: string, output: string) {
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
