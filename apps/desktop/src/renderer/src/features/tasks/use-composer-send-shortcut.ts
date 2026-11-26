import { useRef, type KeyboardEvent } from "react";

import { useSettings } from "../../settings/SettingsProvider.js";

export function useComposerSendShortcut(send: () => void, canSend: boolean) {
  const settings = useSettings();
  const composing = useRef(false);
  const sendWithShift = settings.snapshot.chat_send_shortcut !== "enter";

  return {
    onCompositionStart: () => { composing.current = true; },
    onCompositionEnd: () => { composing.current = false; },
    onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.key !== "Enter" || composing.current || event.nativeEvent.isComposing ||
        event.nativeEvent.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey ||
        event.shiftKey !== sendWithShift) return;
      event.preventDefault();
      if (settings.state === "ready" && canSend && !event.repeat) send();
    },
  };
}
