import { join, normalize } from "node:path";
import {
  nativeFsGuardTarget,
  resolveNativeFsGuardResourcesRoot,
} from "../native-fs-guard/startup.js";

export function desktopAgentCliPaths(
  appRoot: string,
  isPackaged: boolean,
  packagedResourcesRoot: string,
  target: ReturnType<typeof nativeFsGuardTarget>,
) {
  const repositoryRoot = isPackaged ? packagedResourcesRoot : join(appRoot, "..", "..");
  const resourcesRoot = isPackaged ? packagedResourcesRoot : join(repositoryRoot, "resources");
  const runtimeRoot = isPackaged ? packagedResourcesRoot : join(appRoot, "out");
  return {
    resourcesRoot,
    repositoryRoot,
    nativeFsGuardResourcesRoot: resolveNativeFsGuardResourcesRoot(
      normalize(appRoot), isPackaged, normalize(packagedResourcesRoot), target,
    ),
    documentRuntimeRoot: join(runtimeRoot, "document-runtime"),
    renderAssetsRoot: join(runtimeRoot, "agent-cli-runtime", "render-host"),
  };
}
