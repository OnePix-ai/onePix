import type {TaskSessionDetailViewV1} from "@onepix/contracts";
import type {CreationAuthorizationV1} from "@onepix/domain";

/** An explicit new submission may loosen its work's saved ceiling; settings edits alone never do. */
export function creationBudgetExpansion(detail:TaskSessionDetailViewV1,budget:CreationAuthorizationV1["budget"]){
 const parent=detail.creation_parent_allowance;
 if(!parent||!detail.creation)return undefined;
 const oldCost=parent.cost_policy??{kind:"bounded" as const,max_cost_microunits:parent.max_cost_microunits};
 const oldTools=parent.max_tool_calls??null,newTools=budget.max_tool_calls??null;
 const max_tool_calls=oldTools===null||newTools===null?null:Math.max(oldTools,newTools);
 const max_calls=parent.max_calls===null||budget.max_calls===null?null:Math.max(parent.max_calls,budget.max_calls);
 const cost_policy=oldCost.kind==="unknown_allowed"||budget.cost_policy.kind==="unknown_allowed"?{kind:"unknown_allowed" as const}:{kind:"bounded" as const,max_cost_microunits:Math.max(oldCost.max_cost_microunits,budget.cost_policy.max_cost_microunits)};
 if(max_calls===parent.max_calls&&max_tool_calls===oldTools&&JSON.stringify(cost_policy)===JSON.stringify(oldCost))return undefined;
 return {max_calls,...(parent.max_tool_calls!==undefined||budget.max_tool_calls!==undefined?{max_tool_calls}:{}),cost_policy};
}
