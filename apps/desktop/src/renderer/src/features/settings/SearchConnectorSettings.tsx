import { useCallback, useEffect, useState } from "react";

import type { SearchConnectorId, SearchConnectorSettingsViewV1 } from "@onepix/contracts";
import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";

type SearchApi = NonNullable<OnePixApi["searchConnectors"]>;
type ConnectorStatus = "connected" | "failed" | undefined;

export function SearchConnectorSettings({ api }: { readonly api: SearchApi }): React.JSX.Element {
  const { t } = useI18n();
  const [view, setView] = useState<SearchConnectorSettingsViewV1>();
  const [secrets, setSecrets] = useState<Record<SearchConnectorId, string>>({ exa: "", tavily: "" });
  const [busy, setBusy] = useState<SearchConnectorId>();
  const [error, setError] = useState(false);
  const [status, setStatus] = useState<Record<SearchConnectorId, ConnectorStatus>>({
    exa: undefined,
    tavily: undefined,
  });

  const load = useCallback(async () => {
    try {
      setView(await api.get());
      setError(false);
    } catch {
      setError(true);
    }
  }, [api]);

  useEffect(() => { void load(); }, [load]);

  const mutate = async (
    id: SearchConnectorId,
    action: () => Promise<SearchConnectorSettingsViewV1>,
  ): Promise<boolean> => {
    setBusy(id);
    setStatus((current) => ({ ...current, [id]: undefined }));
    try {
      setView(await action());
      setError(false);
      return true;
    } catch {
      setError(true);
      return false;
    } finally {
      setBusy(undefined);
    }
  };

  const save = async (id: SearchConnectorId): Promise<void> => {
    const secret = secrets[id];
    if (secret.trim() === "") return;
    if (await mutate(id, () => api.setCredential(id, secret))) {
      setSecrets((current) => ({ ...current, [id]: "" }));
    }
  };

  const test = async (id: SearchConnectorId): Promise<void> => {
    setBusy(id);
    try {
      const result = await api.test(id);
      setStatus((current) => ({ ...current, [id]: result.status }));
    } catch {
      setStatus((current) => ({ ...current, [id]: "failed" }));
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <section aria-labelledby="search-connector-settings-heading" className="settings-card search-connector-settings">
      <div className="search-connector-settings__heading">
        <h3 id="search-connector-settings-heading">{t("settings.search.heading")}</h3>
        <p>{t("settings.search.description")}</p>
      </div>
      {error ? <p className="error-text">{t("settings.search.error")}</p> : null}
      {view === undefined ? <p className="quiet-text">{t("settings.search.loading")}</p> : (
        <div className="search-connector-list">
          {view.connectors.map((connector) => {
            const displayName = connector.id === "exa" ? "Exa" : "Tavily";
            return (
              <article
                className="search-connector-row"
                data-testid={`search-connector-${connector.id}`}
                key={connector.id}
              >
                <div className="search-connector-row__title">
                  <div>
                    <strong>{displayName}</strong>
                    <span>{connector.configured
                      ? t("settings.search.configured")
                      : t("settings.search.notConfigured")}</span>
                  </div>
                  <label>
                    <input
                      checked={connector.enabled}
                      disabled={!connector.configured || busy !== undefined}
                      onChange={(event) => void mutate(
                        connector.id,
                        () => api.setEnabled(connector.id, event.currentTarget.checked),
                      )}
                      type="checkbox"
                    />
                    {t("settings.search.enabled")}
                  </label>
                </div>
                <div className="search-connector-row__key">
                  <label htmlFor={`search-key-${connector.id}`}>
                    {t("settings.search.keyLabel", { connector: displayName })}
                  </label>
                  <input
                    autoComplete="off"
                    id={`search-key-${connector.id}`}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      setSecrets((current) => ({ ...current, [connector.id]: value }));
                    }}
                    placeholder={connector.configured
                      ? t("settings.search.replacePlaceholder")
                      : t("settings.search.keyPlaceholder")}
                    type="password"
                    value={secrets[connector.id]}
                  />
                  <button
                    disabled={busy !== undefined || secrets[connector.id].trim() === ""}
                    onClick={() => void save(connector.id)}
                    type="button"
                  >{t("settings.search.saveKey")}</button>
                </div>
                <div className="search-connector-row__actions">
                  <button
                    disabled={!connector.configured || busy !== undefined}
                    onClick={() => void test(connector.id)}
                    type="button"
                  >{t("settings.search.test")}</button>
                  <button
                    disabled={!connector.enabled || connector.primary || busy !== undefined}
                    onClick={() => void mutate(connector.id, () => api.setPrimary(connector.id))}
                    type="button"
                  >{connector.primary ? t("settings.search.primary") : t("settings.search.makePrimary")}</button>
                  {connector.configured ? (
                    <button
                      disabled={busy !== undefined}
                      onClick={() => void mutate(connector.id, () => api.removeCredential(connector.id))}
                      type="button"
                    >{t("settings.search.removeKey")}</button>
                  ) : null}
                  {status[connector.id] === "connected"
                    ? <span className="success-text">{t("settings.search.connected")}</span>
                    : status[connector.id] === "failed"
                    ? <span className="error-text">{t("settings.search.connectionFailed")}</span>
                    : null}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
