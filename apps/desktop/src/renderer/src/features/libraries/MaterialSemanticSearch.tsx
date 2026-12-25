import { ManagementCheckbox } from "@onepix/dsh-integration/client";
import { useI18n } from "../../localization/LocaleProvider.js";
import "./material-semantic-search.css";

export function MaterialSemanticSearch({checked, onChange, query}: {
  checked: boolean;
  onChange(checked: boolean): void;
  query: string;
}) {
  const {t} = useI18n();
  return <div className="material-semantic-search">
    <ManagementCheckbox label={t("materialLibrary.semantic")} checked={checked} onChange={onChange} />
    {checked && <span role="status">{t(query.trim() ? "materialLibrary.ranked" : "materialLibrary.enterQuery")}</span>}
  </div>;
}

export function MaterialMatchTerms({terms}: {terms: readonly string[] | undefined}) {
  const {t} = useI18n();
  if (!terms?.length) return null;
  const text = t("materialLibrary.matchedTerms", {terms:terms.join(" · ")});
  return <small className="material-match-terms" title={text}>{text}</small>;
}
