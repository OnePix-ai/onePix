import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { app } from "electron";
import { runNodeCreationCli } from "@onepix/node-engine/cli";
import { nativeFsGuardTarget } from "../native-fs-guard/startup.js";
import { desktopAgentCliPaths } from "./agent-cli-paths.js";
import { desktopSafeStorage } from "./desktop-safe-storage.js";
import { createDesktopCliRenderer } from "./cli-render.js";

export async function runDesktopAgentCli(args: readonly string[]): Promise<void> {
  const controller = new AbortController();
  const interrupt = () => controller.abort(Error("observation_interrupted"));
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  try {
    const { output, exitCode } = await runNodeCreationCli(args, controller.signal, {
      createRenderHost: createDesktopCliRenderer,
      bindInstallation(installation) {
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
      },
      async desktopCredentialStorage(onePixRoot) {
        const home = await realpath(app.getPath("home")).catch(() => undefined);
        // A caller-selected data root is independent of the desktop's encrypted store.
        if (home === undefined || onePixRoot !== join(home, ".onepix")) return undefined;
        await app.whenReady();
        try {
          return desktopSafeStorage.isEncryptionAvailable() ? desktopSafeStorage : undefined;
        } catch {
          return undefined;
        }
      },
    });
    process.stdout.write(output, error => app.exit(error ? 13 : exitCode));
  } finally {
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", interrupt);
  }
}
