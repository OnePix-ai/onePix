import {expect,it} from "vitest";
import type {TaskSessionDetailViewV1} from "@onepix/contracts";
import {creationCliProgress,creationCliStatus} from "../src/cli-status.js";
const emptyPlan=()=>({phase:"conversing",creation:{recoverable_status:{code:"awaiting_plan_approval"}}}) as TaskSessionDetailViewV1;
it("requires a real selected plan before asking for plan approval",()=>{
 expect(creationCliStatus(emptyPlan())).toBe("ready");
 expect(creationCliStatus({...emptyPlan(),phase:"awaiting_approval",plan:{plan_id:"selected"} as never})).toBe("awaiting_plan_approval");
});
it("reports the actual failed planning attempt and preserves unknown precedence",()=>{
 expect(creationCliStatus(emptyPlan(),{status:"failed"})).toBe("failed");
 expect(creationCliStatus({...emptyPlan(),creation:{recoverable_status:{code:"model_result_unknown"}} as never},{status:"failed"})).toBe("unknown");
});

it("never suggests re-dispatching an operation with unknown results", () => {
  const current = {
    ...emptyPlan(),
    task_session_id: "task_session_" + "a".repeat(26),
    revision: 4,
    creation: { recoverable_status: { code: "execution_result_unknown" }, document_revision: 2, current_stage: "final" },
    runs: [],
  } as unknown as TaskSessionDetailViewV1;
  expect(creationCliProgress(current, "unknown")).toMatchObject({
    task_session_id: current.task_session_id, document_revision: 2, reason: "execution_result_unknown",
    state: "unknown", next_action: "inspect",
  });
  expect(creationCliProgress({ ...current, creation_resume_available: true }, "unknown")).toMatchObject({
    next_action: "continue",
  });
});
