import { describe, expect, it } from "vitest";

import {
  auditTokenPlanCompletion,
  TOKEN_PLAN_COMPLETION_REQUIRED_PATHS,
} from "../../scripts/quality/token-plan/completion-audit.mjs";

const scripts = {
  "token-plan:foundation:gate": "node scripts/run-token-plan-completion-gate.mjs foundation",
  "token-plan:media-speech:gate": "node scripts/run-token-plan-completion-gate.mjs media-speech",
  "token-plan:gate": "node scripts/run-token-plan-completion-gate.mjs all",
  "token-plan:realtime:protocol:audit": "protocol-audit",
  "token-plan:realtime:verify": "live-verify",
};

describe("Alibaba Token Plan completion audit", () => {
  it("accepts only a complete secret-free fail-closed integration", () => {
    expect(auditTokenPlanCompletion({
      existing_paths: TOKEN_PLAN_COMPLETION_REQUIRED_PATHS,
      protocol_result: "protocol-verification-required",
      protocol_status: "protocol-verification-required",
      realtime_model_verified: false,
      scripts,
      sensitive_generated_paths: [],
    })).toEqual({ blockers: [], status: "PASS_FAIL_CLOSED_REALTIME" });
  });

  it("rejects missing categories, script drift, leaked generated evidence, and realtime mismatch", () => {
    const existing = TOKEN_PLAN_COMPLETION_REQUIRED_PATHS.filter((path) =>
      !path.includes("token-plan-video")
    );
    expect(auditTokenPlanCompletion({
      existing_paths: existing,
      protocol_result: "verified",
      protocol_status: "protocol-verification-required",
      realtime_model_verified: false,
      scripts: { ...scripts, "token-plan:gate": "echo bypass" },
      sensitive_generated_paths: ["docs/quality/leaked.json"],
    }).blockers).toEqual(expect.arrayContaining([
      "TOKEN_PLAN_COMPLETION_PATH_MISSING",
      "TOKEN_PLAN_COMPLETION_SCRIPT_INVALID",
      "TOKEN_PLAN_COMPLETION_GENERATED_SECRET",
      "TOKEN_PLAN_COMPLETION_REALTIME_MISMATCH",
    ]));
  });
});
