import { useEffect, useRef, useState } from "react";
import { modelTextSettingsSchema, type ModelTextSettings } from "@onepix/model-ports";

import { useI18n } from "../../localization/LocaleProvider.js";
import { localizedProviderName } from "../../localization/provider-names.js";
import { ModelCapabilityFields } from "./ModelCapabilityFields.js";
import { ProviderEditableFields } from "./ProviderEditableFields.js";
import {
  canonicalProviderAlias,
  initialProviderFieldValues,
  providerAliasConflict,
  providerCreateCommand,
  providerFieldsValid,
  safeProviderErrorCode,
  suggestedProviderAlias,
  type ProviderFieldValue,
  type ProviderFieldValues,
  type RendererProviderProfile,
  type RendererProviderTemplate,
} from "./provider-form-state.js";

type Api = Window["onePix"];

interface ProviderAddFormProps {
  api: Api;
  onCancel(): void;
  onCreated(profileId: string): Promise<void> | void;
  profiles: readonly RendererProviderProfile[];
  templates: readonly RendererProviderTemplate[];
}

export function ProviderAddForm({
  api,
  onCancel,
  onCreated,
  profiles,
  templates,
}: ProviderAddFormProps): React.JSX.Element {
  const { t, locale } = useI18n();
  const aliasDirty = useRef(false);
  const [templateId, setTemplateId] = useState(templates[0]?.template_id ?? "");
  const selectedTemplate = templates.find(({ template_id }) =>
    template_id === templateId
  ) ?? templates[0];
  const [alias, setAlias] = useState(() => selectedTemplate === undefined
    ? ""
    : suggestedProviderAlias(selectedTemplate, profiles, locale));
  const [values, setValues] = useState<ProviderFieldValues>(() =>
    selectedTemplate === undefined ? {} : initialProviderFieldValues(selectedTemplate)
  );
  const [modelSettings, setModelSettings] = useState<ModelTextSettings>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  useEffect(() => {
    if (selectedTemplate === undefined) return;
    setTemplateId(selectedTemplate.template_id);
    aliasDirty.current = false;
    setAlias(suggestedProviderAlias(selectedTemplate, profiles, locale));
    setValues(initialProviderFieldValues(selectedTemplate));
    setModelSettings(undefined);
    setError(undefined);
  }, [selectedTemplate?.template_id]);

  useEffect(() => {
    if (selectedTemplate !== undefined && !aliasDirty.current) setAlias(suggestedProviderAlias(selectedTemplate, profiles, locale));
  }, [locale]);

  const canonicalAlias = canonicalProviderAlias(alias);
  const collision = selectedTemplate !== undefined && canonicalAlias !== undefined &&
    providerAliasConflict(alias, selectedTemplate.provider_id, profiles);
  const editorTemplate = selectedTemplate?.model_catalog?.descriptor_source === "provider"
    ? {
        ...selectedTemplate,
        editable_fields: selectedTemplate.editable_fields.filter(
          (field) => field.kind !== "model-id",
        ),
      }
    : selectedTemplate;
  const modelField = editorTemplate?.editable_fields.find(field => field.kind === "model-id");
  const modelId = modelField === undefined ? undefined : values[modelField.name];
  const textModelId = typeof modelId === "string" && modelId !== "" && modelId !== modelField?.placeholder &&
    editorTemplate?.profile_defaults.models[0]?.capabilities.includes("text") ? modelId : undefined;
  const textModelSettings = textModelId === undefined ? undefined :
    modelSettings?.model_id === textModelId ? modelSettings : { model_id: textModelId };
  const hasModelSettings = textModelSettings?.context_window_tokens != null || textModelSettings?.reasoning_capability != null;
  const validModelSettings = !hasModelSettings || modelTextSettingsSchema.safeParse(textModelSettings).success;
  const valid = selectedTemplate !== undefined &&
    canonicalAlias !== undefined &&
    !collision &&
    validModelSettings &&
    providerFieldsValid(selectedTemplate, values);

  const updateValue = (name: string, value: ProviderFieldValue): void => {
    setValues((current) => ({ ...current, [name]: value }));
    if (name === modelField?.name) setModelSettings(undefined);
    setError(undefined);
  };

  const submit = async (): Promise<void> => {
    if (!valid || selectedTemplate === undefined || canonicalAlias === undefined || busy) {
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const created = await api.providers.create({
        ...providerCreateCommand(selectedTemplate, canonicalAlias, values),
        ...(hasModelSettings && textModelSettings !== undefined ? { model_settings: [textModelSettings] } : {}),
      });
      await onCreated(created.profile_id);
    } catch (caught) {
      setError(safeProviderErrorCode(caught) === "PROVIDER_ALIAS_CONFLICT"
        ? t("providers.error.aliasConflict")
        : t("providers.createFailed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      aria-label={t("providers.add")}
      className="provider-add-form provider-editor"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="provider-editor__fields">
        <label className="field-label">
          <span>{t("providers.providerType")}</span>
          <select
            onChange={(event) => setTemplateId(event.currentTarget.value)}
            value={selectedTemplate?.template_id ?? ""}
          >
            {templates.map((template) => (
              <option key={template.template_id} value={template.template_id}>
                {localizedProviderName(template, locale)}
              </option>
            ))}
          </select>
        </label>
        <label className="field-label">
          <span>{t("providers.alias")}</span>
          <input
            autoComplete="off"
            maxLength={64}
            onChange={(event) => {
              aliasDirty.current = true;
              setAlias(event.currentTarget.value);
              setError(undefined);
            }}
            value={alias}
          />
        </label>
        {editorTemplate === undefined ? null : (
          <ProviderEditableFields
            onChange={updateValue}
            template={{ ...editorTemplate, editable_fields: editorTemplate.editable_fields.filter(field => selectedTemplate?.template_id !== "volcengine-agent-plan" || field.name !== "model_catalog_edition") }}
            values={values}
          />
        )}
      </div>
      {textModelSettings === undefined ? null : <ModelCapabilityFields
        values={[textModelSettings]}
        disabled={busy}
        onChange={settings => { setModelSettings(settings[0]); setError(undefined); }}
      />}
      {selectedTemplate?.model_catalog?.descriptor_source === "provider" ? (
        <p className="quiet-text provider-status">{t("providers.modelsPending")}</p>
      ) : null}
      {selectedTemplate?.template_id === "volcengine-agent-plan" && editorTemplate !== undefined ? (
        <details className="provider-catalog-configuration">
          <summary>{t("providers.catalogRefreshOptional")}</summary>
          <div className="provider-editor__fields">
            <ProviderEditableFields
              onChange={updateValue}
              template={{ ...editorTemplate, editable_fields: editorTemplate.editable_fields.filter(field => field.name === "model_catalog_edition") }}
              values={values}
            />
          </div>
        </details>
      ) : null}
      {selectedTemplate?.invocation_scopes.length === 1 &&
          selectedTemplate.invocation_scopes[0] === "agent-interactive" ? (
        <p className="quiet-text provider-status">
          {t("providers.agentOnlyNotice")}
        </p>
      ) : null}
      {selectedTemplate?.template_id === "volcengine-agent-plan" ? (
        <p className="quiet-text provider-status">{t("providers.arkAgentPlanNotice")}</p>
      ) : null}
      {collision ? (
        <p className="error-text provider-status" role="alert">
          {t("providers.error.aliasConflict")}
        </p>
      ) : canonicalAlias === undefined ? (
        <p className="error-text provider-status" role="alert">
          {t("providers.error.alias")}
        </p>
      ) : !validModelSettings ? (
        <p className="error-text provider-status" role="alert">{t("providers.error.editableField")}</p>
      ) : error === undefined ? null : (
        <p className="error-text provider-status" role="alert">{error}</p>
      )}
      <div className="provider-actions">
        <button className="secondary-button" disabled={busy} onClick={onCancel} type="button">
          {t("common.cancel")}
        </button>
        <button className="action-button" disabled={!valid || busy} type="submit">
          {busy ? t("providers.creating") : t("providers.create")}
        </button>
      </div>
    </form>
  );
}
