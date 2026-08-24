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
  it("accepts only a complete secret-free callable integration", () => {
    expect(auditTokenPlanCompletion({
      catalog_route_valid: true,
      existing_paths: TOKEN_PLAN_COMPLETION_REQUIRED_PATHS,
      protocol_result: "runtime-enabled",
      realtime_model_verified: true,
      realtime_runtime_available: true,
      scripts,
      sensitive_generated_paths: [],
    })).toEqual({ blockers: [], status: "PASS_RUNTIME_ENABLED_REALTIME" });
  });

  it("rejects missing categories, script drift, leaked generated evidence, and realtime mismatch", () => {
    const existing = TOKEN_PLAN_COMPLETION_REQUIRED_PATHS.filter((path) =>
      !path.includes("token-plan-video")
    );
    expect(auditTokenPlanCompletion({
      catalog_route_valid: false,
      existing_paths: existing,
      protocol_result: "verified",
      realtime_model_verified: false,
      realtime_runtime_available: false,
      scripts: { ...scripts, "token-plan:gate": "echo bypass" },
      sensitive_generated_paths: ["docs/quality/leaked.json"],
    }).blockers).toEqual(expect.arrayContaining([
      "TOKEN_PLAN_COMPLETION_PATH_MISSING",
      "TOKEN_PLAN_COMPLETION_CATALOG_ROUTE_INVALID",
      "TOKEN_PLAN_COMPLETION_SCRIPT_INVALID",
      "TOKEN_PLAN_COMPLETION_GENERATED_SECRET",
      "TOKEN_PLAN_COMPLETION_REALTIME_MISMATCH",
    ]));
  });
});
