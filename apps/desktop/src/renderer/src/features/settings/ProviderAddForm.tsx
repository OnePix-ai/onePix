import { useEffect, useMemo, useState } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";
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

function fieldLabel(name: string, t: ReturnType<typeof useI18n>["t"]): string {
  switch (name) {
    case "origin":
      return t("providers.baseUrl");
    case "model_id":
      return t("providers.modelId");
    case "progress":
      return t("providers.progressMode");
    case "concurrency":
      return t("providers.concurrency");
    case "total_timeout_ms":
      return t("providers.timeout");
    default:
      return name.replaceAll("_", " ").replace(/^./u, (value) => value.toUpperCase());
  }
}

export function ProviderAddForm({
  api,
  onCancel,
  onCreated,
  profiles,
  templates,
}: ProviderAddFormProps): React.JSX.Element {
  const { t } = useI18n();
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
    : suggestedProviderAlias(selectedTemplate, profiles));
  const [values, setValues] = useState<ProviderFieldValues>(() =>
    selectedTemplate === undefined ? {} : initialProviderFieldValues(selectedTemplate)
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  useEffect(() => {
    if (selectedTemplate === undefined) return;
    setTemplateId(selectedTemplate.template_id);
    setAlias(suggestedProviderAlias(selectedTemplate, profiles));
    setValues(initialProviderFieldValues(selectedTemplate));
    setError(undefined);
  }, [selectedTemplate?.template_id]);

  const canonicalAlias = canonicalProviderAlias(alias);
  const collision = selectedTemplate !== undefined && canonicalAlias !== undefined &&
    providerAliasConflict(alias, selectedTemplate.provider_id, profiles);
  const valid = selectedTemplate !== undefined &&
    canonicalAlias !== undefined &&
    !collision &&
    providerFieldsValid(selectedTemplate, values);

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
                {template.display_name}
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
              setAlias(event.currentTarget.value);
              setError(undefined);
            }}
            value={alias}
          />
        </label>
        {selectedTemplate?.editable_fields.map((field) => {
          const value = values[field.name];
          if (field.kind === "boolean") {
            return (
              <label className="provider-checkbox" key={field.name}>
                <input
                  checked={value === true}
                  onChange={(event) => updateValue(field.name, event.currentTarget.checked)}
                  type="checkbox"
                />
                <span>{fieldLabel(field.name, t)}</span>
              </label>
            );
          }
          if (field.kind === "enum") {
            return (
              <label className="field-label" key={field.name}>
                <span>{fieldLabel(field.name, t)}</span>
                <select
                  onChange={(event) => updateValue(field.name, event.currentTarget.value)}
                  value={typeof value === "string" ? value : ""}
                >
                  {field.options.map((option) => (
                    <option key={option} value={option}>{option}</option>
                  ))}
                </select>
              </label>
            );
          }
          return (
            <label className="field-label" key={field.name}>
              <span>{fieldLabel(field.name, t)}</span>
              <input
                max={field.kind === "integer" ? field.maximum : undefined}
                maxLength={field.kind === "single-line" ? field.maximum : undefined}
                min={field.kind === "integer" ? field.minimum : undefined}
                minLength={field.kind === "single-line" ? field.minimum : undefined}
                onChange={(event) => updateValue(field.name, event.currentTarget.value)}
                type={field.kind === "integer" ? "number" : field.kind === "origin" ? "url" : "text"}
                value={typeof value === "string" ? value : ""}
              />
            </label>
          );
        })}
      </div>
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
