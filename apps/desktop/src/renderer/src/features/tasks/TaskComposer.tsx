import { ConversationComposer, type ConversationComposerProps } from "@onepix/dsh-integration/client";
import { useI18n } from "../../localization/LocaleProvider.js";
import { useState } from "react";
import { conversationPreferences } from "@onepix/contracts/settings";
import { useSettings } from "../../settings/SettingsProvider.js";
import { VoiceInput } from "./VoiceInput.js";
import "./composer.css";

type TaskComposerProps = Omit<ConversationComposerProps, "groupLabel" | "classNames"> & { className?: string };

export function TaskComposer({ className, ...props }: TaskComposerProps) {
  const { t } = useI18n();
  const settings = useSettings();
  const prefs = conversationPreferences(settings.snapshot);
  const [dictating,setDictating] = useState(false);
  return <ConversationComposer {...props} canSend={props.canSend && !dictating} sendKey={prefs.sendKey}
    beforeSend={prefs.voiceInput && settings.state==="ready" &&
      <VoiceInput onBusy={setDictating} append={text=>props.onChange(props.value+text)}/>}
    groupLabel={t("agent.composer.label")} classNames={{
    card: className ? "agent-composer " + className : "agent-composer",
    body: "agent-composer__body",
    actions: "agent-planning-actions",
  }} />;
}
