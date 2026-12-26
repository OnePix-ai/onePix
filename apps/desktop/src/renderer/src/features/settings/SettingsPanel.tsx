import { ManagementSettings } from "@onepix/dsh-integration/client";
import { useRef, useState } from "react";
import { Archive, Settings2, SlidersHorizontal, Boxes, Search, Bot, ListChecks } from "lucide-react";
import type { RendererProjectSummaryV1 } from "@onepix/contracts";
import type { TaskSessionId } from "@onepix/domain";
import { ArchiveManagement } from "./ArchiveManagement.js";
import { ConversationPreferences } from "./ConversationPreferences.js";
import "./management.css";

import { useI18n } from "../../localization/LocaleProvider.js";
import { LanguagePreference } from "./LanguagePreference.js";
import { ProviderSettings } from "./ProviderSettings.js";
import { SearchConnectorSettings } from "./SearchConnectorSettings.js";
import { ResearchPreferencesSettings } from "./ResearchPreferencesSettings.js";
import { TaskConfigurationSettings } from "./TaskConfigurationSettings.js";
import { ThemePreference } from "./ThemePreference.js";

interface SettingsPanelProps {
  api: Window["onePix"];
  onWorkflowCatalogChanged(): void;
  projects?: readonly RendererProjectSummaryV1[];
  onTaskRestored?(): void;
  onOpenTaskSession?(id: TaskSessionId): void;
}

export function SettingsPanel({
  api,
  onWorkflowCatalogChanged,
  projects = [],
  onTaskRestored,
  onOpenTaskSession,
}: SettingsPanelProps): React.JSX.Element {
  const { locale, t } = useI18n();
  const [current, setCurrent] = useState("general");
  const content = useRef<HTMLDivElement>(null);
  const sections = [
    {id:"general", label:t("conversation.groups"), icon:Settings2},
    {id:"models", label:t("providers.profileHeading"), icon:Boxes},
    {id:"plugins", label:t("conversation.plugins"), icon:SlidersHorizontal},
    {id:"presets", label:t("conversation.presets"), icon:Bot},
    {id:"taskLimits", label:t("settings.task.heading"), icon:ListChecks},
    {id:"search",label:t("settings.search.heading"),icon:Search},
    {id:"archive",label:t("settings.archive.heading"),icon:Archive},
  ];
  function select(id:string) {
    setCurrent(id);
    const section = content.current?.querySelector("#settings-"+id)?.closest("section");
    if (section) {
      section.tabIndex = -1;
      section.focus({preventScroll:true});
      section.scrollIntoView({block:"start"});
    }
  }
  return (
    <section className="settings-band settings-surface" id="settings" aria-label={t("settings.heading")}>
      <nav className="settings-navigation" aria-label={t("settings.heading")}>
        {sections.map(({id,label,icon:Icon}) => <button key={id} type="button"
          aria-controls={"settings-"+id} aria-current={id===current?"location":undefined} onClick={()=>select(id)}>
          <Icon aria-hidden size={17}/><span>{label}</span>
        </button>)}
      </nav>
      <div ref={content} className="band-content settings-content" onFocusCapture={event=>{
        const key=(event.target.closest<HTMLElement>("[data-preference]") ??
          event.target.closest("section")?.querySelector<HTMLElement>("[data-preference]"))?.dataset.preference;
        if(key) setCurrent(key);
      }}>
        <ManagementSettings
          locale={locale}
          preferences={{
            general:<div id="settings-general" data-preference="general"><ConversationPreferences section="general"/></div>,
            language:<LanguagePreference />,theme:<ThemePreference />,
          }}
          groups={{
            models: {
              label: t("providers.profileHeading"),
              content: <div id="settings-models" data-preference="models"><ProviderSettings api={api} onWorkflowCatalogChanged={onWorkflowCatalogChanged} /></div>,
            },
            plugins: {label:t("conversation.plugins"), content:<div id="settings-plugins" data-preference="plugins"><ConversationPreferences section="plugins"/></div>},
            presets: {label:t("conversation.presets"), content:<div id="settings-presets" data-preference="presets"><ConversationPreferences section="presets"/></div>},
            taskLimits: { label:t("settings.task.heading"), content:<div id="settings-taskLimits" data-preference="taskLimits"><TaskConfigurationSettings /></div> },
            search: { label:t("settings.search.heading"), content:<div id="settings-search" data-preference="search">
              <ResearchPreferencesSettings />
              {api.searchConnectors && <SearchConnectorSettings api={api.searchConnectors} />}
            </div> },
            archive: { label:t("settings.archive.heading"), content:<div id="settings-archive" data-preference="archive">
              <ArchiveManagement api={api.taskSession} projects={projects} active={current === "archive"}
                onRestored={onTaskRestored} onOpen={onOpenTaskSession} />
            </div> },
          }}
        />
      </div>
    </section>
  );
}
