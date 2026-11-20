import onePixIcon from "../../../../../../../resources/brand/onepix-icon.svg";

import { useI18n } from "../../localization/LocaleProvider.js";
import type { MessageKey } from "../../localization/core.js";
import { CliSkillSettings } from "./CliSkillSettings.js";
import { UpdateStatus } from "./UpdateStatus.js";

const PROJECT_DETAILS: readonly {
  readonly href?: string;
  readonly label: MessageKey;
  readonly value: string;
}[] = Object.freeze([{
  href: "https://github.com/OnePix-ai/onePix",
  label: "projectInformation.github",
  value: "https://github.com/OnePix-ai/onePix",
}]);

export interface ProjectInformationProps {
  readonly cliSkillApi: Window["onePix"]["cliSkill"];
  readonly onOpenRepository: () => Promise<void>;
  readonly updateApi: Window["onePix"]["updates"];
}

export function ProjectInformation({
  cliSkillApi,
  onOpenRepository,
  updateApi,
}: ProjectInformationProps): React.JSX.Element {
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
        <UpdateStatus api={updateApi} />
        {cliSkillApi === undefined ? null : <CliSkillSettings api={cliSkillApi} />}
        <dl className="project-information__details">
          {PROJECT_DETAILS.map((detail) => (
            <div className="project-information__detail" key={detail.label}>
              <dt>{t(detail.label)}</dt>
              <dd>
                {detail.href === undefined
                  ? detail.value
                  : (
                    <a
                      href={detail.href}
                      onClick={(event) => {
                        event.preventDefault();
                        void onOpenRepository().catch(() => undefined);
                      }}
                    >
                      {detail.value}
                    </a>
                  )}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
