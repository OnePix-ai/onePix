import type { MessageBoxOptions } from "electron";
import type { UpdateErrorCode, UpdateStatusV1 } from "@onepix/contracts";
import type { DesktopLocale } from "./application-menu.js";
import type { UpdateCoordinator } from "./update-coordinator.js";

type Updates = Pick<UpdateCoordinator, "get" | "check" | "download" | "restartAndInstall" | "subscribe">;
interface PresentationDependencies {
  readonly updates: Updates;
  readonly inAppReminders?: boolean;
  readonly locale: () => DesktopLocale;
  readonly showDialog: (options: MessageBoxOptions) => Promise<{ response: number }>;
  readonly onError: (error: unknown) => void;
  readonly onDismissReminder?: () => void;
}

const errors: Record<UpdateErrorCode, readonly [string, string]> = {
  NETWORK: ["无法连接更新服务，请检查网络后重试。", "Could not reach the update service. Check your connection and try again."],
  INTEGRITY: ["更新文件校验失败，请重新检查更新。", "The update failed integrity verification. Check for updates again."],
  SIGNATURE: ["更新签名验证失败，无法安装。", "The update signature could not be verified. Installation is blocked."],
  CHANNEL: ["更新版本与当前发布频道不匹配。", "The update does not match this release channel."],
  STATE: ["更新状态已发生变化，请重新检查更新。", "The update state changed. Check for updates again."],
  UNAVAILABLE: ["当前构建无法自动更新。请使用正式签名版本，或从 GitHub Releases 下载新版本安装。", "Updates are unavailable for this build. Use an official signed release, or install a newer version from GitHub Releases."],
};

/** Native menu actions go through the shared update coordinator. */
export class DesktopUpdatePresentation {
  readonly #dependencies: PresentationDependencies;
  readonly #unsubscribe: () => void;
  readonly #offered = new Set<string>();
  #disposed = false;
  #manualCheck: Promise<void> | undefined;
  #tail: Promise<void> = Promise.resolve();
  #pending = 0;
  #manual = false;
  #installing = false;
  #installationRequested = false;
  #previous: UpdateStatusV1;

  constructor(dependencies: PresentationDependencies) {
    this.#dependencies = dependencies;
    this.#previous = dependencies.updates.get();
    this.#unsubscribe = dependencies.updates.subscribe(status => this.#onStatus(status));
    this.#onStatus(dependencies.updates.get());
  }

  checkForUpdates(): Promise<void> {
    if (this.#disposed) return Promise.resolve();
    if (this.#manualCheck !== undefined) return this.#manualCheck;
    // Repeated menu clicks while a prompt is visible must not queue duplicates.
    if (this.#pending > 0) return this.#tail;
    this.#manual = true;
    const operation = this.#enqueue(async () => {
      try {
        const status = await this.#dependencies.updates.check();
        if (!this.#disposed) await this.#present(status, true);
      } finally {
        this.#manual = false;
      }
    });
    this.#manualCheck = operation;
    void operation.then(() => { this.#manualCheck = undefined; });
    return operation;
  }

  about(): Promise<void> {
    return this.#enqueue(async () => {
      const zh = this.#dependencies.locale() === "zh-CN";
      await this.#dependencies.showDialog({
        type: "info", title: zh ? "关于 onePix" : "About onePix", message: "onePix / 一素",
        detail: `${zh ? "版本" : "Version"} ${this.#dependencies.updates.get().current_version}\n\nhttps://github.com/OnePix-ai/onePix`,
        buttons: [zh ? "好" : "OK"], noLink: true,
      });
    });
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#unsubscribe();
  }

