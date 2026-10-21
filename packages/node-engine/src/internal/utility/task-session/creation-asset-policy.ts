import type {CreationAuthorizationV1} from "@onepix/domain";
import type {CreationLocalToolPolicy} from "@onepix/agent-contracts";
/** Only a native user submission can change publication permission; a pipeline plan cannot grant it. */
export function creationAssetPolicy(policy:CreationLocalToolPolicy,authorization:CreationAuthorizationV1|undefined):CreationLocalToolPolicy {
 if(!authorization?.assets)return policy;
 return{...policy,asset_publication:{write_global:authorization.assets.publish_global},asset_access:{read_global:policy.asset_access?.read_global??false,write_global:policy.asset_access?.write_global??false,read_projects:authorization.assets.read_project_ids??[]}};
}
