import { Pencil, Plus, Trash2 } from "lucide-react";
import { useId, useRef, useState } from "react";

import type { MessageKey } from "../../localization/core.js";
import { useI18n } from "../../localization/LocaleProvider.js";

export interface ProviderModelRow {
  readonly key: string;
  readonly modelId: string;
}

interface ProviderModelListProps {
  rows: readonly ProviderModelRow[];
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

  return (
    <div className="provider-models" data-provider-models role="group" aria-labelledby={id}>
      <div className="provider-models__heading">
        <span className="provider-models__label" id={id}>{t("providers.models")}</span>
        {editable ? (
          <button
            className="secondary-button"
            disabled={disabled || rows.length >= maxModels}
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
        <ul>{rows.map(({ key, modelId }) => (
          <li className={editable ? "provider-models__editable-row" : undefined} key={key}>
            {editing === key ? (
              <textarea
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
              />
            ) : (
              <span>{modelId.trim() || t("providers.modelId")}</span>
            )}
            {pendingIds.has(modelId) ? <small>{t(pendingLabel)}</small> : null}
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
          </li>
        ))}</ul>
      )}
      {invalid ? <small className="error-text" role="alert">{t("providers.error.modelList")}</small> : null}
      {refreshable ? <small className="quiet-text">{t("providers.modelRefreshReplacesList")}</small> : null}
    </div>
  );
}
