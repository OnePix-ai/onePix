import { BrowserWindow } from "electron";

import type { RenderBrowserWindowLike, RenderBrowserWindowOptions } from "./create-render-window.js";

export function createElectronRenderBrowserWindow(
  options: RenderBrowserWindowOptions,
): RenderBrowserWindowLike {
  return new BrowserWindow(
    options as unknown as Electron.BrowserWindowConstructorOptions,
  ) as unknown as RenderBrowserWindowLike;
}
