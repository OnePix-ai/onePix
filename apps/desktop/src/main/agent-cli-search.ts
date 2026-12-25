import { readResearchSettings } from "@onepix/node-engine/host";
import { realpath } from "node:fs/promises";
import { creatorResearchBridgeInputSchema, creatorResearchResultSchema } from "@onepix/contracts";
import type { DesktopSearchPort } from "@onepix/node-engine/standalone";
import { FileCreationResearchStore } from "@onepix/persistence";
import { createOnePixUserDataLayout, onePixPathFlavorForPlatform } from "../shared/onepix-user-data-layout.js";
import { createAtomicFileAdapter } from "./atomic-file-adapter.js";
import { CreatorResearchAuthority } from "./creator-research-authority.js";
import { CreatorResearchHost } from "./creator-research-host.js";
import { ExternalSearchFetchTransport } from "./external-search-fetch-transport.js";
import { ExternalSearchService } from "./external-search-service.js";
import { openCliSearchCredentials } from "./local-credential-storage.js";
import { SearchConnectorSettingsService } from "./search-connector-settings-service.js";

function unavailable(): never { throw Error("research_command_unavailable"); }

async function openSearch(configRoot: string, clock: { now(): Date }) {
  const file = createAtomicFileAdapter(configRoot, "search-connectors.json");
  const settings = new SearchConnectorSettingsService({
    credentials: await openCliSearchCredentials(configRoot),
    settingsFile: { readAtomic: file.readAtomic, writeAtomic: unavailable, writeNewAtomic: unavailable },
  });
  const search = new ExternalSearchService({
    clock, transport: new ExternalSearchFetchTransport(),
    settings: {
      get: () => settings.get(),
      resolveCredential: unavailable,
      async pinConnector(id) {
        return (await settings.savedPins()).find(pin => pin.connector_id === id) ?? unavailable();
      },
      resolvePinnedCredential: pin => settings.resolvePinnedCredential(pin),
    },
  });
  return { settings, search };
}

/** Allow only the original journal-bound creation action, never a raw query or browser dispatch. */
export async function openDesktopCliSearch(
  desktopHome: string, onePixRoot: string, configRoot: string, agentRoot: string, backupsRoot: string,
): Promise<DesktopSearchPort | undefined> {
  const home = await realpath(desktopHome).catch(() => undefined);
  if (!home) return undefined;
  const expected = createOnePixUserDataLayout(home, onePixPathFlavorForPlatform(process.platform));
  if (onePixRoot !== expected.root || configRoot !== expected.configRoot ||
      agentRoot !== expected.agentRoot || backupsRoot !== expected.backupsRoot) return undefined;
  const clock = { now: () => new Date() };
  // Receipt lookup must remain possible without an enabled connector or a readable search key.
  let connector: ReturnType<typeof openSearch> | undefined;
  const open = () => connector ??= openSearch(configRoot, clock);
  const host = new CreatorResearchHost({
    authority: new CreatorResearchAuthority(agentRoot,configRoot),
    store: new FileCreationResearchStore(agentRoot, clock),
    clock,
    search: {
      async pinConnectors(ids) { return (await open()).search.pinConnectors(ids); },
      async searchPinned(...args) { return (await open()).search.searchPinned(...args); },
    },
    browser: { perform: unavailable },
  });
  return {
    async available() {
      try { return (await readResearchSettings(configRoot)).research.scope !== "off" && (await (await open()).settings.savedPins()).length > 0; }
      catch { return false; }
    },
    async fetchAvailable() {
      return (await readResearchSettings(configRoot)).research.scope === "browser";
    },
    async creator(raw, phase, signal) {
      signal.throwIfAborted();
      const { request } = creatorResearchBridgeInputSchema.parse({ request: raw, phase });
      if (request.command.id !== "web.search" && request.command.id !== "web.fetch") return unavailable();
      const result = phase === "lookup" ? await host.lookup(request) : await host.execute(request, signal);
      return creatorResearchResultSchema.parse(result ?? null);
    },
  };
}
