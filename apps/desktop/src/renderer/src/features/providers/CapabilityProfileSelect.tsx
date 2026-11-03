import type { CapabilitySelection } from "@onepix/application";
import type { ProviderCapability } from "@onepix/model-ports";
import { useLayoutEffect, useMemo, useRef } from "react";
import { useI18n } from "../../localization/LocaleProvider.js";

import {
  groupEligibleProviderOptions,
  providerOptionKey,
  providerOptionModelLabel,
  providerOptionSelection,
  type RendererCapabilityCatalogEntry,
} from "./provider-option.js";

export interface CapabilityProfileSelectProps {
  readonly capability: ProviderCapability | readonly ProviderCapability[];
  readonly defaultSelection?: CapabilitySelection | undefined;
  readonly disabled?: boolean | undefined;
  readonly entries: readonly RendererCapabilityCatalogEntry[];
  readonly label: string;
  readonly onChange: (selection: CapabilitySelection | undefined) => void;
  readonly value: CapabilitySelection | undefined;
}

export function CapabilityProfileSelect({
  capability,
  defaultSelection,
  disabled = false,
  entries,
  label,
  onChange,
  value,
}: CapabilityProfileSelectProps): React.JSX.Element {
  const { locale } = useI18n();
  const pristine = useRef(true);
  const groups = useMemo(
    () => groupEligibleProviderOptions(entries, capability, locale),
    [capability, entries, locale],
  );
  const options = useMemo(
    () => groups.flatMap((group) => group.options),
    [groups],
  );
  const keyed = useMemo(
    () => new Map(options.map((entry) => [
      providerOptionKey(providerOptionSelection(entry)),
      entry,
    ])),
    [options],
  );
  const selectedKey = value === undefined ? "" : providerOptionKey(value);

  useLayoutEffect(() => {
    if (value !== undefined) {
      if (!keyed.has(selectedKey)) {
        pristine.current = false;
        onChange(undefined);
      }
      return;
    }
    if (!pristine.current || defaultSelection === undefined) return;
    const defaultKey = providerOptionKey(defaultSelection);
    if (keyed.has(defaultKey)) onChange(defaultSelection);
  }, [defaultSelection, keyed, onChange, selectedKey, value]);

  return (
    <label className="field-label">
      <span>{label}</span>
      <select
        disabled={disabled || options.length === 0}
        onChange={(event) => {
          pristine.current = false;
          const entry = keyed.get(event.currentTarget.value);
          onChange(entry === undefined ? undefined : providerOptionSelection(entry));
        }}
        value={keyed.has(selectedKey) ? selectedKey : ""}
      >
        <option value="">—</option>
        {groups.map((group) => (
          <optgroup key={group.key} label={group.label}>
            {group.options.map((entry) => {
              const selection = providerOptionSelection(entry);
              const key = providerOptionKey(selection);
              return (
                <option key={key} value={key}>
                  {providerOptionModelLabel(entry)}
                </option>
              );
            })}
          </optgroup>
        ))}
      </select>
    </label>
  );
}
