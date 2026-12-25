import { describe, expect, it, vi } from "vitest";
import type { MenuItemConstructorOptions } from "electron";
import { applicationMenuTemplate, projectDirectoryPickerOptions, resolveDesktopLocale } from "../src/main/application-menu.js";

const children = (item: MenuItemConstructorOptions | undefined) => item?.submenu as MenuItemConstructorOptions[];
describe("localized application menu", () => {
  it("tracks the current app language in the native project picker and opens folders only", () => {
    expect(projectDirectoryPickerOptions("zh-CN")).toEqual({
      title: "选择项目文件夹", buttonLabel: "选择文件夹", message: "选择项目文件夹", properties: ["openDirectory"],
    });
    expect(projectDirectoryPickerOptions("en-US")).toEqual({
      title: "Choose project folder", buttonLabel: "Choose folder", message: "Choose project folder", properties: ["openDirectory"],
    });
  });
  it("respects the saved language and resolves Chinese system locales", () => {
    expect(resolveDesktopLocale("en-US", ["zh-CN"])).toBe("en-US");
    expect(resolveDesktopLocale("zh-CN", ["en-US"])).toBe("zh-CN");
    expect(resolveDesktopLocale("system", ["zh-TW"])).toBe("zh-CN");
    expect(resolveDesktopLocale(undefined, ["en-US"])).toBe("en-US");
  });
  it("localizes all standard menu labels while retaining native roles and actions", () => {
    const about = vi.fn(), checkForUpdates = vi.fn();
    const menu = applicationMenuTemplate("zh-CN", "darwin", { about, checkForUpdates });
    expect(menu.map(item => item.label)).toEqual(["onePix", "文件", "编辑", "视图", "窗口", "帮助"]);
    const app = children(menu[0]);
    app.find(item => item.id === "about")?.click?.({} as never, undefined, {} as never);
    app.find(item => item.id === "check-updates")?.click?.({} as never, undefined, {} as never);
    expect(about).toHaveBeenCalledOnce(); expect(checkForUpdates).toHaveBeenCalledOnce();
    expect(app.find(item => item.role === "quit")?.label).toBe("退出 onePix");
    expect(children(menu[2]).find(item => item.role === "copy")?.label).toBe("复制");
    const english = applicationMenuTemplate("en-US", "darwin", { about, checkForUpdates });
    expect(english[1]?.label).toBe("File");
    expect(children(english[0]).find(item => item.id === "check-updates")?.label).toBe("Check for Updates…");
  });
  it.each(["win32", "linux"] as const)("exposes About and updates on %s without macOS-only items", platform => {
    const menu = applicationMenuTemplate("en-US", platform, { about: vi.fn(), checkForUpdates: vi.fn() });
    const help = children(menu.find(item => item.label === "Help"));
    expect(help.map(item => item.id)).toEqual(["about", "check-updates"]);
    expect(children(menu[0]).some(item => item.role === "quit")).toBe(true);
  });
});
