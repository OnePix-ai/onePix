import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { Plugin } from "esbuild";
import { optionalLoader, packagedRunnerSource, runnerModuleFilter } from "../../../../packages/dsh-integration/packaging.mjs";

export const sealedNative = {
  find: optionalLoader,
  replacement: fileURLToPath(new URL("../../../../packages/dsh-integration/src/sealed-native.ts", import.meta.url)),
};

export const compiledRunner: Plugin = {
  name: "onepix-compiled-runner",
  setup(plugin) {
    plugin.onResolve({ filter: sealedNative.find }, () => ({ path: sealedNative.replacement }));
    plugin.onLoad({ filter: runnerModuleFilter }, async ({ path }) => {
      const source = await readFile(path, "utf8");
      return { contents: packagedRunnerSource(path, source) ?? source, loader: "js" };
    });
  },
};
