import type { BrowserResearchBridgeClient } from "./internal/utility/agent/browser-research-client.js";

export interface DesktopSearchPort extends Pick<BrowserResearchBridgeClient, "creator"> {
  available(): Promise<boolean>;
  fetchAvailable(): Promise<boolean>;
}

// Only the journal-bound research bridge is permitted on a desktop CLI.
// A provider being configured never authorizes an independent planning search.
export function desktopSearchBridge(port: DesktopSearchPort): Pick<DesktopSearchPort, "creator"> {
  return {
    async creator(request, phase, signal) {
      signal.throwIfAborted();
      if (request.command.id !== "web.search" && request.command.id !== "web.fetch") throw Error("research_command_unavailable");
      return port.creator(request, phase, signal);
    },
  };
}
