import { BookOpen, ChevronDown, ChevronUp, MoreHorizontal, Palette, Puzzle, Settings } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";
import type { ConfigurationDestination, WorkspaceDestination } from "../workspace/workspace-state.js";

export function ConfigurationNavigation({ destination, onNavigate, settingsUpdateBadge }: {
  readonly destination: WorkspaceDestination;
  readonly onNavigate: (destination: WorkspaceDestination) => void;
  readonly settingsUpdateBadge?: string | undefined;
}): React.JSX.Element {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => { setMenuOpen(false); }, [destination]);
  useEffect(() => {
    if (!menuOpen) return;
    (menu.current?.querySelector<HTMLButtonElement>('[aria-current="page"]') ??
      menu.current?.querySelector<HTMLButtonElement>('[role="menuitem"]'))?.focus();
    const outside = (event: PointerEvent): void => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setMenuOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [menuOpen]);

  const closeMenu = (): void => { setMenuOpen(false); trigger.current?.focus(); };
  const entries = configurationEntries(t).map(entry => {
    const badge = entry.section === "settings" ? settingsUpdateBadge : undefined;
    return (
      <button
        aria-current={destination.kind === "configuration" && destination.section === entry.section ? "page" : undefined}
        aria-description={badge}
        key={entry.section}
        onClick={() => {
          if (!expanded) closeMenu();
          onNavigate({ kind: "configuration", section: entry.section });
        }}
        role={expanded ? undefined : "menuitem"}
        title={entry.label}
        type="button"
      >
        {entry.icon}<span>{entry.label}</span>
        {badge === undefined ? null : (
          <span aria-hidden="true" className="configuration-update-badge">{badge}</span>
        )}
      </button>
    );
  });

  return <div className="configuration-section" ref={root} onKeyDown={event => {
    if (menuOpen && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
    }
  }}>
    <div className="configuration-divider">
      <button
        aria-controls={expanded ? `${id}-navigation` : undefined}
        aria-expanded={expanded}
        aria-label={t(expanded ? "workspace.configuration.collapse" : "workspace.configuration.expand")}
        className="icon-button configuration-toggle"
        onClick={() => { setMenuOpen(false); setExpanded(current => !current); }}
        title={t(expanded ? "workspace.configuration.collapse" : "workspace.configuration.expand")}
        type="button"
      >
        {expanded ? <ChevronDown aria-hidden="true" size={12} /> : <ChevronUp aria-hidden="true" size={12} />}
      </button>
    </div>
    {expanded ? <nav aria-label={t("workspace.configuration")} className="configuration-nav" data-testid="configuration-nav" id={`${id}-navigation`}>
      {entries}
    </nav> : <>
      <button
        aria-controls={menuOpen ? `${id}-menu` : undefined}
        aria-expanded={menuOpen}
        aria-haspopup="menu"
        aria-label={t("workspace.configuration.openMenu")}
        className="configuration-more"
        onClick={() => setMenuOpen(current => !current)}
        ref={trigger}
        title={t("workspace.configuration.openMenu")}
        type="button"
      ><MoreHorizontal aria-hidden="true" size={16} /></button>
      {menuOpen ? <div
        aria-label={t("workspace.configuration")}
        className="configuration-nav configuration-popover"
        id={`${id}-menu`}
        onBlur={event => {
          if (event.relatedTarget instanceof Node && !root.current?.contains(event.relatedTarget)) setMenuOpen(false);
        }}
        onKeyDown={event => {
          if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
          const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
          const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 :
            (current + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
          buttons[next]?.focus();
        }}
        ref={menu}
        role="menu"
      >{entries}</div> : null}
    </>}
  </div>;
}

function configurationEntries(
  t: ReturnType<typeof useI18n>["t"],
): readonly {
  readonly icon: React.ReactNode;
  readonly label: string;
  readonly section: ConfigurationDestination;
}[] {
  return [
    {
      icon: <Palette aria-hidden="true" size={16} />,
      label: t("materials.heading"),
      section: "styles",
    },
    {
      icon: <BookOpen aria-hidden="true" size={16} />,
      label: t("workspace.configuration.knowledge"),
      section: "knowledge",
    },
    {
      icon: <Puzzle aria-hidden="true" size={16} />,
      label: t("workspace.configuration.skills"),
      section: "skills",
    },
    {
      icon: <Settings aria-hidden="true" size={16} />,
      label: t("workspace.configuration.settings"),
      section: "settings",
    },
  ];
}