  #onStatus(status: UpdateStatusV1): void {
    const previous = this.#previous;
    this.#previous = status;
    if (this.#disposed) return;
    if (this.#installing && (status.state === "ready" || status.state === "deferred")) return;
    if (this.#dependencies.inAppReminders === true &&
      (!this.#installationRequested || status.state !== "error")) return;
    const offer = status.state === "available" || status.state === "ready" || status.state === "deferred";
    const operationFailure = status.state === "error" &&
      (["downloading", "ready", "deferred"].includes(previous.state) || this.#installationRequested);
    if (status.state === "error" || status.state === "deferred") this.#installationRequested = false;
    if ((!offer || (this.#manual && status.state === "available")) && !operationFailure) return;
    if ("version" in status) {
      const key = `${status.state}:${status.version}`;
      if (this.#offered.has(key)) return;
      this.#offered.add(key);
    }
    void this.#enqueue(async () => {
      const current = this.#dependencies.updates.get();
      if (!this.#sameCandidate(status, current)) return;
      await this.#present(current);
    });
  }

  #enqueue(action: () => Promise<void>): Promise<void> {
    this.#pending += 1;
    const operation = this.#tail.then(async () => {
      if (!this.#disposed) await action();
    }).catch(error => { this.#dependencies.onError(error); }).finally(() => { this.#pending -= 1; });
    this.#tail = operation;
    return operation;
  }

  #sameCandidate(expected: UpdateStatusV1, actual: UpdateStatusV1): boolean {
    return expected.state === actual.state &&
      (!("version" in expected) || ("version" in actual && expected.version === actual.version));
  }

  async #present(status: UpdateStatusV1, retryDeferred = false): Promise<void> {
    if (this.#disposed) return;
    const zh = this.#dependencies.locale() === "zh-CN";
    const text = (chinese: string, english: string) => zh ? chinese : english;
    let message: string;
    let detail: string;
    let buttons = [text("好", "OK")];
    const confirm = status.state === "available" || status.state === "ready" || (status.state === "deferred" && retryDeferred);
    switch (status.state) {
      case "available":
        message = text("onePix 新版本已发布", "A new version of onePix is available");
        detail = text(`当前版本 ${status.current_version}，新版本 ${status.version}。是否在后台下载更新？`,
          `Current version: ${status.current_version}. New version: ${status.version}. Download the update in the background?`);
        buttons = [text("更新", "Update"), text("取消", "Cancel")];
        break;
      case "ready":
      case "deferred":
        if (status.state === "deferred" && !retryDeferred) {
          message = text("请在任务结束后安装更新", "Install after your tasks finish");
          detail = text("当前有任务正在执行。更新已就绪，可在任务结束后从设置或菜单再次安装。", "There are active tasks. The update is ready; install it from Settings or the menu after your tasks finish.");
          break;
        }
        // A manual retry rechecks task activity through the coordinator after consent.
        message = text("更新已下载完成", "The update is ready to install");
        if (status.release?.manual_install === true) {
          detail = text(`onePix ${status.version} 的安装包已下载并校验。点击安装更新打开安装包，退出 onePix 后完成安装。`,
            `The onePix ${status.version} installer has been downloaded and verified. Open the installer, then quit onePix before completing the installation.`);
          buttons = [text("安装更新", "Install Update"), text("稍后", "Later")];
        } else {
          detail = text(`onePix ${status.version} 已下载并验证。安装会退出应用并覆盖当前版本，你的源文件和生成媒体会保留。`,
            `onePix ${status.version} has been downloaded and verified. Installation will quit the app and replace the current version. Your source files and generated media will be preserved.`);
          buttons = [text("重启并覆盖安装", "Restart and Install"), text("稍后", "Later")];
        }
        break;
      case "not_available":
        message = text("当前已是最新版本", "onePix is up to date");
        detail = text(`当前版本 ${status.current_version}。`, `Current version: ${status.current_version}.`);
        break;
      case "downloading":
        message = text("正在后台下载更新", "Downloading the update in the background");
        detail = `onePix ${status.version} · ${Math.round(status.percent)}%`;
        break;
      case "error":
        message = text("无法完成更新", "Could not complete the update");
        detail = errors[status.code][zh ? 0 : 1];
        break;
      case "checking":
      case "idle":
        return;
    }
    if ("release" in status && status.release !== undefined) {
      const { published_at, notes } = status.release;
      if (published_at !== undefined) detail += `\n\n${text("发布于", "Released")} ${new Date(published_at).toLocaleDateString(zh ? "zh-CN" : "en-US")}`;
      if (notes) detail += `\n\n${notes}`;
    }
    const { response } = await this.#dependencies.showDialog({
      type: status.state === "error" ? "warning" : "info", title: "onePix", message, detail,
      buttons, defaultId: 0, cancelId: confirm ? 1 : 0, noLink: true,
    });
    if (this.#disposed || !confirm || !this.#sameCandidate(status, this.#dependencies.updates.get())) return;
    if (status.state === "ready" || status.state === "deferred") this.#dependencies.onDismissReminder?.();
    if (response !== 0) return;
    if (status.state === "available") {
      // Do not hold the dialog queue for the duration of the background download.
      void this.#dependencies.updates.download().catch(error => this.#dependencies.onError(error));
    } else {
      this.#installing = true;
      this.#installationRequested = true;
      try {
        const next = await this.#dependencies.updates.restartAndInstall();
        // Own deferral feedback here; error events can also arrive after this command returns.
        if (next.state === "deferred") {
          this.#installationRequested = false;
          await this.#present(next);
        }
      } finally {
        this.#installing = false;
        if (status.release?.manual_install === true) this.#installationRequested = false;
      }
    }
  }
}
