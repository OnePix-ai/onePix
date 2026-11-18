import { Pencil, Plus, Trash2 } from "lucide-react";
import { useId, useRef, useState } from "react";

import {
  manualProviderModelTypeSchema,
  providerCapabilitySchema,
  type ManualProviderModelType,
  type ProviderCapability,
} from "@onepix/model-ports";
import type { MessageKey } from "../../localization/core.js";
import { useI18n } from "../../localization/LocaleProvider.js";

export interface ProviderModelRow {
  readonly key: string;
  readonly modelId: string;
  readonly typeDraft?: { readonly modelId: string; readonly value: ManualProviderModelType | null };
}

export type ProviderModelTypeState =
  | { readonly editable: true; readonly value: ManualProviderModelType | null }
  | { readonly editable: false; readonly value: ProviderCapability };

export interface ProviderModelChoice {
  readonly modelId: string;
  readonly type: ProviderCapability;
}

interface ProviderModelListProps {
  rows: readonly ProviderModelRow[];
  types?: ReadonlyMap<string, ProviderModelTypeState>;
  choices?: readonly ProviderModelChoice[] | undefined;
  pendingIds: ReadonlySet<string>;
  pendingLabel: MessageKey;
  editable: boolean;
  disabled: boolean;
  invalid: boolean;
  maxModels: number;
  refreshable: boolean;
  onChange(rows: readonly ProviderModelRow[]): void;
}

export function ProviderModelList({
  rows,
  types,
  choices,
  pendingIds,
  pendingLabel,
  editable,
  disabled,
  invalid,
  maxModels,
  refreshable,
  onChange,
}: ProviderModelListProps): React.JSX.Element {
  const { t } = useI18n();
  const id = useId();
  const nextKey = useRef(0);
  const [editing, setEditing] = useState<string>();
  const configured = new Set(rows.map(({ modelId }) => modelId));
  const canAdd = rows.length < maxModels && (choices?.some(choice => !configured.has(choice.modelId)) ?? true);

  return (
    <div className="provider-models" data-provider-models role="group" aria-labelledby={id}>
      <div className="provider-models__heading">
        <span className="provider-models__label" id={id}>{t("providers.models")}</span>
        {editable ? (
          <button
            className="secondary-button"
            disabled={disabled || !canAdd}
            onClick={() => {
              const next = { key: `${id}-model-${nextKey.current++}`, modelId: "" };
              onChange([...rows, next]);
              setEditing(next.key);
            }}
            type="button"
          >
            <Plus aria-hidden="true" size={16} /> {t("providers.addModel")}
          </button>
        ) : null}
      </div>
      {rows.length === 0 ? (
        <small className="quiet-text">{t("providers.noModels")}</small>
      ) : (
        <ul>{rows.map(({ key, modelId }) => {
          const type = types?.get(key);
          return <li className={editable ? "provider-models__editable-row" : undefined} key={key}>
            {editing === key ? (
              choices === undefined ? <textarea
                aria-label={t("providers.modelId")}
                aria-invalid={invalid || undefined}
                autoComplete="off"
                autoFocus
                className="provider-model-control"
                disabled={disabled}
                maxLength={128}
                onBlur={() => { if (modelId.trim() !== "") setEditing(undefined); }}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  onChange(rows.map((row) => row.key === key ? { ...row, modelId: value } : row));
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    event.currentTarget.blur();
                  }
                }}
                rows={1}
                value={modelId}
                wrap="soft"
              /> : <ProviderModelPicker
                choices={choices.filter(choice => choice.modelId === modelId || !configured.has(choice.modelId))}
                disabled={disabled}
                modelId={modelId}
                onPick={value => {
                  onChange(rows.map(row => row.key === key ? { ...row, modelId: value } : row));
                  setEditing(undefined);
                }}
              />
            ) : (
              <span>{modelId.trim() || t("providers.modelId")}</span>
            )}
            {pendingIds.has(modelId) ? <small>{t(pendingLabel)}</small> : null}
            {type?.editable === true ? (
              <select
                aria-label={t("providers.modelTypeFor", { model: modelId.trim() })}
                disabled={disabled}
                onChange={(event) => {
                  const selected = manualProviderModelTypeSchema.nullable().safeParse(event.currentTarget.value || null);
                  if (!selected.success) return;
                  onChange(rows.map((row) => row.key === key ? {
                    ...row,
                    typeDraft: { modelId: modelId.trim(), value: selected.data },
                  } : row));
                }}
                value={type.value ?? ""}
              >
                <option value="">{t("providers.modelType.unspecified")}</option>
                {manualProviderModelTypeSchema.options.map(value => (
                  <option key={value} value={value}>{t(`providers.modelType.${value}`)}</option>
                ))}
              </select>
            ) : type === undefined ? null : <small>{t(`providers.modelType.${type.value}`)}</small>}
            {editable ? (
              <div className="provider-models__row-actions">
                <button
                  aria-label={t("providers.editModel", { model: modelId || t("providers.modelId") })}
                  className="icon-button"
                  disabled={disabled}
                  onClick={() => setEditing(key)}
                  type="button"
                >
                  <Pencil aria-hidden="true" size={14} />
                </button>
                <button
                  aria-label={t("providers.removeModel", { model: modelId || t("providers.modelId") })}
                  className="icon-button"
                  disabled={disabled}
                  onClick={() => onChange(rows.filter((row) => row.key !== key))}
                  type="button"
                >
                  <Trash2 aria-hidden="true" size={14} />
                </button>
              </div>
            ) : null}
          </li>;
        })}</ul>
      )}
      {invalid ? <small className="error-text" role="alert">{t("providers.error.modelList")}</small> : null}
      {refreshable ? <small className="quiet-text">{t("providers.modelRefreshReplacesList")}</small> : null}
    </div>
  );
}

function ProviderModelPicker({
  choices, disabled, modelId, onPick,
}: {
  readonly choices: readonly ProviderModelChoice[];
  readonly disabled: boolean;
  readonly modelId: string;
  onPick(modelId: string): void;
}): React.JSX.Element {
  const { t } = useI18n();
  const [filter, setFilter] = useState<ProviderCapability>();
  const types = [...new Set(choices.map(choice => choice.type))];
  const filtered = filter === undefined ? choices : choices.filter(choice => choice.type === filter);
  const value = filtered.some(choice => choice.modelId === modelId) ? modelId : "";

  return <div className="provider-models__picker">
    {types.length > 1 ? (
      <select
        aria-label={t("providers.filterModelType")}
        disabled={disabled}
        onChange={event => {
          const selected = providerCapabilitySchema.safeParse(event.currentTarget.value);
          setFilter(selected.data);
        }}
        value={filter ?? ""}
      >
        <option value="">{t("providers.allModelTypes")}</option>
        {types.map(type => (
          <option key={type} value={type}>{t(`providers.modelType.${type}`)}</option>
        ))}
      </select>
    ) : null}
    <select
      aria-label={t("providers.modelId")}
      autoFocus
      disabled={disabled}
      onChange={event => {
        const selected = event.currentTarget.value;
        if (filtered.some(choice => choice.modelId === selected)) onPick(selected);
      }}
      value={value}
    >
      <option value="" disabled>{t("providers.selectKnownModel")}</option>
      {filtered.map(choice => <option key={choice.modelId} value={choice.modelId}>{choice.modelId}</option>)}
    </select>
  </div>;
}
