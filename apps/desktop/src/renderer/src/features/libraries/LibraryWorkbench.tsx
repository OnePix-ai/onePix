import type {
  RendererLibraryDetailV1,
  RendererLibraryListQueryV1,
  RendererLibraryPageV1,
  RendererProjectSummaryV1,
} from "@onepix/contracts";
import { Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";

export interface LibraryWorkbenchProps {
  readonly actions: React.ReactNode;
  readonly description?: string;
  readonly detail: React.ReactNode;
  readonly detailIdentity?: string;
  readonly error?: string;
  readonly filters: React.ReactNode;
  readonly heading: string;
  readonly list: React.ReactNode;
  readonly loading: boolean;
  readonly onDetailChange?: (detail: React.ReactNode | undefined) => void;
  readonly onSearchChange: (value: string) => void;
  readonly search: string;
  readonly usageLabel?: string;
}

export interface LibrarySurfaceProps {
  readonly api: OnePixApi["library"];
  readonly onDetailChange: (detail: React.ReactNode | undefined) => void;
  readonly projects: readonly RendererProjectSummaryV1[];
  readonly utilityReady: boolean;
}

export interface LibraryDataState {
  readonly detail: RendererLibraryDetailV1 | undefined;
  readonly error: string | undefined;
  readonly loading: boolean;
  readonly page: RendererLibraryPageV1 | undefined;
  readonly refresh: () => void;
  readonly select: (recordId: string) => void;
  readonly selectedId: string | undefined;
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
  search,
  usageLabel,
}: LibraryWorkbenchProps): React.JSX.Element {
  const { locale, t } = useI18n();
  const hasHeadingDetails = description !== undefined || usageLabel !== undefined;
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
      <div className="library-list-region">
        {error !== undefined
          ? <p className="library-error" role="alert">{error}</p>
          : loading
          ? <p className="library-state" role="status">{t("common.loading")}</p>
          : list === null
          ? <p className="library-state">{t("library.empty")}</p>
          : list}
      </div>
    </section>
  );
}

export function useLibraryData(
  api: OnePixApi["library"],
  query: RendererLibraryListQueryV1,
  utilityReady: boolean,
): LibraryDataState {
  const [page, setPage] = useState<RendererLibraryPageV1>();
  const [detail, setDetail] = useState<RendererLibraryDetailV1>();
  const [selectedId, setSelectedId] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [revision, setRevision] = useState(0);
  const mounted = useRef(false);
  const listGeneration = useRef(0);
  const detailGeneration = useRef(0);
  const queryIdentity = useMemo(() => JSON.stringify(query), [query]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      listGeneration.current += 1;
      detailGeneration.current += 1;
    };
  }, []);

  useEffect(() => {
    if (!utilityReady) {
      listGeneration.current += 1;
      detailGeneration.current += 1;
      setPage(undefined);
      setSelectedId(undefined);
      setDetail(undefined);
      setLoading(false);
      setError(undefined);
      return;
    }
    const generation = ++listGeneration.current;
    detailGeneration.current += 1;
    setPage(undefined);
    setSelectedId(undefined);
    setDetail(undefined);
    setLoading(true);
    setError(undefined);
    void api.list(query).then(
      (next) => {
        if (!mounted.current || generation !== listGeneration.current) return;
        setPage(next);
        setSelectedId((current) =>
          current !== undefined && next.items.some(({ id }) => id === current)
            ? current
            : next.items[0]?.id
        );
      },
      () => {
        if (mounted.current && generation === listGeneration.current) {
          setPage(undefined);
          setSelectedId(undefined);
          setDetail(undefined);
          setError("load");
        }
      },
    ).finally(() => {
      if (mounted.current && generation === listGeneration.current) setLoading(false);
    });
  }, [api, queryIdentity, revision, utilityReady]);

  useEffect(() => {
    if (!utilityReady || selectedId === undefined) {
      detailGeneration.current += 1;
      setDetail(undefined);
      return;
    }
    const generation = ++detailGeneration.current;
    setDetail(undefined);
    void api.get(selectedId).then(
      (next) => {
        if (mounted.current && generation === detailGeneration.current) {
          setDetail(next);
          setError(undefined);
        }
      },
      () => {
        if (mounted.current && generation === detailGeneration.current) setError("detail");
      },
    );
  }, [api, revision, selectedId, utilityReady]);

  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  const select = useCallback((recordId: string) => setSelectedId(recordId), []);
  return { detail, error, loading, page, refresh, select, selectedId };
}

export function scopeLabel(
  scope: RendererLibraryPageV1["items"][number]["scope"],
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
