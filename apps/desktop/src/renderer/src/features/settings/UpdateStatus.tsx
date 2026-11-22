import { Download, RefreshCw, RotateCcw } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import type { UpdateErrorCode, UpdateStatusV1 } from "@onepix/contracts";

import { useI18n } from "../../localization/LocaleProvider.js";
import type { MessageKey, Translate } from "../../localization/core.js";

type UpdateApi = Window["onePix"]["updates"];
type UpdateAction = "check" | "download" | "install" | "retry";

interface UpdateStatusProps {
  readonly api: UpdateApi;
}

const errorMessages: Readonly<Record<UpdateErrorCode, MessageKey>> = {
  CHANNEL: "updates.error.CHANNEL",
  INTEGRITY: "updates.error.INTEGRITY",
  NETWORK: "updates.error.NETWORK",
  SIGNATURE: "updates.error.SIGNATURE",
  STATE: "updates.error.STATE",
  UNAVAILABLE: "updates.error.UNAVAILABLE",
};

function boundedPercent(percent: number): number {
  return Math.min(100, Math.max(0, percent));
}

function messageFor(status: UpdateStatusV1, t: Translate): string {
  switch (status.state) {
    case "idle":
      return t("updates.state.idle");
    case "checking":
      return t("updates.state.checking");
    case "not_available":
      return t("updates.state.notAvailable");
    case "available":
      return t("updates.state.available", { version: status.version });
    case "downloading":
      return t("updates.state.downloading", {
        percent: Math.round(boundedPercent(status.percent)),
        version: status.version,
      });
    case "ready":
      return t(status.release?.manual_install === true
        ? "updates.state.installerReady"
        : "updates.state.ready", { version: status.version });
    case "deferred":
      return t("updates.state.deferred", { version: status.version });
    case "error":
      return t(errorMessages[status.code]);
  }
}

function actionFor(status: UpdateStatusV1): UpdateAction | undefined {
  switch (status.state) {
    case "idle":
      return "check";
    case "not_available":
      return "check";
    case "available":
      return status.release?.automatic_download === true ? undefined : "download";
    case "ready":
    case "deferred":
      return "install";
    case "error":
      return status.retryable ? "retry" : undefined;
    case "checking":
    case "downloading":
      return undefined;
  }
}

function actionLabel(
  status: UpdateStatusV1,
  action: UpdateAction,
  t: Translate,
): string {
  if (action === "retry") return t("common.retry");
  if (action === "download") return t("updates.action.download");
  if (action === "install") {
    return t((status.state === "ready" || status.state === "deferred") &&
      (status.release?.manual_install === true || status.release?.automatic_download === true)
      ? "updates.action.installUpdate"
      : "updates.action.install");
  }
  return status.state === "not_available"
    ? t("updates.action.checkAgain")
    : t("updates.action.check");
}

export function UpdateStatus({ api }: UpdateStatusProps): React.JSX.Element {
  const { t, locale } = useI18n();
  const headingId = useId();
  const mounted = useRef(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<UpdateStatusV1>();

  useEffect(() => {
    let active = true;
    let eventSeen = false;
    let subscriptionReady = false;
    let unsubscribe = (): void => undefined;
    mounted.current = true;
    try {
      const dispose = api.subscribe((next) => {
        if (!active) return;
        eventSeen = true;
        setLoadFailed(false);
        setStatus(next);
      });
      if (typeof dispose !== "function") throw new TypeError("Update subscription failed");
      unsubscribe = dispose;
      subscriptionReady = true;
    } catch {
      setLoadFailed(true);
      setStatus(undefined);
    }
    void api.get().then(
      (initial) => {
        if (!active || eventSeen || !subscriptionReady) return;
        setLoadFailed(false);
        setStatus(initial);
      },
      () => {
        if (active && !eventSeen) setLoadFailed(true);
      },
    );
    return () => {
      active = false;
      mounted.current = false;
      try {
        unsubscribe();
      } catch {
        // Renderer ownership is already cleared; native cleanup is best effort.
      }
    };
  }, [api]);

  const action = loadFailed || status === undefined ? undefined : actionFor(status);
  const label = status === undefined || action === undefined
    ? undefined
    : actionLabel(status, action, t);

  const runAction = async (): Promise<void> => {
    if (status === undefined || action === undefined || pending) return;
    setPending(true);
    try {
      const next = action === "download"
        ? await api.download()
        : action === "install"
        ? await api.restartAndInstall()
        : await api.check();
      if (mounted.current) {
        setLoadFailed(false);
        setStatus(next);
      }
    } catch {
      if (mounted.current) {
        setStatus(undefined);
        setLoadFailed(true);
      }
    } finally {
      if (mounted.current) setPending(false);
    }
  };

  const currentVersion = status?.current_version ?? "-";
  const release = status !== undefined && "release" in status ? status.release : undefined;
  const message = loadFailed
    ? t("updates.state.loadError")
    : status === undefined
    ? t("updates.state.loading")
    : messageFor(status, t);
  const error = loadFailed || status?.state === "error";
  const percent = status?.state === "downloading"
    ? boundedPercent(status.percent)
    : undefined;
  const ActionIcon = action === "download"
    ? Download
    : action === "install"
    ? RotateCcw
    : RefreshCw;

  return (
    <section
      aria-busy={pending || status?.state === "checking"}
      aria-labelledby={headingId}
      className="update-status"
      data-update-status
    >
      <div className="update-status__copy">
        <h3 id={headingId}>{t("updates.heading")}</h3>
        <p className="update-status__version">
          {t("updates.currentVersion", { version: currentVersion })}
        </p>
        <p
          aria-live="polite"
          className={error
            ? "update-status__message update-status__message--error"
            : "update-status__message"}
        >
          {message}
        </p>
        {release?.published_at === undefined ? null : (
          <p className="update-status__message">
            {t("updates.releasedAt", { date: new Date(release.published_at).toLocaleDateString(locale) })}
          </p>
        )}
        {release?.notes ? (
          <details className="update-status__release">
            <summary>{t("updates.releaseNotes")}</summary>
            <p className="update-status__notes">{release.notes}</p>
          </details>
        ) : null}
        {percent === undefined ? null : (
          <progress
            aria-label={t("updates.progress")}
            className="update-status__progress"
            max={100}
            value={percent}
          />
        )}
      </div>
      {label === undefined ? null : (
        <button
          className={action === "retry"
            ? "secondary-button update-status__action"
            : "action-button update-status__action"}
          disabled={pending}
          onClick={() => void runAction()}
          title={label}
          type="button"
        >
          <ActionIcon aria-hidden="true" size={16} />
          <span>{label}</span>
        </button>
      )}
    </section>
  );
}
