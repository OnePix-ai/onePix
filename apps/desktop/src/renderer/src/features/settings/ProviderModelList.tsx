import { ManagementAction } from "@onepix/dsh-integration/client";
import { Plus, Settings2, Trash2 } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import {
  manualProviderModelTypeSchema,
  modelIdSchema,
  modelTextSettingsSchema,
  providerCapabilitySchema,
  type ManualProviderModelType,
  type ModelTextSettings,
  type ProviderCapability,
} from "@onepix/model-ports";
import type { MessageKey } from "../../localization/core.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import { ModelCapabilityFields, type ModelCapabilityChanges, type ModelImageInput } from "./ModelCapabilityFields.js";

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

export function isValidProviderModelId(id: string): boolean {
  return id.trim() === id && modelIdSchema.safeParse(id).success && !/[\p{Cc}\p{Cf}]/u.test(id);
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
  settingsForRow(row: ProviderModelRow): ModelTextSettings | undefined;
  imageInputForRow(row: ProviderModelRow): ModelImageInput | undefined;
  rowWithModelId(row: ProviderModelRow, modelId: string): ProviderModelRow;
  onChange(rows: readonly ProviderModelRow[], change?: { key: string; settings: ModelTextSettings }): void;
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
  settingsForRow,
  imageInputForRow,
  rowWithModelId,
  onChange,
}: ProviderModelListProps): React.JSX.Element {
  const { t } = useI18n();
  const id = useId();
  const nextKey = useRef(0);
  const [editing, setEditing] = useState<string>();
  const [settingsRow, setSettingsRow] = useState<Pick<ProviderModelRow, "key" | "modelId">>();
  // A provider save can replace a draft key with the canonical key for the same ID.
  const settingsModel = settingsRow === undefined ? undefined : rows.find(row => row.key === settingsRow.key) ??
    rows.find(row => row.modelId === settingsRow.modelId);
  const configured = new Set(rows.map(({ modelId }) => modelId));
  const canAdd = rows.length < maxModels && (choices?.some(choice => !configured.has(choice.modelId)) ?? true);

  return (
    <div className="provider-models" data-provider-models role="group" aria-labelledby={id}>
      <div className="provider-models__heading">
        <span className="provider-models__label" id={id}>{t("providers.models")}</span>
        {editable ? (
          <ManagementAction
            disabled={disabled || !canAdd}
            onClick={() => {
              const next = { key: `${id}-model-${nextKey.current++}`, modelId: "" };
              onChange([...rows, next]);
              setEditing(next.key);
            }}
            type="button"
          >
            <Plus aria-hidden="true" size={16} /> {t("providers.addModel")}
          </ManagementAction>
        ) : null}
      </div>
      {rows.length === 0 ? (
        <small className="quiet-text">{t("providers.noModels")}</small>
      ) : (
        <ul>{rows.map(row => {
          const { key, modelId } = row;
          const type = types?.get(key);
          const settings = settingsForRow(row);
          const canConfigure = editable || settings !== undefined;
          const vision = settings !== undefined && (settings.vision_override ?? imageInputForRow(row)?.supported);
          return <li className={canConfigure ? "provider-models__editable-row" : undefined} key={key}>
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
            {vision ? <small>{t("providers.modelType.vision")}</small> : null}
            {canConfigure ? (
              <div className="provider-models__row-actions">
                <button
                  aria-label={t("providers.modelSettingsFor", { model: modelId || t("providers.modelId") })}
                  aria-haspopup="dialog"
                  className="icon-button"
                  disabled={disabled}
                  onClick={() => {
                    setEditing(undefined);
                    setSettingsRow({ key, modelId });
                  }}
                  type="button"
                >
                  <Settings2 aria-hidden="true" size={14} />
                </button>
                {editable ? <button
                  aria-label={t("providers.removeModel", { model: modelId || t("providers.modelId") })}
                  className="icon-button"
                  disabled={disabled}
                  onClick={() => onChange(rows.filter((row) => row.key !== key))}
                  type="button"
                >
                  <Trash2 aria-hidden="true" size={14} />
                </button> : null}
              </div>
            ) : null}
          </li>;
        })}</ul>
      )}
      {invalid ? <small className="error-text" role="alert">{t("providers.error.modelList")}</small> : null}
      {refreshable ? <small className="quiet-text">{t("providers.modelRefreshReplacesList")}</small> : null}
      {settingsRow !== undefined && settingsModel !== undefined ? <ProviderModelSettingsDialog
        key={settingsRow.key}
        choices={choices}
        editable={editable}
        disabled={disabled}
        row={settingsModel}
        rows={rows}
        rowWithModelId={rowWithModelId}
        settingsForRow={settingsForRow}
        imageInputForRow={imageInputForRow}
        onCancel={() => setSettingsRow(undefined)}
        onApply={(row, settings) => {
          if (row !== settingsModel || settings !== undefined) {
            const updated = row === settingsModel ? rows : rows.map(item => item.key === row.key ? row : item);
            onChange(updated, settings === undefined ? undefined : { key: row.key, settings });
          }
          setSettingsRow(undefined);
        }}
      /> : null}
    </div>
  );
}

