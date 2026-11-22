import { Download, RefreshCw, RotateCcw } from "lucide-react";
import { useId } from "react";

import type { UpdateErrorCode, UpdateStatusV1 } from "@onepix/contracts";

import { useI18n } from "../../localization/LocaleProvider.js";
import type { MessageKey, Translate } from "../../localization/core.js";

import type { UpdateAction, useUpdateStatus } from "./useUpdateStatus.js";

interface UpdateStatusProps {
  readonly preference?: React.ReactNode;
  readonly updates: ReturnType<typeof useUpdateStatus>;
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
      status.release?.manual_install === true
      ? "updates.action.installUpdate"
      : "updates.action.install");
  }
  return status.state === "not_available"
    ? t("updates.action.checkAgain")
    : t("updates.action.check");
}

export function UpdateStatus({ preference, updates }: UpdateStatusProps): React.JSX.Element {
  const { t, locale } = useI18n();
  const headingId = useId();
  const { loadFailed, pending, runAction, status } = updates;

  const action = loadFailed || status === undefined ? undefined : actionFor(status);
  const label = status === undefined || action === undefined
    ? undefined
    : actionLabel(status, action, t);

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
      {preference}
      {action === undefined || label === undefined ? null : (
        <button
          className={action === "retry"
            ? "secondary-button update-status__action"
            : "action-button update-status__action"}
          disabled={pending}
          onClick={() => void runAction(action)}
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

export function UpdateReminder({ updates }: Pick<UpdateStatusProps, "updates">): React.JSX.Element | null {
  const { t } = useI18n();
  const { dismissReminder, pending, reminder, runAction } = updates;
  if (reminder === undefined) return null;
  const action = reminder.state === "available" ? "download" : "install";
  return (
    <aside aria-label={t("updates.reminder")} className="update-reminder">
      <p aria-live="polite">
        {t(action === "download" ? "updates.state.available" : "updates.state.ready", {
          version: reminder.version,
        })}
      </p>
      <div className="update-reminder__actions">
        <button className="secondary-button" onClick={() => void dismissReminder()} type="button">
          {t("updates.action.later")}
        </button>
        <button
          className="action-button"
          disabled={pending}
          onClick={() => void runAction(action)}
          type="button"
        >
          {actionLabel(reminder, action, t)}
        </button>
      </div>
    </aside>
  );
}
