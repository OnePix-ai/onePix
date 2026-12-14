import type { ProviderProfileId } from "@onepix/model-ports";
import { Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";
import { GlobalModelSettings } from "./GlobalModelSettings.js";
import { ProviderAddForm } from "./ProviderAddForm.js";
import { ProviderProfileCard } from "./ProviderProfileCard.js";
import type { GlobalModelSettings as GlobalModelSettingsValue } from
  "./global-model-settings.js";
import type {
  ProviderOperationAction,
  ProviderOperationMap,
  ProviderOperationState,
  RendererProviderProfile,
  RendererProviderTemplate,
} from "./provider-form-state.js";

type Api = Window["onePix"];
type RefreshedModels = Awaited<ReturnType<Api["providers"]["refreshModels"]>>["models"];

interface ProviderSettingsProps {
  api: Api;
  onWorkflowCatalogChanged(): void;
}

function projectRefreshedModels(
  profile: RendererProviderProfile,
  refreshedModels: RefreshedModels,
  saved: RendererProviderProfile | undefined,
): RendererProviderProfile {
  const savedModels = new Map(saved?.models.map(model => [model.model_id, model]));
  return {
    ...profile,
    models: refreshedModels.map(model => {
      const projected = savedModels.get(model.model_id);
      // The refresh response gives membership. Match the saved descriptor
      // before using the planning projection for that model.
      if (projected?.version === model.version && projected.verified === model.verified &&
          projected.catalog_status === model.catalog_status) {
        return projected;
      }
      return {
        ...model,
        capabilities: [...model.capabilities],
        input_modalities: [...model.input_modalities],
        output_modalities: [...model.output_modalities],
      };
    }),
    ...(saved === undefined ? {} : {
      agent_default: saved.agent_default,
      connection_mode: saved.connection_mode,
      result_sources: saved.result_sources,
    }),
  };
}

export function ProviderSettings({
  api,
  onWorkflowCatalogChanged,
}: ProviderSettingsProps): React.JSX.Element {
  const { t } = useI18n();
  const [addOpen, setAddOpen] = useState(false);
  const [error, setError] = useState(false);
  const [expandedId, setExpandedId] = useState<ProviderProfileId | null>(null);
  const [loading, setLoading] = useState(true);
  const [globalModelSettings, setGlobalModelSettings] = useState<
    GlobalModelSettingsValue
  >();
  const [profiles, setProfiles] = useState<readonly RendererProviderProfile[]>([]);
  const [templates, setTemplates] = useState<readonly RendererProviderTemplate[]>([]);
  const [providerOperations, setProviderOperations] = useState<ProviderOperationMap>(
    () => new Map<ProviderProfileId, ProviderOperationState>(),
  );
  const operationsRef = useRef<ProviderOperationMap>(providerOperations);
  const operationCounter = useRef(0);
  const globalSettingsRefreshGeneration = useRef(0);
  const loadGeneration = useRef(0);

  const load = async (): Promise<void> => {
    const generation = ++loadGeneration.current;
    try {
      const [loadedSettings, loadedTemplates] = await Promise.all([
        api.providers.settings(),
        api.providers.templates(),
      ]);
      if (generation !== loadGeneration.current) return;
      setGlobalModelSettings(loadedSettings.global_model_settings);
      setProfiles(loadedSettings.profiles);
      setTemplates(loadedTemplates);
      setError(false);
    } catch {
      if (generation === loadGeneration.current) setError(true);
    } finally {
      if (generation === loadGeneration.current) setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    return () => {
      globalSettingsRefreshGeneration.current += 1;
      loadGeneration.current += 1;
    };
  }, [api]);

  const refreshGlobalModelSettings = async (
    reportFailure = true,
  ): Promise<Awaited<ReturnType<Api["providers"]["settings"]>> | undefined> => {
    const generation = ++globalSettingsRefreshGeneration.current;
    const currentLoad = loadGeneration.current;
    try {
      const loadedSettings = await api.providers.settings();
      if (currentLoad !== loadGeneration.current) return undefined;
      if (generation === globalSettingsRefreshGeneration.current) {
        setGlobalModelSettings(loadedSettings.global_model_settings);
      }
      return loadedSettings;
    } catch {
      if (reportFailure && currentLoad === loadGeneration.current &&
          generation === globalSettingsRefreshGeneration.current) setError(true);
      return undefined;
    }
  };

  const beginOperation = (
    profileId: ProviderProfileId,
    action: ProviderOperationAction,
  ): number | undefined => {
    if (operationsRef.current.has(profileId)) return undefined;
    const token = ++operationCounter.current;
    const next = new Map(operationsRef.current);
    next.set(profileId, Object.freeze({ action, token }));
    operationsRef.current = next;
    setProviderOperations(next);
    return token;
  };

  const isOperationCurrent = (profileId: ProviderProfileId, token: number): boolean =>
    operationsRef.current.get(profileId)?.token === token;

  const finishOperation = (profileId: ProviderProfileId, token: number): void => {
    if (!isOperationCurrent(profileId, token)) return;
    const next = new Map(operationsRef.current);
    next.delete(profileId);
    operationsRef.current = next;
    setProviderOperations(next);
  };

  return (
    <section
      aria-labelledby="provider-settings-title"
      className="provider-settings provider-settings--responsive"
      data-provider-settings
    >
      {!loading && !error && globalModelSettings !== undefined ? (
        <GlobalModelSettings
          api={api}
          onSaved={(saved) => {
            globalSettingsRefreshGeneration.current += 1;
            setGlobalModelSettings(saved);
          }}
          onProfilesChanged={(updated) => { setProfiles(updated); onWorkflowCatalogChanged(); }}
          profiles={profiles}
          settings={globalModelSettings}
          templates={templates}
        />
      ) : null}
      <div className="section-heading provider-settings__toolbar">
        <h3 id="provider-settings-title">{t("providers.profileHeading")}</h3>
        <button
          aria-expanded={addOpen}
          className="secondary-button"
          disabled={loading || templates.length === 0}
          onClick={() => {
            setAddOpen((current) => !current);
            setExpandedId(null);
          }}
          type="button"
        >
          <Plus aria-hidden="true" size={17} /> {t("providers.add")}
        </button>
      </div>
      {addOpen ? (
        <ProviderAddForm
          api={api}
          onCancel={() => setAddOpen(false)}
          onCreated={async (profileId) => {
            await load();
            setAddOpen(false);
            setExpandedId(profileId as ProviderProfileId);
            onWorkflowCatalogChanged();
          }}
          profiles={profiles}
          templates={templates}
        />
      ) : null}
      {loading ? <p className="quiet-text" role="status">{t("providers.loading")}</p> : null}
      {error ? <p className="error-text" role="alert">{t("providers.loadError")}</p> : null}
      {!loading && !error && profiles.length === 0 && !addOpen ? (
        <p className="quiet-text">{t("providers.empty")}</p>
      ) : null}
      {!error && profiles.length > 0 ? (
        <ul className="provider-list">
          {profiles.map((profile) => (
            <ProviderProfileCard
              api={api}
              beginOperation={(action) => beginOperation(profile.profile_id, action)}
              expanded={expandedId === profile.profile_id}
              finishOperation={(token) => finishOperation(profile.profile_id, token)}
              isOperationCurrent={(token) => isOperationCurrent(profile.profile_id, token)}
              key={profile.profile_id}
              onChanged={(committed, token, source) => {
                if (!isOperationCurrent(profile.profile_id, token)) return;
                setProfiles((current) => current.map((candidate) =>
                  candidate.profile_id === committed.profile_id ? committed : candidate
                ));
                if (source !== "probe") void refreshGlobalModelSettings();
                onWorkflowCatalogChanged();
              }}
              onModelsRefreshed={async (models, token) => {
                const currentLoad = loadGeneration.current;
                const settings = await refreshGlobalModelSettings(false);
                if (currentLoad !== loadGeneration.current || !isOperationCurrent(profile.profile_id, token)) return;
                const saved = settings?.profiles.find(candidate => candidate.profile_id === profile.profile_id);
                setProfiles(current => current.map(candidate => candidate.profile_id === profile.profile_id
                  ? projectRefreshedModels(candidate, models, saved)
                  : candidate));
                onWorkflowCatalogChanged();
              }}
              onRemoved={(profileId, token) => {
                if (!isOperationCurrent(profile.profile_id, token)) return;
                setProfiles((current) => current.filter(({ profile_id }) =>
                  profile_id !== profileId
                ));
                setExpandedId(null);
                void refreshGlobalModelSettings();
                onWorkflowCatalogChanged();
              }}
              onToggle={() => {
                setAddOpen(false);
                setExpandedId((current) => current === profile.profile_id
                  ? null
                  : profile.profile_id);
              }}
              onWorkflowCatalogChanged={onWorkflowCatalogChanged}
              operation={providerOperations.get(profile.profile_id)}
              profile={profile}
              profiles={profiles}
              template={templates.find(({ template_id }) =>
                template_id === profile.template_id
              )}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}
