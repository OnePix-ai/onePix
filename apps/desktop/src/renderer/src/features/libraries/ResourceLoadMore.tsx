import { ManagementAction } from "@onepix/dsh-integration/client";
import { useEffect, useRef } from "react";
import { useI18n } from "../../localization/LocaleProvider.js";

interface ResourceLoadMoreProps {
  readonly loadMore?: (() => void) | undefined;
  readonly loading: boolean;
  readonly error?: string | undefined;
  readonly disabled?: boolean | undefined;
}

export function ResourceLoadMore({ loadMore, loading, error, disabled }: ResourceLoadMoreProps) {
  const { t } = useI18n();
  const anchor = useRef<HTMLDivElement>(null);
  const canObserve = Boolean(loadMore && !loading && !error && !disabled);

  useEffect(() => {
    const target = anchor.current;
    if (!canObserve || !target || !loadMore || typeof IntersectionObserver === "undefined") return;
    let active = true;
    // A viewport root also respects clipping by the workspace and nested list panes.
    const observer = new IntersectionObserver(entries => {
      if (active && entries.some(entry => entry.isIntersecting)) {
        active = false;
        observer.disconnect();
        loadMore();
      }
    });
    observer.observe(target);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [canObserve, loadMore]);

  if (loading) return <p className="library-state" role="status">{t("common.loading")}</p>;
  if (error) return <div className="library-load-error" role="alert">
    <span>{t("resourceSettings.loadMoreFailed")}</span>
    {loadMore ? <ManagementAction type="button" className="library-control" disabled={disabled} onClick={loadMore}>{t("common.retry")}</ManagementAction> : null}
  </div>;
  return loadMore ? <div className="library-load-anchor" data-resource-load-more aria-hidden="true" ref={anchor} /> : null;
}
