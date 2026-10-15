import { ChevronLeft, ChevronRight } from "lucide-react";
import { useI18n } from "../../localization/LocaleProvider.js";

interface ResourcePaginationProps {
  readonly pageNumber: number;
  readonly busy: boolean;
  readonly previous: (() => void) | undefined;
  readonly next: (() => void) | undefined;
}

export function ResourcePagination({ pageNumber, busy, previous, next }: ResourcePaginationProps): React.JSX.Element {
  const { t } = useI18n();
  return <nav aria-label={t("resourceSettings.pagination")} className="library-pagination" aria-busy={busy}>
    <button className="secondary-button library-control" type="button" disabled={busy || !previous} onClick={previous}>
      <ChevronLeft aria-hidden="true" size={15} />{t("resourceSettings.previous")}
    </button>
    <span aria-live="polite" aria-atomic="true" className="library-pagination-current">{t("resourceSettings.page", { page: pageNumber })}</span>
    <button className="secondary-button library-control" type="button" disabled={busy || !next} onClick={next}>
      {t("resourceSettings.next")}<ChevronRight aria-hidden="true" size={15} />
    </button>
  </nav>;
}
