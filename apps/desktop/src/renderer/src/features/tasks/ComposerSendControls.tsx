import { useRef, type KeyboardEvent } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";
import { useSettings } from "../../settings/SettingsProvider.js";

type SendShortcut = "shift-enter" | "enter";

export function useComposerSendShortcut(send: () => void, canSend: boolean) {
  const settings = useSettings();
  const composing = useRef(false);
  const preference: SendShortcut = settings.snapshot.chat_send_shortcut === "enter" ? "enter" : "shift-enter";
  const ready = settings.state === "ready";

  return {
    preference,
    ready,
    setPreference: (value: SendShortcut) => { void settings.patch({ chat_send_shortcut: value }); },
    inputProps: {
      onCompositionStart: () => { composing.current = true; },
      onCompositionEnd: () => { composing.current = false; },
      onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (event.key !== "Enter" || composing.current || event.nativeEvent.isComposing ||
          event.nativeEvent.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey ||
          event.shiftKey !== (preference === "shift-enter")) return;
        event.preventDefault();
        if (ready && canSend && !event.repeat) send();
      },
    },
  };
}

export function ComposerSendControls({ shortcut, children }: {
  readonly shortcut: ReturnType<typeof useComposerSendShortcut>;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const { t } = useI18n();
  return <div className="composer-send-controls">
    <select
      aria-label={t("agent.composer.sendShortcut")}
      title={t(shortcut.preference === "enter" ? "agent.composer.enterHint" : "agent.composer.shiftEnterHint")}
      disabled={!shortcut.ready}
      value={shortcut.preference}
      onChange={event => shortcut.setPreference(event.currentTarget.value === "enter" ? "enter" : "shift-enter")}
    >
      <option value="shift-enter">Shift+Enter</option>
      <option value="enter">Enter</option>
    </select>
    {children}
  </div>;
}
