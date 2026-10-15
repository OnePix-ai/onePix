import { ChevronDown, KeyRound, Plus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import type {
  SearchConnectorFailureCode,
  SearchConnectorId,
  SearchConnectorSettingsViewV1,
  SearchConnectorTestResultV1,
} from "@onepix/contracts";
import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import type { MessageKey } from "../../localization/core.js";
import { CREDENTIAL_MASK } from "./credential-mask.js";

type SearchApi = NonNullable<OnePixApi["searchConnectors"]>;
type ConnectorStatus = SearchConnectorTestResultV1 | undefined;

const failureMessages: Readonly<Record<SearchConnectorFailureCode, MessageKey>> = {
  billing: "settings.search.billingOrQuota",
  forbidden: "settings.search.forbidden",
  invalid_credential: "settings.search.invalidCredential",
  invalid_response: "settings.search.invalidResponse",
  network: "settings.search.networkOrTimeout",
  quota: "settings.search.billingOrQuota",
  rate_limited: "settings.search.rateLimited",
  timeout: "settings.search.networkOrTimeout",
  unavailable: "settings.search.connectionFailed",
  unsafe_url: "settings.search.invalidResponse",
  upstream: "settings.search.upstreamUnavailable",
};

function connectorName(id: SearchConnectorId): string {
  return id === "exa" ? "Exa" : "Tavily";
}

export function SearchConnectorSettings({ api }: { readonly api: SearchApi }): React.JSX.Element {
  const { t } = useI18n();
  const [view, setView] = useState<SearchConnectorSettingsViewV1>();
  const [secrets, setSecrets] = useState<Record<SearchConnectorId, string>>({ exa: "", tavily: "" });
  const [addOpen, setAddOpen] = useState(false);
  const [addId, setAddId] = useState<SearchConnectorId>("exa");
  const [addSecret, setAddSecret] = useState("");
  const [expandedId, setExpandedId] = useState<SearchConnectorId>();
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

  const save = async (id: SearchConnectorId, secret: string): Promise<boolean> => {
    if (secret.trim() === "") return false;
    return mutate(id, () => api.setCredential(id, secret));
  };

  const saveReplacement = async (id: SearchConnectorId): Promise<void> => {
    if (await save(id, secrets[id])) {
      setSecrets((current) => ({ ...current, [id]: "" }));
    }
  };

  const add = async (id: SearchConnectorId): Promise<void> => {
    if (await save(id, addSecret)) {
      setAddSecret("");
      setAddOpen(false);
      setExpandedId(id);
    }
  };

  const remove = async (id: SearchConnectorId): Promise<void> => {
    if (await mutate(id, () => api.removeCredential(id))) {
      setExpandedId(undefined);
      setSecrets((current) => ({ ...current, [id]: "" }));
    }
  };

  const test = async (id: SearchConnectorId): Promise<void> => {
    setBusy(id);
    try {
      const result = await api.test(id);
      setStatus((current) => ({ ...current, [id]: result }));
    } catch {
      setStatus((current) => ({
        ...current,
        [id]: { connector_id: id, error_code: "unavailable", schema_version: 1, status: "failed" },
      }));
    } finally {
      setBusy(undefined);
    }
  };

  const configured = view?.connectors.filter((connector) => connector.configured) ?? [];
  const available = view?.connectors.filter((connector) => !connector.configured) ?? [];
  const selectedAddId = available.some(({ id }) => id === addId)
    ? addId
    : available[0]?.id;

  return (
    <section aria-labelledby="search-connector-settings-heading" className="settings-card search-connector-settings">
      <div className="search-connector-settings__heading">
        <div>
          <h3 id="search-connector-settings-heading">{t("settings.search.heading")}</h3>
          <p>{t("settings.search.description")}</p>
        </div>
        <button
          aria-expanded={addOpen}
          className="secondary-button"
          disabled={view === undefined || available.length === 0 || busy !== undefined}
          onClick={() => {
            setAddOpen((current) => !current);
            setExpandedId(undefined);
            setAddSecret("");
          }}
          type="button"
        >
          <Plus aria-hidden="true" size={17} /> {t("settings.search.add")}
        </button>
      </div>
      {error ? <p className="error-text">{t("settings.search.error")}</p> : null}
      {view === undefined ? <p className="quiet-text">{t("settings.search.loading")}</p> : (
        <>
          {addOpen && selectedAddId !== undefined ? (
            <form
              aria-label={t("settings.search.add")}
              className="search-connector-add-form provider-editor"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void add(selectedAddId);
              }}
            >
              <div className="provider-editor__fields">
                <label className="field-label">
                  <span>{t("settings.search.serviceLabel")}</span>
                  <select
                    onChange={(event) => {
                      setAddId(event.currentTarget.value as SearchConnectorId);
                      setAddSecret("");
                    }}
                    value={selectedAddId}
                  >
                    {available.map(({ id }) => (
                      <option key={id} value={id}>{connectorName(id)}</option>
                    ))}
                  </select>
                </label>
                <label className="field-label provider-secret-label">
                  <span>{t("settings.search.keyLabel", { connector: connectorName(selectedAddId) })}</span>
                  <span className="secret-field">
                    <KeyRound aria-hidden="true" size={16} />
                    <input
                      autoComplete="new-password"
                      onChange={(event) => setAddSecret(event.currentTarget.value)}
                      placeholder={t("settings.search.keyPlaceholder")}
                      type="password"
                      value={addSecret}
                    />
                  </span>
                </label>
              </div>
              <div className="provider-actions">
                <button
                  className="secondary-button"
                  disabled={busy !== undefined}
                  onClick={() => {
                    setAddOpen(false);
                    setAddSecret("");
                  }}
                  type="button"
                >{t("common.cancel")}</button>
                <button
                  className="action-button"
                  disabled={busy !== undefined || addSecret.trim() === ""}
                  type="submit"
                >{t("settings.search.add")}</button>
              </div>
            </form>
          ) : null}
          {configured.length === 0 && !addOpen ? (
            <p className="quiet-text search-connector-empty">{t("settings.search.empty")}</p>
          ) : null}
          {configured.length === 0 ? null : (
            <ul className="search-connector-list">
              {configured.map((connector) => {
                const displayName = connectorName(connector.id);
                const expanded = expandedId === connector.id;
                const connectionStatus = status[connector.id];
                return (
                  <li
                    className="search-connector-row provider-row"
                    data-testid={`search-connector-${connector.id}`}
                    key={connector.id}
                  >
                    <button
                      aria-expanded={expanded}
                      aria-label={displayName}
                      className="search-connector-row__trigger provider-row__trigger"
                      onClick={() => {
                        setAddOpen(false);
                        setExpandedId((current) => current === connector.id
                          ? undefined
                          : connector.id);
                      }}
                      type="button"
                    >
                      <span className="provider-row__identity">
                        <strong>{displayName}</strong>
                        <small>
                          {t(connector.enabled ? "settings.search.enabled" : "settings.search.disabled")}
                          {connector.primary ? ` · ${t("settings.search.primary")}` : ""}
                        </small>
                      </span>
                      <ChevronDown aria-hidden="true" size={17} />
                    </button>
                    {expanded ? (
                      <div className="search-connector-row__editor provider-editor">
                        <div className="search-connector-row__key">
                          <label className="field-label provider-secret-label" htmlFor={`search-key-${connector.id}`}>
                            <span>{t("settings.search.keyLabel", { connector: displayName })}</span>
                            <span className="secret-field">
                              <KeyRound aria-hidden="true" size={16} />
                              <input
                                autoComplete="new-password"
                                id={`search-key-${connector.id}`}
                                onChange={(event) => {
                                  const value = event.currentTarget.value;
                                  setSecrets((current) => ({ ...current, [connector.id]: value }));
                                }}
                                placeholder={CREDENTIAL_MASK}
                                type="password"
                                value={secrets[connector.id]}
                              />
                            </span>
                          </label>
                          <button
                            className="secondary-button"
                            disabled={busy !== undefined || secrets[connector.id].trim() === ""}
                            onClick={() => void saveReplacement(connector.id)}
                            type="button"
                          >{t("settings.search.saveKey")}</button>
                        </div>
                        <div className="search-connector-row__actions provider-actions">
                          <button
                            className="secondary-button"
                            disabled={busy !== undefined}
                            onClick={() => void test(connector.id)}
                            type="button"
                          >{t("settings.search.test")}</button>
                          <button
                            aria-label={t(
                              connector.enabled
                                ? "settings.search.disableNamed"
                                : "settings.search.enableNamed",
                              { connector: displayName },
                            )}
                            className="secondary-button"
                            disabled={busy !== undefined}
                            onClick={() => void mutate(
                              connector.id,
                              () => api.setEnabled(connector.id, !connector.enabled),
                            )}
                            type="button"
                          >{t(connector.enabled ? "settings.search.disable" : "settings.search.enable")}</button>
                          <button
                            className="secondary-button"
                            disabled={!connector.enabled || connector.primary || busy !== undefined}
                            onClick={() => void mutate(connector.id, () => api.setPrimary(connector.id))}
                            type="button"
                          >{connector.primary ? t("settings.search.primary") : t("settings.search.makePrimary")}</button>
                          <button
                            aria-label={t("settings.search.removeNamed", { connector: displayName })}
                            className="danger-button"
                            disabled={busy !== undefined}
                            onClick={() => void remove(connector.id)}
                            type="button"
                          >{t("settings.search.remove")}</button>
                          {connectionStatus?.status === "connected"
                            ? <span className="success-text" role="status">{t("settings.search.connected")}</span>
                            : connectionStatus?.status === "failed"
                            ? <span className="error-text" role="alert">{t(failureMessages[connectionStatus.error_code])}</span>
                            : null}
                        </div>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
