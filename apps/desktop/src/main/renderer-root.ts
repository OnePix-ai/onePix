import { join } from "node:path";

export function resolveRendererRoot(appRoot: string, isPackaged: boolean): string {
  return join(isPackaged ? `${appRoot}.unpacked` : appRoot, "out", "renderer");
}
