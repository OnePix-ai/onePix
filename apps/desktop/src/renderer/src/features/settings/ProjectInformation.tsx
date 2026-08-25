import onePixIcon from "../../../../../../../resources/brand/onepix-icon.svg";

import { useI18n } from "../../localization/LocaleProvider.js";
import type { MessageKey } from "../../localization/core.js";

const PROJECT_DETAILS: readonly {
  readonly label: MessageKey;
  readonly value: string;
}[] = Object.freeze([{
  label: "projectInformation.github",
  value: "https://github.com/OnePix-ai/onePix",
}]);

export function ProjectInformation(): React.JSX.Element {
  const { t } = useI18n();
  return (
    <section
      aria-labelledby="project-information-heading"
      className="project-information"
    >
      <div className="project-information__icon-row">
        <img
          alt={t("projectInformation.icon")}
          className="project-information__icon"
          src={onePixIcon}
        />
      </div>
      <div className="project-information__details-row">
        <h2 id="project-information-heading">
          {t("projectInformation.heading")}
        </h2>
        <dl className="project-information__details">
          {PROJECT_DETAILS.map((detail) => (
            <div className="project-information__detail" key={detail.label}>
              <dt>{t(detail.label)}</dt>
              <dd>{detail.value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