function ProviderModelSettingsDialog({ choices, editable, disabled, row, rows, rowWithModelId, settingsForRow, imageInputForRow, onApply, onCancel }: {
  readonly choices?: readonly ProviderModelChoice[] | undefined;
  readonly editable: boolean;
  readonly disabled: boolean;
  readonly row: ProviderModelRow;
  readonly rows: readonly ProviderModelRow[];
  readonly rowWithModelId: ProviderModelListProps["rowWithModelId"];
  readonly settingsForRow: ProviderModelListProps["settingsForRow"];
  readonly imageInputForRow: ProviderModelListProps["imageInputForRow"];
  readonly onApply: (row: ProviderModelRow, settings?: ModelTextSettings) => void;
  readonly onCancel: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const heading = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [modelId, setModelId] = useState(row.modelId);
  const [changes, setChanges] = useState<ModelCapabilityChanges>({});
  const nextRow = rowWithModelId(row, modelId);
  const existingIds = new Set(rows.filter(item => item.key !== row.key).map(item => item.modelId.trim()));
  const validId = !editable || isValidProviderModelId(nextRow.modelId) && !existingIds.has(nextRow.modelId);
  const settings = settingsForRow(nextRow);
  const originalSettings = nextRow === row ? undefined : settingsForRow(row);
  const settingsChanges = {
    ...(originalSettings?.context_window_tokens == null ? {} : { context_window_tokens: originalSettings.context_window_tokens }),
    ...(originalSettings?.reasoning_capability == null ? {} : { reasoning_capability: originalSettings.reasoning_capability }),
    ...changes,
  };
  const draft = settings === undefined ? undefined : { ...settings, ...settingsChanges };
  const edited = draft !== undefined && Object.keys(settingsChanges).length > 0 ? modelTextSettingsSchema.safeParse(draft) : undefined;
  const invalid = !validId || edited?.success === false;

  useLayoutEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement;
    element.showModal();
    element.querySelector<HTMLElement>("textarea:not(:read-only), select, input:not(:read-only), button")?.focus();
    return () => {
      element.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  return createPortal(<dialog
    aria-labelledby={heading}
    aria-modal="true"
    className="compact-dialog provider-model-dialog"
    onCancel={event => { event.preventDefault(); event.stopPropagation(); onCancel(); }}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.key === "Escape") { event.preventDefault(); onCancel(); }
    }}
    ref={dialog}
  >
    <div className="compact-dialog-heading"><Settings2 aria-hidden="true" size={18} /><h2 id={heading}>{t("providers.modelSettings")}</h2></div>
    <form noValidate onSubmit={event => {
      event.preventDefault();
      event.stopPropagation();
      if (!disabled && !invalid) onApply(nextRow, edited?.data);
    }}>
      {editable && choices !== undefined ? <ProviderModelPicker
        choices={choices.filter(choice => !existingIds.has(choice.modelId))}
        disabled={disabled}
        modelId={modelId}
        onPick={setModelId}
      /> : <label className="compact-field field-label">
        <span>{t("providers.modelId")}</span>
        <textarea
          aria-invalid={!validId || undefined}
          autoComplete="off"
          className="provider-model-control"
          disabled={disabled}
          maxLength={128}
          onChange={event => setModelId(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.key === "Enter") {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
          readOnly={!editable}
          rows={1}
          value={modelId}
          wrap="soft"
        />
      </label>}
      {draft === undefined ? null : <ModelCapabilityFields
        value={draft}
        imageInput={imageInputForRow(nextRow)}
        disabled={disabled}
        onChange={patch => setChanges(current => ({ ...current, ...patch }))}
      />}
      {invalid ? <small className="error-text" role="alert">{t(!validId ? "providers.error.modelList" : "providers.error.editableField")}</small> : null}
      <div className="compact-dialog-actions">
        <ManagementAction onClick={onCancel} type="button">{t("common.cancel")}</ManagementAction>
        <ManagementAction primary disabled={disabled || invalid} type="submit">{t("providers.modelSettingsApply")}</ManagementAction>
      </div>
    </form>
  </dialog>, document.body);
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
