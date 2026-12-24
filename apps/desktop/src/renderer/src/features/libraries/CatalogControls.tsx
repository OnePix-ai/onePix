import { ManagementAction, ManagementSearch } from "@onepix/dsh-integration/client";
import { RefreshCw, Search } from "lucide-react";

export function CatalogSearch({ label, value, onChange, maxLength, showLabel }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  maxLength?: number;
  showLabel?: boolean;
}) {
  const search = <ManagementSearch
    icon={<Search aria-hidden="true" size={15} />}
    aria-label={label}
    className="management-search"
    placeholder={showLabel ? "" : label}
    value={value}
    maxLength={maxLength}
    onChange={event => onChange(event.currentTarget.value)}
  />;
  return showLabel ? <label>{label}{search}</label> : search;
}

export function CatalogRefresh({ label, disabled, onClick }: {
  label: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return <ManagementAction className="library-control library-toolbar-refresh" type="button"
    disabled={disabled} onClick={onClick} aria-label={label} title={label}>
    <RefreshCw aria-hidden="true" size={15} />
  </ManagementAction>;
}
