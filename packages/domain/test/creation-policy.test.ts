import { describe, expect, it } from "vitest";
import { creationAuthorizationSchema, creationParentAllowanceSchema, executionPolicySchema, canAdvanceCreationStage } from "@onepix/domain";

it("preserves explicit unlimited call authority separately from bounded monetary authority", () => {
  const budget={max_calls:null,cost_policy:{kind:"bounded",max_cost_microunits:15}};
  expect(creationAuthorizationSchema.parse({schema_version:1,execution_policy:{mode:"direct"},capabilities:["creation.compose"],budget}).budget).toEqual(budget);
  expect(creationParentAllowanceSchema.parse({schema_version:1,owner_id:"original",version:0,...budget,max_cost_microunits:15}).max_calls).toBeNull();
});

describe("creation execution policy", () => {
  it("keeps direct and approved plan execution free of stage gates", () => {
    expect(canAdvanceCreationStage({ schema_version: 1, mode: "direct", submitted_input_revision: 0 }, "final", 3, undefined)).toBe(true);
    expect(canAdvanceCreationStage({ schema_version: 1, mode: "plan_review", approved_plan_revision: null }, "script", 3, undefined)).toBe(false);
    expect(canAdvanceCreationStage({ schema_version: 1, mode: "plan_review", approved_plan_revision: 0 }, "final", 3, undefined)).toBe(true);
  });
  it("requires exact interactive stage revision or inclusive auto interval", () => {
    const p = executionPolicySchema.parse({ schema_version: 1, mode: "interactive", auto_advance_through: "script" });
    expect(canAdvanceCreationStage(p, "brief", 3, undefined)).toBe(true);
    expect(canAdvanceCreationStage(p, "script", 3, undefined)).toBe(true);
    expect(canAdvanceCreationStage(p, "assets", 3, { stage: "assets", revision: 2 })).toBe(false);
    expect(canAdvanceCreationStage(p, "assets", 3, { stage: "script", revision: 3 })).toBe(false);
    expect(canAdvanceCreationStage(p, "assets", 3, { stage: "assets", revision: 3 })).toBe(true);
    expect(canAdvanceCreationStage({ schema_version: 1, mode: "interactive" }, "script", 3, { stage: "script", revision: 2 })).toBe(false);
  });
  it.each([{ schema_version: 1, mode: "direct" }, { schema_version: 1, mode: "plan_review" }, { schema_version: 1, mode: "interactive", approved_plan_revision: 0 }, { schema_version: 1, mode: "direct", submitted_input_revision: -1 }])("rejects incomplete or mixed authorization", (p) => {
    expect(executionPolicySchema.safeParse(p).success).toBe(false);
  });
});
it.each(["asset-preparation","short-drama"] as const)("retains explicit %s capability within the same creation policy and budget",capability=>{
 const authorization={schema_version:1,execution_policy:{mode:"direct"},capabilities:["standard","asset-based","digital-human","image-to-video","action-transfer","audio-transcription","creation.compose",capability],budget:{max_calls:16,cost_policy:{kind:"unknown_allowed"}}};expect(creationAuthorizationSchema.parse(authorization)).toEqual(authorization);expect(creationAuthorizationSchema.safeParse({...authorization,capabilities:["unregistered-producer"]}).success).toBe(false);
});
