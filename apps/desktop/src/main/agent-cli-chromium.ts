import { createRequire } from "node:module";
import { join } from "node:path";
import { app } from "electron";
import type { StandaloneChromiumLaunchPort } from "@onepix/node-engine/standalone";

export const chromium: StandaloneChromiumLaunchPort = {
  launch(options) {
    const runtimeRoot = app.isPackaged
      ? process.resourcesPath
      : join(app.getAppPath(), "out");
    const loadRuntime = createRequire(join(runtimeRoot, "agent-cli-runtime", "package.json"));
    const playwright = loadRuntime("./playwright-core/index.js") as {
      chromium: StandaloneChromiumLaunchPort;
    };
    return playwright.chromium.launch(options);
  },
};
