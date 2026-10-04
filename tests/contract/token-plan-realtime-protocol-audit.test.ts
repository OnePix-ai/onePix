import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import {
  auditTokenPlanRealtimeProtocol,
  parseTokenPlanRealtimeProtocolEvidence,
} from "../../scripts/quality/token-plan/realtime-protocol-audit.mjs";

const repositoryRoot = new URL("../../", import.meta.url);
const evidenceUrl = new URL(
  "docs/quality/aliyun-token-plan-realtime-protocol.json",
  repositoryRoot,
);

describe("Alibaba Token Plan realtime protocol audit", () => {
  it("accepts the committed verified evidence and binds it to callable code state", async () => {
    const evidence = parseTokenPlanRealtimeProtocolEvidence(JSON.parse(
      await readFile(evidenceUrl, "utf8"),
    ));

    expect(evidence).toEqual({
      schema_version: 1,
      host: "token-plan.cn-beijing.maas.aliyuncs.com",
      model: "qwen-audio-3.0-realtime-plus",
      client_events: ["session.update"],
      server_events: ["session.created", "session.updated"],
      verified_at: expect.any(String),
      result: "verified",
      sanitized_transcript_sha256: null,
    });
    expect(auditTokenPlanRealtimeProtocol({
      evidence,
      model_verified: true,
      runtime_transport: true,
    })).toEqual({ blockers: [], status: "PASS_VERIFIED" });
  });

  it("rejects secrets, extra fields, and inconsistent verification state", () => {
    const valid = {
      schema_version: 1,
      host: "token-plan.cn-beijing.maas.aliyuncs.com",
      model: "qwen-audio-3.0-realtime-plus",
      client_events: ["session.update"],
      server_events: ["session.created", "session.updated"],
      verified_at: null,
      result: "runtime-enabled",
      sanitized_transcript_sha256: null,
    } as const;

    expect(() => parseTokenPlanRealtimeProtocolEvidence({
      ...valid,
      authorization: "Bearer sk-sp-secret",
    })).toThrow("TOKEN_PLAN_REALTIME_EVIDENCE_INVALID");
    expect(() => parseTokenPlanRealtimeProtocolEvidence({
      ...valid,
      host: "dashscope.aliyuncs.com",
    })).toThrow("TOKEN_PLAN_REALTIME_EVIDENCE_INVALID");
    expect(auditTokenPlanRealtimeProtocol({
      evidence: valid,
      model_verified: false,
      runtime_transport: true,
    })).toEqual({
      blockers: ["TOKEN_PLAN_REALTIME_CODE_EVIDENCE_MISMATCH"],
      status: "FAIL",
    });
  });

  it("requires reviewed code state for successful online evidence", () => {
    const verified = parseTokenPlanRealtimeProtocolEvidence({
      schema_version: 1,
      host: "token-plan.cn-beijing.maas.aliyuncs.com",
      model: "qwen-audio-3.0-realtime-plus",
      client_events: ["session.update"],
      server_events: ["session.created", "session.updated"],
      verified_at: "2026-08-23T08:00:00.000Z",
      result: "verified",
      sanitized_transcript_sha256: null,
    });

    expect(auditTokenPlanRealtimeProtocol({
      evidence: verified,
      model_verified: false,
      runtime_transport: true,
    }).blockers).toContain("TOKEN_PLAN_REALTIME_REVIEW_REQUIRED");
    expect(auditTokenPlanRealtimeProtocol({
      evidence: verified,
      model_verified: true,
      runtime_transport: true,
    })).toEqual({ blockers: [], status: "PASS_VERIFIED" });
  });
});
