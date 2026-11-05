import type {
  RendererProjectSummaryV1,
} from "@onepix/contracts";
import { Search } from "lucide-react";
import { useEffect, useLayoutEffect, useRef } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";
import { ResourceDiagnostics } from "./ResourceDetailStatus.js";

export interface LibraryWorkbenchProps {
  readonly actions: React.ReactNode;
  readonly description?: string;
  readonly detail: React.ReactNode;
  readonly detailIdentity?: string;
  readonly error?: string;
  readonly filters: React.ReactNode;
  readonly heading: string;
  readonly list: React.ReactNode;
  readonly listFooter?: React.ReactNode;
  readonly listIdentity?: string;
  readonly loading: boolean;
  readonly onDetailChange?: (detail: React.ReactNode | undefined) => void;
  readonly onSearchChange: (value: string) => void;
  readonly search: string;
  readonly usageLabel?: string;
}

export interface LibrarySurfaceProps {
  readonly onDetailChange: (detail: React.ReactNode | undefined) => void;
  readonly projects: readonly RendererProjectSummaryV1[];
  readonly utilityReady: boolean;
}

export function LibraryWorkbench({
  actions,
  description,
  detail,
  detailIdentity,
  error,
  filters,
  heading,
  list,
  loading,
  onDetailChange,
  onSearchChange,
  listFooter,
  listIdentity,
  search,
  usageLabel,
}: LibraryWorkbenchProps): React.JSX.Element {
  const { locale, t } = useI18n();
  const hasHeadingDetails = description !== undefined || usageLabel !== undefined;
  const listRegion = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (listRegion.current) listRegion.current.scrollTop = 0;
  }, [listIdentity]);

  const publishedDetail = useRef(detail);
  publishedDetail.current = detail;

  useEffect(() => {
    onDetailChange?.(publishedDetail.current);
  }, [detailIdentity, locale, onDetailChange]);
  useEffect(() => () => onDetailChange?.(undefined), [onDetailChange]);

  return (
    <section
      aria-labelledby={`library-heading-${heading}`}
      className="library-workbench"
      data-testid="library-workbench"
    >
      <header className="library-workbench-heading">
        {hasHeadingDetails ? (
          <div className="library-workbench-title">
            <div className="library-workbench-title-row">
              <h2 id={`library-heading-${heading}`}>{heading}</h2>
              {usageLabel === undefined
                ? null
                : <span className="library-workbench-usage">{usageLabel}</span>}
            </div>
            {description === undefined
              ? null
              : <p className="library-workbench-description">{description}</p>}
          </div>
        ) : <h2 id={`library-heading-${heading}`}>{heading}</h2>}
        <div className="library-workbench-actions">{actions}</div>
      </header>
      <div className="library-workbench-controls">
        <label className="library-search">
          <Search aria-hidden="true" size={15} />
          <span className="visually-hidden">{t("library.search", { heading })}</span>
          <input
            aria-label={t("library.search", { heading })}
            className="library-control"
            onChange={(event) => onSearchChange(event.currentTarget.value)}
            placeholder={t("library.search", { heading })}
            type="search"
            value={search}
          />
        </label>
        <div className="library-filters">{filters}</div>
      </div>
      <div className="library-list-region" ref={listRegion}>
        {error !== undefined
          ? <div className="library-error" role="alert"><ResourceDiagnostics issues={[error]} /></div>
          : loading
          ? <p className="library-state" role="status">{t("common.loading")}</p>
          : list === null
          ? <p className="library-state">{t("library.empty")}</p>
          : list}
        {listFooter}
      </div>
    </section>
  );
}

export function scopeLabel(
  scope: Readonly<{ kind: "global" } | { kind: "project"; project_id: string }>,
  projects: readonly RendererProjectSummaryV1[],
  globalLabel: string,
): string {
  if (scope.kind === "global") return globalLabel;
  return projects.find(({ project_id }) => project_id === scope.project_id)?.display_name ??
    scope.project_id;
}

export function draftIdentity(record: { readonly id: string; readonly revision: number }): string {
  return `${record.id}@${record.revision}`;
}

export function updatedLabel(value: string): string {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toLocaleString() : value;
}

export async function mapWithLibraryConcurrency<TInput, TOutput>(
  inputs: readonly TInput[],
  mapper: (input: TInput) => Promise<TOutput>,
  isCurrent: () => boolean,
  concurrency = 6,
): Promise<readonly TOutput[]> {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 32) {
    throw new Error("Invalid library concurrency");
  }
  const output = new Array<TOutput>(inputs.length);
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (isCurrent()) {
      const index = cursor;
      cursor += 1;
      if (index >= inputs.length) return;
      const input = inputs[index];
      if (input === undefined) return;
      output[index] = await mapper(input);
    }
  };
  await Promise.all(Array.from(
    { length: Math.min(concurrency, inputs.length) },
    worker,
  ));
  return output;
}
