import onePixIcon from "../../../../../../../resources/brand/onepix-icon.svg";

import { useI18n } from "../../localization/LocaleProvider.js";
import type { MessageKey } from "../../localization/core.js";
import { useSettings } from "../../settings/SettingsProvider.js";
import { CliSkillSettings } from "./CliSkillSettings.js";
import { UpdateStatus } from "./UpdateStatus.js";
import type { useUpdateStatus } from "./useUpdateStatus.js";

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
  readonly updates: ReturnType<typeof useUpdateStatus>;
}

export function ProjectInformation({
  cliSkillApi,
  onOpenRepository,
  updates,
}: ProjectInformationProps): React.JSX.Element {
  const { t } = useI18n();
  const settings = useSettings();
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
        <UpdateStatus
          preference={(
            <label className="update-download-preference">
              <input
                checked={settings.snapshot["update_auto_download"] !== false}
                disabled={settings.state !== "ready" || settings.saving}
                onChange={({ currentTarget }) => void settings.patch({
                  update_auto_download: currentTarget.checked,
                })}
                role="switch"
                type="checkbox"
              />
              <span>{t("updates.preference.automaticDownload")}</span>
            </label>
          )}
          updates={updates}
        />
        {cliSkillApi === undefined ? null : <CliSkillSettings api={cliSkillApi} />}
      </div>
    </section>
  );
}
