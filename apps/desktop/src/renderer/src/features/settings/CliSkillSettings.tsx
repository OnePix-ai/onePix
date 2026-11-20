import { Download, PackagePlus } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";

type CliSkillApi = NonNullable<Window["onePix"]["cliSkill"]>;
type CliSkillStatus = Awaited<ReturnType<CliSkillApi["status"]>>;
type AgentId = Parameters<CliSkillApi["install"]>[0][number];
type CardNotice = "settings.cliSkill.downloadError" | "settings.cliSkill.downloadSaved"
  | "settings.cliSkill.installComplete";

export function CliSkillSettings({ api }: { readonly api: CliSkillApi }): React.JSX.Element {
  const { t } = useI18n();
  const headingId = useId();
  const [mode, setMode] = useState<CliSkillStatus["mode"]>();
  const [installOpen, setInstallOpen] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [notice, setNotice] = useState<CardNotice>();

  useEffect(() => {
    let active = true;
    void api.status().then((status) => {
      if (active) setMode(status.mode);
    }, () => undefined);
    return () => { active = false; };
  }, [api]);

  const download = async (): Promise<void> => {
    setNotice(undefined);
    setDownloading(true);
    try {
      const { saved } = await api.download();
      if (saved) setNotice("settings.cliSkill.downloadSaved");
    } catch {
      setNotice("settings.cliSkill.downloadError");
    } finally {
      setDownloading(false);
    }
  };

  const downloadFailed = notice === "settings.cliSkill.downloadError";
  const development = mode === "development";
  return (
    <section aria-labelledby={headingId} className="cli-skill">
      <h3 id={headingId}>{t("settings.cliSkill.heading")}</h3>
      <p>{t("settings.cliSkill.overview")}</p>
      {mode === undefined ? null : (
        <>
          <p><code>{development ? "onepix-cli-dev" : "onepix-cli"}</code></p>
          <p>{t(development ? "settings.cliSkill.development" : "settings.cliSkill.release")}</p>
        </>
      )}
      <div className="cli-skill__actions">
        <button
          className="action-button"
          disabled={downloading}
          onClick={() => {
            setNotice(undefined);
            setInstallOpen(true);
          }}
          type="button"
        >
          <PackagePlus aria-hidden="true" size={15} />
          {t("settings.cliSkill.install")}
        </button>
        <button
          className="secondary-button"
          disabled={downloading}
          onClick={() => void download()}
          type="button"
        >
          <Download aria-hidden="true" size={15} />
          {t(downloading ? "settings.cliSkill.downloading" : "settings.cliSkill.download")}
        </button>
      </div>
      {notice === undefined ? null : (
        <p className={downloadFailed ? "inline-error" : undefined} role={downloadFailed ? "alert" : "status"}>
          {t(notice)}
        </p>
      )}
      {installOpen ? (
        <InstallCliSkillDialog
          api={api}
          onClose={() => setInstallOpen(false)}
          onComplete={() => {
            setNotice("settings.cliSkill.installComplete");
            setInstallOpen(false);
          }}
          onDetectMode={setMode}
        />
      ) : null}
    </section>
  );
}

interface InstallCliSkillDialogProps {
  readonly api: CliSkillApi;
  readonly onClose: () => void;
  readonly onComplete: () => void;
  readonly onDetectMode: (mode: CliSkillStatus["mode"]) => void;
}

