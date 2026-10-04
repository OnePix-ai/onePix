import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  createFixtureEndpointPolicy,
  startProviderFixtureServer,
} from "@onepix/testing";

import {
  ProviderVerificationMediaRcPhaseError,
  runProviderVerificationMediaRc,
  type ProviderVerificationMediaRcDependencies,
  type ProviderVerificationMediaRcExecutionContext,
} from "../smoke/provider-verification-media-rc";
import {
  executeDashScopeVideoForFixture,
} from "../smoke/provider-verification-dashscope-runtime";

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

function successDependencies(overrides: Partial<ProviderVerificationMediaRcDependencies> = {}) {
  return {
    cleanup: vi.fn(async () => undefined),
    executeDashScope: vi.fn(async (context: ProviderVerificationMediaRcExecutionContext) => {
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
        if (phase === "authentication") throw new ProviderVerificationMediaRcPhaseError("authentication");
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
  return runProviderVerificationMediaRc({
    apiKey: "secret-value",
    budgetApproved: true,
    candidate,
  }, dependencies);
}

describe("ProviderVerification safe media RC state machine", () => {
  it("emits budget-blocked evidence without credentials, cleanup, or Provider work", async () => {
    const dependencies = successDependencies();
    await expect(runProviderVerificationMediaRc({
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
    const subject = await runProviderVerificationMediaRc({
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
    const subject = await runProviderVerificationMediaRc({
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
    const subject = await runProviderVerificationMediaRc({
      apiKey: "secret-value",
      budgetApproved: true,
      candidate,
    }, dependencies);
    expect(subject).toMatchObject({ terminal_status: "FAILED" });
    expect(subject.phases.find(({ name }) => name === "download")?.status).toBe("FAILED");
    expect(subject.phases.find(({ name }) => name === "polling")?.status).toBe("NOT_RUN");
  });

  it("reports a pre-network executor failure without inventing a connection", async () => {
    const subject = await runProviderVerificationMediaRc({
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

  it("maps a post-decode verification error to safe decode failure evidence", async () => {
    const successful = successDependencies();
    const execute = successful.executeDashScope;
    successful.executeDashScope = vi.fn(async (context) => {
      await execute(context);
      throw new Error("post-decode private verification detail");
    });

    const subject = await runProviderVerificationMediaRc({
      apiKey: "secret-value",
      budgetApproved: true,
      candidate,
    }, successful);

    expect(subject).toMatchObject({ output: null, terminal_status: "FAILED" });
    expect(subject.phases.find(({ name }) => name === "decode")?.status)
      .toBe("FAILED");
    expect(JSON.stringify(subject)).not.toContain("private verification");
  });

  it("never writes the secret, constant prompt, URL, headers, ids, paths, or failures", async () => {
    const subject = await runProviderVerificationMediaRc({
      apiKey: "secret-value",
      budgetApproved: true,
      candidate,
    }, successDependencies());
    const serialized = JSON.stringify(subject).toLowerCase();
    for (const forbidden of [
      "secret-value",
      "onepix provider-platform release candidate",
      "https://",
      "authorization",
      "task_id",
      "request_id",
      "/tmp/",
      "provider body",
    ]) expect(serialized).not.toContain(forbidden);
  });

  it("runs the production DashScope composition against bounded fixtures", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-verification-dashscope-"));
    const video = new Uint8Array(await readFile(new URL(
      "../fixtures/media/provider-verification-rc-output.mp4",
      import.meta.url,
    )));
    const videoDigest = createHash("sha256").update(video).digest("hex");
    const fixture = await startProviderFixtureServer({
      routes: [
        {
          method: "POST",
          path: "/api/v1/services/aigc/video-generation/video-synthesis",
          request_body_kind: "media",
          responses: [{
            json: {
              output: { task_id: "fixture-video-1", task_status: "PENDING" },
              request_id: "fixture-request-1",
            },
            status: 200,
          }],
        },
        {
          method: "GET",
          path: "/api/v1/tasks/fixture-video-1",
          responses: [
            {
              json: {
                output: { task_id: "fixture-video-1", task_status: "PENDING" },
                request_id: "fixture-request-2",
              },
              status: 200,
            },
            {
              json: {
                output: { task_id: "fixture-video-1", task_status: "RUNNING" },
                request_id: "fixture-request-3",
              },
              status: 200,
            },
            {
              json: {
                output: {
                  end_time: "2026-08-03 09:00:01.000",
                  orig_prompt: "fixture prompt",
                  submit_time: "2026-08-03 09:00:00.000",
                  task_id: "fixture-video-1",
                  task_status: "SUCCEEDED",
                  video_url: "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/provider-verification/video.mp4?signature=fixture",
                },
                request_id: "fixture-request-4",
                usage: {
                  duration: 5,
                  input_video_duration: 0,
                  output_video_duration: 5,
                  ratio: "16:9",
                  SR: 720,
                  video_count: 1,
                },
              },
              status: 200,
            },
          ],
        },
        {
          method: "GET",
          path: "/provider-verification/video.mp4",
          responses: [{
            headers: { "content-type": "video/mp4" },
            raw: video,
            status: 200,
          }],
        },
      ],
    });
    let inspectedEvidence: {
      readonly artifactBytes: number;
      readonly artifactDigest: string;
      readonly bindingDocument: unknown;
    } | undefined;

    try {
      const subject = await executeDashScopeVideoForFixture({
        apiKey: "fixture-secret-value",
        budgetApproved: true,
        candidate,
        outputRoot: root,
        signal: new AbortController().signal,
      }, {
        endpointOrigin: fixture.origin,
        endpointPolicy: createFixtureEndpointPolicy(fixture.origin),
        forwardDownloadOrigin: fixture.origin,
        async inspectBeforeCleanup(evidence) {
          inspectedEvidence = evidence;
        },
      });

      expect(inspectedEvidence).toEqual({
        artifactBytes: video.byteLength,
        artifactDigest: videoDigest,
        bindingDocument: { bindings: [], schema_version: 2 },
      });
      expect(subject.phases.map(({ name, status }) => ({ name, status }))).toEqual([
        { name: "preflight", status: "PASSED" },
        { name: "authentication", status: "PASSED" },
        { name: "submission", status: "PASSED" },
        { name: "polling", status: "PASSED" },
        { name: "download", status: "PASSED" },
        { name: "decode", status: "PASSED" },
        { name: "cleanup", status: "PASSED" },
      ]);
      expect(subject).toMatchObject({
        external_connections: 5,
        output: {
          bytes: video.byteLength,
          duration_ms: 1_000,
          height: 720,
          sha256: videoDigest,
          width: 1_280,
        },
        paid_operations: 1,
        terminal_status: "PASSED",
      });
      expect(fixture.requests().map(({ method, path }) => `${method} ${path}`)).toEqual([
        "POST /api/v1/services/aigc/video-generation/video-synthesis",
        "GET /api/v1/tasks/fixture-video-1",
        "GET /api/v1/tasks/fixture-video-1",
        "GET /api/v1/tasks/fixture-video-1",
        "GET /provider-verification/video.mp4",
      ]);
      const submissions = fixture.requests().filter(({ method }) => method === "POST");
      expect(submissions).toHaveLength(1);
      expect(submissions[0]?.authorization_configured).toBe(true);
      expect(await readdir(root)).toEqual([]);
    } finally {
      video.fill(0);
      await fixture.close();
      await rm(root, { force: true, recursive: true });
    }
  }, 30_000);
});
