import type { CreationResearchAuthorizationV1 } from "@onepix/domain";
import { searchConnectorSettingsViewSchema, type SearchConnectorSettingsViewV1 } from "@onepix/contracts/search-connectors";
import { freezeResearchAuthorization, researchPreferences } from "@onepix/contracts/settings";
import type { OnePixApi } from "../../../../preload/api.js";

/** Freeze available connectors at explicit submission; no credentials or later configuration can extend this grant. */
export async function taskResearchAuthorization(
  api: OnePixApi["searchConnectors"] | undefined,
  settings: Readonly<Record<string, unknown>>,
): Promise<CreationResearchAuthorizationV1 | undefined> {
  const research = researchPreferences(settings);
  if (research.scope === "off") return undefined;
  if (!api) return freezeResearchAuthorization({research}, []);
  let view: SearchConnectorSettingsViewV1;
  try {
    view = searchConnectorSettingsViewSchema.parse(await api.get());
  } catch {
    // A failed settings request cannot grant network access or block a local turn.
    return undefined;
  }
  const connectors = view.connectors.filter(entry => entry.configured && entry.enabled).map(entry => entry.id);
  return freezeResearchAuthorization({research}, connectors);
}
