import { describe, expect, it, vi } from "vitest";

import {
  M5EMediaRcPhaseError,
  runM5EMediaRc,
  type M5EMediaRcDependencies,
  type M5EMediaRcExecutionContext,
} from "../smoke/m5e-media-rc";

const candidate = "a".repeat(40);
const output = Object.freeze({
  bytes: 1,
  container: "mov,mp4,m4a,3gp,3g2,mj2",
  duration_ms: 2_000,
  height: 720,
  mime_type: "video/mp4",
  sha256: "b".repeat(64),
  video_codec: "h264",
  width: 1_280,
});

function clock() {
  let tick = Date.parse("2026-08-03T01:00:00.000Z");
  return () => new Date(tick++);
}

function successDependencies(overrides: Partial<M5EMediaRcDependencies> = {}) {
  return {
    cleanup: vi.fn(async () => undefined),
    executeDashScope: vi.fn(async (context: M5EMediaRcExecutionContext) => {
      const {
        credential,
        recordExternalConnection,
        runAcceptedSubmission,
        runPhase,
      } = context;
      expect(new TextDecoder().decode(credential)).toBe("secret-value");
      await runAcceptedSubmission(async () => {
        recordExternalConnection();
      });
      await runPhase("polling", async () => {
        recordExternalConnection();
      });
      await runPhase("download", async () => {
        recordExternalConnection();
      });
      await runPhase("decode", async () => undefined);
      return output;
    }),
    now: clock(),
    ...overrides,
  };
}

async function failedAt(
  phase: "authentication" | "submission" | "polling" | "download" | "decode" | "cleanup",
) {
  const dependencies = successDependencies();
  dependencies.executeDashScope = vi.fn(async ({
    recordExternalConnection,
    runAcceptedSubmission,
    runPhase,
  }) => {
    if (phase === "authentication" || phase === "submission") {
      await runAcceptedSubmission(async () => {
        recordExternalConnection();
        if (phase === "authentication") throw new M5EMediaRcPhaseError("authentication");
        throw new Error("provider body must never escape");
      });
      throw new Error("unreachable");
    }
    await runAcceptedSubmission(async () => {
      recordExternalConnection();
    });
    for (const current of ["polling", "download", "decode"] as const) {
      await runPhase(current, async () => {
        if (current !== "decode") recordExternalConnection();
        if (current === phase) throw new Error("provider body must never escape");
      });
    }
    return output;
  });
  if (phase === "cleanup") {
    dependencies.executeDashScope = successDependencies().executeDashScope;
    dependencies.cleanup = vi.fn(async () => {
      throw new Error("private path /tmp/video.mp4");
    });
  }
  return runM5EMediaRc({
    apiKey: "secret-value",
    budgetApproved: true,
    candidate,
  }, dependencies);
}

describe("M5E safe media RC state machine", () => {
  it("emits budget-blocked evidence without credentials, cleanup, or Provider work", async () => {
    const dependencies = successDependencies();
    await expect(runM5EMediaRc({
      apiKey: undefined,
      budgetApproved: false,
      candidate,
    }, dependencies)).resolves.toMatchObject({
      external_connections: 0,
      paid_operations: 0,
      safe_reason: "budget-not-approved",
      terminal_status: "BUDGET_BLOCKED",
    });
    expect(dependencies.executeDashScope).not.toHaveBeenCalled();
    expect(dependencies.cleanup).not.toHaveBeenCalled();
  });

  it("emits credential-unavailable evidence without Provider work", async () => {
    const dependencies = successDependencies();
    const subject = await runM5EMediaRc({
      apiKey: undefined,
      budgetApproved: true,
      candidate,
    }, dependencies);
    expect(subject).toMatchObject({
      external_connections: 0,
      paid_operations: 0,
      safe_reason: "credential-unavailable",
      terminal_status: "SKIPPED",
    });
    expect(subject.phases.map(({ status }) => status)).toEqual([
      "PASSED", "NOT_RUN", "NOT_RUN", "NOT_RUN", "NOT_RUN", "NOT_RUN", "NOT_RUN",
    ]);
    expect(dependencies.executeDashScope).not.toHaveBeenCalled();
  });

  it("records one accepted paid submission and zeroes credential bytes", async () => {
    let captured: Uint8Array | undefined;
    const dependencies = successDependencies();
    const execute = dependencies.executeDashScope;
    dependencies.executeDashScope = vi.fn(async (context) => {
      captured = context.credential;
      return execute(context);
    });
    const subject = await runM5EMediaRc({
      apiKey: "secret-value",
      budgetApproved: true,
      candidate,
    }, dependencies);

    expect(subject).toMatchObject({
      external_connections: 3,
      output,
      paid_operations: 1,
      safe_reason: null,
      terminal_status: "PASSED",
    });
    expect(subject.phases.map(({ status }) => status)).toEqual(Array(7).fill("PASSED"));
    expect(dependencies.cleanup).toHaveBeenCalledOnce();
    expect(captured).toBeDefined();
    expect([...captured!]).toEqual(Array(captured!.length).fill(0));
  });

  it.each([
    "authentication",
    "submission",
    "polling",
    "download",
    "decode",
    "cleanup",
  ] as const)("returns only safe FAILED evidence for %s failure", async (phase) => {
    const subject = await failedAt(phase);
    expect(subject).toMatchObject({
      output: null,
      safe_reason: "phase-failed",
      terminal_status: "FAILED",
    });
    expect(subject.phases.find(({ name }) => name === phase)?.status).toBe("FAILED");
    expect(JSON.stringify(subject)).not.toContain("provider body");
    expect(JSON.stringify(subject)).not.toContain("/tmp/video.mp4");
  });

  it("fails closed when a dependency attempts phases out of order", async () => {
    const dependencies = successDependencies({
      executeDashScope: vi.fn(async ({
        recordExternalConnection,
        runAcceptedSubmission,
        runPhase,
      }) => {
        await runAcceptedSubmission(async () => recordExternalConnection());
        await runPhase("download", async () => recordExternalConnection());
        return output;
      }),
    });
    const subject = await runM5EMediaRc({
      apiKey: "secret-value",
      budgetApproved: true,
      candidate,
    }, dependencies);
    expect(subject).toMatchObject({ terminal_status: "FAILED" });
    expect(subject.phases.find(({ name }) => name === "download")?.status).toBe("FAILED");
    expect(subject.phases.find(({ name }) => name === "polling")?.status).toBe("NOT_RUN");
  });

  it("reports a pre-network executor failure without inventing a connection", async () => {
    const subject = await runM5EMediaRc({
      apiKey: "secret-value",
      budgetApproved: true,
      candidate,
    }, successDependencies({
      executeDashScope: vi.fn(async () => {
        throw new Error("local executor unavailable");
      }),
    }));
    expect(subject).toMatchObject({
      external_connections: 0,
      paid_operations: 0,
      terminal_status: "FAILED",
    });
    expect(subject.phases.find(({ name }) => name === "authentication")?.status)
      .toBe("FAILED");
  });

  it("never writes the secret, constant prompt, URL, headers, ids, paths, or failures", async () => {
    const subject = await runM5EMediaRc({
      apiKey: "secret-value",
      budgetApproved: true,
      candidate,
    }, successDependencies());
    const serialized = JSON.stringify(subject).toLowerCase();
    for (const forbidden of [
      "secret-value",
      "onepix m5 release candidate",
      "https://",
      "authorization",
      "task_id",
      "request_id",
      "/tmp/",
      "provider body",
    ]) expect(serialized).not.toContain(forbidden);
  });
});
