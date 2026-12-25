import { createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import type { MainPanelId } from "@deepseek-ai/dsh-client-ui-layout/client";
import { createHost, updateHost, type SlotHost, renderSlotTree } from "./host.js";
import { getClient } from "./modules.js";

// Static contributions only. Panel contents keep the host's existing scope and
// React providers. No renderer plugin receives a filesystem or an IPC handle.
const panels = ["conversation", "history", "styles", "knowledge", "skills", "settings"] as const;
export type StudioPanel = typeof panels[number];
export interface StudioFrameProps {
  readonly title: string;
  readonly locale: string;
  readonly theme?: "light" | "dark";
  readonly panel: StudioPanel;
  readonly navigationTarget?: object;
  readonly projects: ReactNode;
  readonly mark?: ReactNode;
  readonly footer?: ReactNode;
  readonly main: ReactNode;
  readonly context: ReactNode;
  readonly showContext: boolean;
  readonly overlay?: ReactNode;
}

const Contributions = createContext<StudioFrameProps | null>(null);
function useContributions() {
  const content = useContext(Contributions);
  if (!content) throw Error("studio_contributions_unavailable");
  return content;
}

function installStudio(ctx: SlotHost) {
  // The local project slot exclusively owns task admission. The upstream
  // remote-session command is unavailable, even in the narrow leading seat.
  ctx.slots.provideRoot({ props: { useRemoteAccess: () => false } });
  getClient().sidebar.apply(ctx);
  ctx.slots.register({ name: "sidebar.brand.mark" }, function BrandMark() {
    return <>{useContributions().mark}</>;
  });
  ctx.slots.register({ name: "sidebar.brand.name" }, function BrandName() {
    return <strong>{useContributions().title}</strong>;
  });
  ctx.slots.register({ name: "sidebar.workspaces" }, function Projects({ wide }) {
    return <div className="studio-navigation" hidden={!wide}>{useContributions().projects}</div>;
  });
  ctx.slots.register({ name: "sidebar.settings" }, function Footer({ wide }) {
    return <div className="studio-navigation" data-collapsed={!wide}>{useContributions().footer}</div>;
  });
  for (const panel of panels) {
    ctx.slots.register({ name: "main", key: panel }, function Panel() {
      const content = useContributions();
      // During a selection change, never mount new content in the outgoing
      // panel. Doing so can double-subscribe a task or reset a video editor.
      return content.panel === panel ? <>{content.main}</> : null;
    });
  }
  ctx.slots.register({ name: "rightbar" }, function Production() {
    const content = useContributions();
    return content.showContext ? <>{content.context}</> : null;
  });
  ctx.slots.register({ name: "shell.overlay", id: "onepix.dialogs" }, function Dialogs() {
    return <>{useContributions().overlay}</>;
  });
}

export function StudioFrame(props: StudioFrameProps) {
  const [host, setHost] = useState<SlotHost>();
  useLayoutEffect(() => {
    const ctx = createHost();
    try {
      installStudio(ctx);
      setHost(ctx);
    } catch (error) {
      void ctx.fiber.dispose();
      throw error;
    }
    return () => { void ctx.fiber.dispose(); };
  }, []);
  useLayoutEffect(() => {
    if (host) updateHost(host, props);
  }, [host, props.locale, props.theme]);
  // A packaged frame supplies its own upstream product title on first mount.
  // The host owns the local document identity, including in web previews.
  useEffect(() => {
    if (host) document.title = props.title;
  }, [host, props.title, props.panel]);
  useLayoutEffect(() => {
    if (!host) return;
    const id = props.panel === "conversation" ? null : props.panel as MainPanelId;
    // Selecting another task on the same panel also dismisses the DSH drawer.
    host.layout.selectPanel(id);
  }, [host, props.panel, props.navigationTarget]);
  useLayoutEffect(() => {
    if (props.showContext) host?.layout.openRightbar(true, false);
    else host?.layout.closeRightbar();
  }, [host, props.showContext]);
  return <Contributions.Provider value={props}>
    {host && renderSlotTree(host)}
  </Contributions.Provider>;
}
