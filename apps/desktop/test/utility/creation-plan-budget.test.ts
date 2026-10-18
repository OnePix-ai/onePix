import { expect, it, vi } from "vitest";
import { resolveCreationPlanBudget } from "../../src/utility/task-session/creation-plan-entry.js";

const intent=vi.hoisted(()=>({current:undefined as unknown}));
vi.mock("../../../../packages/node-engine/src/internal/utility/task-session/creation-intent.js",()=>({currentCreationIntent:async()=>intent.current}));

it("uses the activated user intent budget for a new approval while retaining original initialization fallback",async()=>{
 const original={max_calls:2,max_cost_microunits:10,cost_policy:{kind:"bounded",max_cost_microunits:10}};
 const next={max_calls:null,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}};
 const entry={initializations:{get:async()=>({budget:original})}} as unknown as Parameters<typeof resolveCreationPlanBudget>[0];
 intent.current={grant:{budget:next}};
 expect(await resolveCreationPlanBudget(entry,"task_session_fixture")).toEqual(next);
 intent.current=undefined;
 expect(await resolveCreationPlanBudget(entry,"task_session_fixture")).toEqual(original);
});
