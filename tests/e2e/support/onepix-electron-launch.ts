import { isAbsolute, join, normalize } from "node:path";

const fixtureMain = join(
  import.meta.dirname,
  "..",
  "fixtures",
  "onepix-home-electron-main.cjs",
);

export function onePixElectronArgs(
  storageRoot: string,
  flags: readonly string[],
): string[] {
  if (
    typeof storageRoot !== "string" ||
    storageRoot.length === 0 ||
    storageRoot.includes("\0") ||
    !isAbsolute(storageRoot) ||
    normalize(storageRoot) !== storageRoot ||
    flags.some((flag) => typeof flag !== "string" || flag.includes("\0"))
  ) {
    throw new TypeError("onePix Electron E2E storage root is invalid");
  }
  return [
    ...flags,
    fixtureMain,
    join(storageRoot, "home"),
    join(storageRoot, "electron-user-data"),
  ];
}