function InstallCliSkillDialog({
  api,
  onClose,
  onComplete,
  onDetectMode,
}: InstallCliSkillDialogProps): React.JSX.Element {
  const { t } = useI18n();
  const headingId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [discovery, setDiscovery] = useState<CliSkillStatus | "loading" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState<AgentId[]>([]);
  const [installing, setInstalling] = useState(false);
  const [installError, setInstallError] = useState<"settings.cliSkill.installError" | "settings.cliSkill.installPartial">();

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    const previous = document.activeElement;
    dialog.showModal();
    cancelRef.current?.focus();
    return () => {
      dialog.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  useEffect(() => {
    let active = true;
    void api.status().then((status) => {
      if (!active) return;
      const agents = status.agents.filter((agent) => agent.can_install !== false);
      setDiscovery({ ...status, agents });
      setSelected((current) => current.filter((id) => agents.some((agent) => agent.id === id)));
      onDetectMode(status.mode);
    }, () => {
      if (active) setDiscovery("error");
    });
    return () => { active = false; };
  }, [api, attempt, onDetectMode]);

  const install = async (): Promise<void> => {
    if (typeof discovery === "string" || selected.length === 0 || installing) return;
    setInstallError(undefined);
    setInstalling(true);
    try {
      const { installed } = await api.install(selected);
      const remaining = selected.filter((id) => !installed.includes(id));
      if (remaining.length === 0) {
        onComplete();
      } else if (installed.length === 0) {
        setInstallError("settings.cliSkill.installError");
      } else {
        setDiscovery({
          ...discovery,
          agents: discovery.agents.map((agent) =>
            installed.includes(agent.id) ? { ...agent, installed: true } : agent
          ),
        });
        setSelected(remaining);
        setInstallError("settings.cliSkill.installPartial");
      }
    } catch {
      setInstallError("settings.cliSkill.installError");
    } finally {
      setInstalling(false);
    }
  };

  const agents = typeof discovery === "string" ? [] : discovery.agents;
  return (
    <dialog
      aria-labelledby={headingId}
      aria-modal="true"
      className="compact-dialog cli-skill-dialog"
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!installing) onClose();
      }}
      onKeyDown={(event) => {
        // The surrounding settings drawer also handles Escape and Tab.
        event.stopPropagation();
        if (event.key === "Escape") {
          event.preventDefault();
          if (!installing) onClose();
        }
      }}
      ref={dialogRef}
    >
      <div className="compact-dialog-heading">
        <PackagePlus aria-hidden="true" size={18} />
        <h2 id={headingId}>{t("settings.cliSkill.installHeading")}</h2>
      </div>
      {discovery === "loading" ? <p role="status">{t("settings.cliSkill.detecting")}</p> : null}
      {discovery === "error" ? <p className="inline-error" role="alert">{t("settings.cliSkill.detectionError")}</p> : null}
      {typeof discovery !== "string" && agents.length === 0 ? (
        <p>{t("settings.cliSkill.noAgents")}</p>
      ) : null}
      {agents.length === 0 ? null : (
        <fieldset className="cli-skill-dialog__agents" disabled={installing}>
          <legend>{t("settings.cliSkill.detectedAgents")}</legend>
          {agents.map((agent) => {
            const status = agent.installed ? t("settings.cliSkill.installed") : undefined;
            const statusId = status === undefined ? undefined : `${headingId}-${agent.id}`;
            return (
              <div className="cli-skill-dialog__agent" key={agent.id}>
                <label>
                  <input
                    aria-describedby={statusId}
                    checked={selected.includes(agent.id)}
                    onChange={(event) => {
                      const checked = event.currentTarget.checked;
                      setSelected((current) => checked
                        ? [...current, agent.id]
                        : current.filter((id) => id !== agent.id));
                    }}
                    type="checkbox"
                  />
                  {agent.label}
                </label>
                {status === undefined ? null : <span id={statusId}>{status}</span>}
              </div>
            );
          })}
        </fieldset>
      )}
      {installError === undefined ? null : <p className="inline-error" role="alert">{t(installError)}</p>}
      {installing ? <p role="status">{t("settings.cliSkill.installing")}</p> : null}
      <div className="compact-dialog-actions">
        <button className="secondary-button" disabled={installing} onClick={onClose} ref={cancelRef} type="button">
          {t("common.cancel")}
        </button>
        {discovery === "error" ? (
          <button
            className="action-button"
            onClick={() => {
              cancelRef.current?.focus();
              setDiscovery("loading");
              setAttempt((current) => current + 1);
            }}
            type="button"
          >
            {t("common.retry")}
          </button>
        ) : agents.length === 0 ? null : (
          <button
            className="action-button"
            disabled={installing || selected.length === 0}
            onClick={() => void install()}
            type="button"
          >
            {t("settings.cliSkill.installSelected")}
          </button>
        )}
      </div>
    </dialog>
  );
}
