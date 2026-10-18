import {creationResearchActionSchema,creationResearchAuthorizationSchema,type CreationAuthorizationV1,type CreationResearchAuthorizationV1} from "@onepix/domain";
import {searchConnectorSettingsViewSchema} from "@onepix/contracts/search-connectors";
import type {OnePixApi} from "../../../../preload/api.js";

/** Freeze available connectors at explicit submission; no credentials or later configuration can extend this grant. */
export async function taskResearchAuthorization(api:OnePixApi["searchConnectors"]|undefined,costPolicy:CreationAuthorizationV1["budget"]["cost_policy"]):Promise<CreationResearchAuthorizationV1>{
 const view=api===undefined?undefined:searchConnectorSettingsViewSchema.parse(await api.get());
 const connectors=view?.connectors.filter(entry=>entry.configured&&entry.enabled).map(entry=>entry.id)??[];
 return creationResearchAuthorizationSchema.parse({schema_version:1,connectors,network_policy:"public_only",
  allowed_actions:creationResearchActionSchema.options.filter(action=>action!=="web.search"||connectors.length>0),
  budget:{max_operations:null,max_network_requests:null,max_bytes:null,max_time_ms:null,cost_policy:costPolicy}});
}
