import { Keyboard } from "lucide-react";
import { useId } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";
import { useSettings } from "../../settings/SettingsProvider.js";

export function SendShortcutPreference(): React.JSX.Element {
  const { t } = useI18n();
  const settings = useSettings();
  const controlId = useId();
  const preference = settings.snapshot.chat_send_shortcut === "enter" ? "enter" : "shift-enter";

  return (
    <div className="language-preference">
      <label className="language-preference__label" htmlFor={controlId}>
        <Keyboard aria-hidden="true" size={17} />
        <span>{t("agent.composer.sendShortcut")}</span>
      </label>
      <select
        className="language-preference__control"
        disabled={settings.state !== "ready" || settings.saving}
        id={controlId}
        onChange={(event) => {
          const shortcut = event.currentTarget.value;
          if (shortcut === "enter" || shortcut === "shift-enter") {
            void settings.patch({ chat_send_shortcut: shortcut });
          }
        }}
        title={t(preference === "enter" ? "agent.composer.enterHint" : "agent.composer.shiftEnterHint")}
        value={preference}
      >
        <option value="shift-enter">Shift+Enter</option>
        <option value="enter">Enter</option>
      </select>
    </div>
  );
}
