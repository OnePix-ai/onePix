import { useI18n } from "../../localization/LocaleProvider.js";
import type {
  ProviderFieldValue,
  ProviderFieldValues,
  RendererProviderTemplate,
} from "./provider-form-state.js";

interface ProviderEditableFieldsProps {
  onChange(name: string, value: ProviderFieldValue): void;
  template: RendererProviderTemplate;
  values: ProviderFieldValues;
}

export function ProviderEditableFields({
  onChange,
  template,
  values,
}: ProviderEditableFieldsProps): React.JSX.Element {
  const { t } = useI18n();
  const fieldLabel = (name: string): string => {
    switch (name) {
      case "origin":
        return t(template.profile_defaults.endpoint.kind === "comfyui-local"
          ? "providers.comfyUrl"
          : "providers.baseUrl");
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
  };

  return (
    <>
      {template.editable_fields.map((field) => {
        const value = values[field.name];
        if (field.kind === "boolean") {
          return (
            <label className="provider-checkbox" key={field.name}>
              <input
                checked={value === true}
                onChange={(event) => onChange(field.name, event.currentTarget.checked)}
                type="checkbox"
              />
              <span>{fieldLabel(field.name)}</span>
            </label>
          );
        }
        const selectOptions = field.kind === "enum" ? field.options
          : field.kind === "origin" ? field.options
          : undefined;
        if (selectOptions !== undefined) {
          return (
            <label className="field-label" key={field.name}>
              <span>{fieldLabel(field.name)}</span>
              <select
                onChange={(event) => onChange(field.name, event.currentTarget.value)}
                value={typeof value === "string" ? value : ""}
              >
                {selectOptions.map((option) => (
                  <option key={option} value={option}>{option}</option>
                ))}
              </select>
            </label>
          );
        }
        if (field.kind === "model-id") {
          return (
            <label className="field-label" key={field.name}>
              <span>{fieldLabel(field.name)}</span>
              <textarea
                autoComplete="off"
                className="provider-model-control"
                name={field.name}
                onChange={(event) => onChange(field.name, event.currentTarget.value)}
                placeholder={field.placeholder}
                rows={1}
                value={typeof value === "string" ? value : ""}
                wrap="soft"
              />
            </label>
          );
        }
        return (
          <label className="field-label" key={field.name}>
            <span>{fieldLabel(field.name)}</span>
            <input
              autoComplete={field.kind === "origin" ? "url" : "off"}
              max={field.kind === "integer" ? field.maximum : undefined}
              maxLength={field.kind === "single-line" ? field.maximum : undefined}
              min={field.kind === "integer" ? field.minimum : undefined}
              minLength={field.kind === "single-line" ? field.minimum : undefined}
              onChange={(event) => onChange(field.name, event.currentTarget.value)}
              placeholder={"placeholder" in field ? field.placeholder : undefined}
              type={field.kind === "integer" ? "number" : field.kind === "origin" ? "url" : "text"}
              value={typeof value === "string" ? value : ""}
            />
          </label>
        );
      })}
    </>
  );
}
