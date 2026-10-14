import { posix, win32 } from "node:path";

export type OnePixPathFlavor = "posix" | "win32";

export interface OnePixUserDataLayout {
  readonly agentRoot: string;
  readonly backupsRoot: string;
  readonly batchesRoot: string;
  readonly cacheRoot: string;
  readonly configRoot: string;
  readonly credentialsFile: string;
  readonly dataRoot: string;
  readonly mediaCacheRoot: string;
  readonly projectLeasesRoot: string;
  readonly projectsRoot: string;
  readonly providersBackupFile: string;
  readonly providersFile: string;
  readonly renderStylesRoot: string;
  readonly root: string;
  readonly runtimeRoot: string;
  readonly searchConnectorsBackupFile: string;
  readonly searchConnectorsFile: string;
  readonly searchCredentialsFile: string;
  readonly settingsBackupFile: string;
  readonly settingsFile: string;
  readonly tasksRoot: string;
  readonly voiceCatalogsBackupFile: string;
  readonly voiceCatalogsFile: string;
  readonly workspaceRoot: string;
  readonly workflowMappingsFile: string;
}

export function createOnePixUserDataLayout(
  homeRoot: string,
  flavor: OnePixPathFlavor,
): OnePixUserDataLayout {
  const paths = pathApi(flavor);
  assertAbsoluteNormalized(homeRoot, flavor, "Invalid onePix home root");
  return projectLayout(paths.join(homeRoot, ".onepix"), flavor);
}

export function createOnePixUserDataLayoutFromRoot(
  root: string,
  flavor: OnePixPathFlavor,
): OnePixUserDataLayout {
  assertAbsoluteNormalized(root, flavor, "Invalid onePix data root");
  const paths = pathApi(flavor);
  if (paths.basename(root) !== ".onepix") {
    throw new Error("Invalid onePix data root");
  }
  return projectLayout(root, flavor);
}

export function onePixPathFlavorForPlatform(
  platform: NodeJS.Platform,
): OnePixPathFlavor {
  return platform === "win32" ? "win32" : "posix";
}

function projectLayout(
  root: string,
  flavor: OnePixPathFlavor,
): OnePixUserDataLayout {
  const paths = pathApi(flavor);
  const runtimeRoot = paths.join(root, "runtime-v1");
  const configRoot = paths.join(runtimeRoot, "config");
  const backupsRoot = paths.join(configRoot, "backups");
  const dataRoot = paths.join(runtimeRoot, "data");
  const cacheRoot = paths.join(runtimeRoot, "cache");
  const layout: OnePixUserDataLayout = {
    agentRoot: paths.join(dataRoot, "agent"),
    backupsRoot,
    batchesRoot: paths.join(dataRoot, "batches"),
    cacheRoot,
    configRoot,
    credentialsFile: paths.join(configRoot, "credentials.bin"),
    dataRoot,
    mediaCacheRoot: paths.join(cacheRoot, "media"),
    projectLeasesRoot: paths.join(dataRoot, "project-leases"),
    projectsRoot: paths.join(dataRoot, "projects"),
    providersBackupFile: paths.join(backupsRoot, "providers.json.previous"),
    providersFile: paths.join(configRoot, "providers.json"),
    renderStylesRoot: paths.join(dataRoot, "render-styles"),
    root,
    runtimeRoot,
    searchConnectorsBackupFile: paths.join(backupsRoot, "search-connectors.json.previous"),
    searchConnectorsFile: paths.join(configRoot, "search-connectors.json"),
    searchCredentialsFile: paths.join(configRoot, "search-credentials.bin"),
    settingsBackupFile: paths.join(backupsRoot, "settings.json.previous"),
    settingsFile: paths.join(configRoot, "settings.json"),
    tasksRoot: paths.join(dataRoot, "tasks"),
    voiceCatalogsBackupFile: paths.join(
      backupsRoot,
      "voice-catalogs.json.previous",
    ),
    voiceCatalogsFile: paths.join(configRoot, "voice-catalogs.json"),
    workspaceRoot: paths.join(root, "data", "workspace"),
    workflowMappingsFile: paths.join(dataRoot, "workflow-mappings.json"),
  };

  for (const value of Object.values(layout)) {
    if (value !== root && !isContained(root, value, flavor)) {
      throw new Error("Invalid onePix data root");
    }
  }
  return Object.freeze(layout);
}

function assertAbsoluteNormalized(
  value: string,
  flavor: OnePixPathFlavor,
  message: string,
): void {
  const paths = pathApi(flavor);
  if (
    typeof value !== "string" ||
    value.includes("\u0000") ||
    !paths.isAbsolute(value) ||
    paths.normalize(value) !== value ||
    value === paths.parse(value).root
  ) {
    throw new Error(message);
  }
}

function isContained(
  root: string,
  candidate: string,
  flavor: OnePixPathFlavor,
): boolean {
  const relative = pathApi(flavor).relative(root, candidate);
  return relative.length > 0 && relative !== ".." && !relative.startsWith(`..${pathApi(flavor).sep}`)
    && !pathApi(flavor).isAbsolute(relative);
}

function pathApi(flavor: OnePixPathFlavor): typeof posix | typeof win32 {
  return flavor === "win32" ? win32 : posix;
}
