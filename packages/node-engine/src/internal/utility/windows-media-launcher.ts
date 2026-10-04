import { prepareWindowsJobLauncher } from "@onepix/media/node";

export interface WindowsMediaLauncherPrewarmDependencies {
  readonly platform?: NodeJS.Platform;
  readonly prepare?: () => Promise<unknown>;
}

export async function prewarmWindowsMediaLauncher(
  dependencies: WindowsMediaLauncherPrewarmDependencies = {},
): Promise<void> {
  if ((dependencies.platform ?? process.platform) !== "win32") {
    return;
  }
  try {
    await (dependencies.prepare ?? prepareWindowsJobLauncher)();
  } catch {
    return;
  }
}
