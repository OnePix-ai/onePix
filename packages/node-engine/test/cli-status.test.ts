import {expect,it} from "vitest";
import type {TaskSessionDetailViewV1} from "@onepix/contracts";
import {creationCliStatus} from "../src/cli-status.js";
const emptyPlan=()=>({phase:"conversing",creation:{recoverable_status:{code:"awaiting_plan_approval"}}}) as TaskSessionDetailViewV1;
it("requires a real selected plan before asking for plan approval",()=>{
 expect(creationCliStatus(emptyPlan())).toBe("ready");
 expect(creationCliStatus({...emptyPlan(),phase:"awaiting_approval",plan:{plan_id:"selected"} as never})).toBe("awaiting_plan_approval");
});
it("reports the actual failed planning attempt and preserves unknown precedence",()=>{
 expect(creationCliStatus(emptyPlan(),{status:"failed"})).toBe("failed");
 expect(creationCliStatus({...emptyPlan(),creation:{recoverable_status:{code:"model_result_unknown"}} as never},{status:"failed"})).toBe("unknown");
});
