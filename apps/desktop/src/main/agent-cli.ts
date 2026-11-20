import { app } from "electron";
import { runNodeCreationCli } from "@onepix/node-engine/cli";
import { nativeFsGuardTarget } from "../native-fs-guard/startup.js";
import { desktopAgentCliPaths } from "./agent-cli-paths.js";

export async function runDesktopAgentCli(args: readonly string[]): Promise<void> {
  const controller = new AbortController();
  const interrupt = () => controller.abort(Error("observation_interrupted"));
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  try {
    const { output, exitCode } = await runNodeCreationCli(args, controller.signal, installation => {
      const { renderAssetsRoot, ...paths } = desktopAgentCliPaths(
        app.getAppPath(), app.isPackaged, process.resourcesPath,
        nativeFsGuardTarget(process.platform, process.arch),
      );
      return {
        ...installation,
        ...paths,
        executionMode: app.isPackaged ? "packaged" : "development",
        ...(installation.render ? {
          render: { ...installation.render, assetsRoot: renderAssetsRoot },
        } : {}),
      };
    });
    process.stdout.write(output, error => app.exit(error ? 13 : exitCode));
  } finally {
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", interrupt);
  }
}
