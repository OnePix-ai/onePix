import type { MenuItemConstructorOptions, OpenDialogOptions } from "electron";

export type DesktopLocale = "en-US" | "zh-CN";

export function resolveDesktopLocale(preference: unknown, languages: readonly string[]): DesktopLocale {
  if (preference === "zh-CN" || preference === "en-US") return preference;
  return languages.some(language => /^zh(?:[-_]|$)/iu.test(language.trim())) ? "zh-CN" : "en-US";
}

export function projectDirectoryPickerOptions(locale: DesktopLocale): OpenDialogOptions {
  const title = locale === "zh-CN" ? "选择项目文件夹" : "Choose project folder";
  // NSOpenPanel displays message in the panel itself. Other systems use title.
  return {
    title,
    message: title,
    buttonLabel: locale === "zh-CN" ? "选择文件夹" : "Choose folder",
    properties: ["openDirectory"],
  };
}

interface MenuActions {
  about(): void;
  checkForUpdates(): void;
}

export function applicationMenuTemplate(
  locale: DesktopLocale,
  platform: NodeJS.Platform,
  actions: MenuActions,
): MenuItemConstructorOptions[] {
  const zh = locale === "zh-CN";
  const text = (chinese: string, english: string) => zh ? chinese : english;
  const role = (nativeRole: MenuItemConstructorOptions["role"], chinese: string, english: string): MenuItemConstructorOptions => ({
    role: nativeRole!, label: text(chinese, english),
  });
  const separator: MenuItemConstructorOptions = { type: "separator" };
  const about: MenuItemConstructorOptions = {
    id: "about", label: text("关于 onePix", "About onePix"), click: actions.about,
  };
  const check: MenuItemConstructorOptions = {
    id: "check-updates", label: text("检查更新…", "Check for Updates…"), click: actions.checkForUpdates,
  };
  const mac = platform === "darwin";
  return [
    ...(mac ? [{ label: "onePix", submenu: [
      about, check, separator,
      role("services", "服务", "Services"), separator,
      role("hide", "隐藏 onePix", "Hide onePix"),
      role("hideOthers", "隐藏其他", "Hide Others"),
      role("unhide", "显示全部", "Show All"), separator,
      role("quit", "退出 onePix", "Quit onePix"),
    ] }] : []),
    { label: text("文件", "File"), submenu: [
      role("close", "关闭窗口", "Close Window"),
      ...(!mac ? [separator, role("quit", "退出 onePix", "Quit onePix")] : []),
    ] },
    { label: text("编辑", "Edit"), submenu: [
      role("undo", "撤销", "Undo"), role("redo", "重做", "Redo"), separator,
      role("cut", "剪切", "Cut"), role("copy", "复制", "Copy"), role("paste", "粘贴", "Paste"),
      role("pasteAndMatchStyle", "粘贴并匹配样式", "Paste and Match Style"),
      role("delete", "删除", "Delete"), role("selectAll", "全选", "Select All"),
    ] },
    { label: text("视图", "View"), submenu: [
      role("resetZoom", "实际大小", "Actual Size"), role("zoomIn", "放大", "Zoom In"),
      role("zoomOut", "缩小", "Zoom Out"), separator,
      role("togglefullscreen", "切换全屏", "Toggle Full Screen"),
    ] },
    { label: text("窗口", "Window"), role: "windowMenu", submenu: [
      role("minimize", "最小化", "Minimize"), role("zoom", "缩放", "Zoom"),
      ...(mac ? [separator, role("front", "前置全部窗口", "Bring All to Front")] : []),
    ] },
    { label: text("帮助", "Help"), role: "help", submenu: mac ? [check] : [about, check] },
  ];
}
