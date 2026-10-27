import { useEffect, useMemo, useRef, useState } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";
import { localizedProviderName } from "../../localization/provider-names.js";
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
  const capabilities = useMemo(() => [...new Set(templates.flatMap(
    ({ capabilities: value }) => value,
  ))].sort(), [templates]);
  const [capability, setCapability] = useState("");
  const filteredTemplates = capability === ""
    ? templates
    : templates.filter(({ capabilities: value }) => value.includes(
        capability as (typeof value)[number],
      ));
  const [templateId, setTemplateId] = useState(templates[0]?.template_id ?? "");
  const selectedTemplate = filteredTemplates.find(({ template_id }) =>
    template_id === templateId
  ) ?? filteredTemplates[0];
  const [alias, setAlias] = useState(() => selectedTemplate === undefined
    ? ""
    : suggestedProviderAlias(selectedTemplate, profiles, locale));
  const [values, setValues] = useState<ProviderFieldValues>(() =>
    selectedTemplate === undefined ? {} : initialProviderFieldValues(selectedTemplate)
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  useEffect(() => {
    if (selectedTemplate === undefined) return;
    setTemplateId(selectedTemplate.template_id);
    aliasDirty.current = false;
    setAlias(suggestedProviderAlias(selectedTemplate, profiles, locale));
    setValues(initialProviderFieldValues(selectedTemplate));
    setError(undefined);
  }, [selectedTemplate?.template_id]);

  useEffect(() => {
    if (selectedTemplate !== undefined && !aliasDirty.current) setAlias(suggestedProviderAlias(selectedTemplate, profiles, locale));
  }, [locale]);

  const canonicalAlias = canonicalProviderAlias(alias);
  const collision = selectedTemplate !== undefined && canonicalAlias !== undefined &&
    providerAliasConflict(alias, selectedTemplate.provider_id, profiles);
  const valid = selectedTemplate !== undefined &&
    canonicalAlias !== undefined &&
    !collision &&
    providerFieldsValid(selectedTemplate, values);
  const editorTemplate = selectedTemplate?.model_catalog?.descriptor_source === "provider"
    ? {
        ...selectedTemplate,
        editable_fields: selectedTemplate.editable_fields.filter(
          (field) => field.kind !== "model-id",
        ),
      }
    : selectedTemplate;

  const updateValue = (name: string, value: ProviderFieldValue): void => {
    setValues((current) => ({ ...current, [name]: value }));
    setError(undefined);
  };

  const submit = async (): Promise<void> => {
    if (!valid || selectedTemplate === undefined || canonicalAlias === undefined || busy) {
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const created = await api.providers.create(providerCreateCommand(
        selectedTemplate,
        canonicalAlias,
        values,
      ));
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
          <span>{t("providers.capabilityFilter")}</span>
          <select
            onChange={(event) => setCapability(event.currentTarget.value)}
            value={capability}
          >
            <option value="">{t("providers.allCapabilities")}</option>
            {capabilities.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        <label className="field-label">
          <span>{t("providers.providerType")}</span>
          <select
            onChange={(event) => setTemplateId(event.currentTarget.value)}
            value={selectedTemplate?.template_id ?? ""}
          >
            {filteredTemplates.map((template) => (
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
            template={editorTemplate}
            values={values}
          />
        )}
      </div>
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
