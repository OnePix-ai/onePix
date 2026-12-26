import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { app } from "electron";
import { runNodeCreationCli } from "@onepix/node-engine/cli";
import { nativeFsGuardTarget } from "../native-fs-guard/startup.js";
import { desktopAgentCliPaths } from "./agent-cli-paths.js";
import { openCliCredentialStorage } from "./local-credential-storage.js";

export async function runDesktopAgentCli(args: readonly string[]): Promise<void> {
  const controller = new AbortController();
  const interrupt = () => controller.abort(Error("observation_interrupted"));
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  try {
    const { output, exitCode } = await runNodeCreationCli(args, controller.signal, {
      bindInstallation(installation) {
        const paths = desktopAgentCliPaths(
          app.getAppPath(), app.isPackaged, process.resourcesPath,
          nativeFsGuardTarget(process.platform, process.arch),
        );
        return {
          ...installation,
          ...paths,
          executionMode: app.isPackaged ? "packaged" : "development",
        };
      },
      async desktopCredentialStorage(onePixRoot, configRoot) {
        const home = await realpath(app.getPath("home")).catch(() => undefined);
        // A caller-selected data root is independent of the desktop's encrypted store.
        if (home === undefined || onePixRoot !== join(home, ".onepix")) return undefined;
        return openCliCredentialStorage(configRoot);
      },
      async desktopBrowser(source, signal) {
        await app.whenReady();
        signal.throwIfAborted();
        const { openProjectBrowser } = await import("./project-browser.js");
        signal.throwIfAborted();
        const browser = await openProjectBrowser(source, { signal });
        await browser.closed;
      },
      async desktopSearch(onePixRoot, configRoot, agentRoot, backupsRoot) {
        const { openDesktopCliSearch } = await import("./agent-cli-search.js");
        return openDesktopCliSearch(app.getPath("home"), onePixRoot, configRoot, agentRoot, backupsRoot);
      },
    });
    process.stdout.write(output, error => app.exit(error ? 13 : exitCode));
  } finally {
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", interrupt);
  }
}
