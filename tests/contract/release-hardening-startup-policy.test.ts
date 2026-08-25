import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  createStartupReport,
  RELEASE_HARDENING_STARTUP_PROTOCOL,
  RELEASE_HARDENING_STARTUP_READINESS,
  releaseHardeningStartupEnvironment,
  resolveReleaseHardeningStartupExecutable,
  runStartupProtocol,
} from "../../scripts/quality/release-hardening/startup.mjs";

const candidate = "a".repeat(40);

function launch(
  kind: "cold" | "warm",
  launchIndex: number,
  durationMs = 1_000 + launchIndex,
) {
  const started = 1_000_000_000n + BigInt(launchIndex) * 30_000_000_000n;
  return {
    duration_ms: durationMs,
    launch_index: launchIndex,
    profile_mode: kind === "cold" ? "fresh" : "retained",
    readiness: {
      closed_preload_health: true,
      production_template_catalog: true,
      trusted_renderer_mount: true,
      utility_ready: true,
    },
    ready_ns: String(started + BigInt(durationMs) * 1_000_000n),
    started_ns: String(started),
  } as const;
}

function reportInput() {
  return {
    candidate_sha: candidate,
    cold_launches: Array.from({ length: 10 }, (_, index) =>
      launch("cold", index)
    ),
    external_request_count: 0,
    orphan_process_count: 0,
    paid_operation_count: 0,
    runtime_target: "darwin-arm64",
    warm_launches: Array.from({ length: 10 }, (_, index) =>
      launch("warm", index)
    ),
  };
}

describe("ReleaseHardening startup policy", () => {
  it("isolates the macOS application home as well as Electron user data", () => {
    const profile = resolve("fixtures", "release-hardening-profile");
    expect(releaseHardeningStartupEnvironment(
      "darwin",
      profile,
      { HOME: "/Users/real", SAFE: "kept" },
    )).toMatchObject({
      CFFIXED_USER_HOME: profile,
      ELECTRON_ENABLE_LOGGING: "1",
      HOME: profile,
      SAFE: "kept",
      USERPROFILE: profile,
    });
  });

  it("confines protected target executables to the matching release layout", () => {
    const repositoryRoot = resolve(import.meta.dirname, "../..");
    expect(resolveReleaseHardeningStartupExecutable("darwin-arm64", {
      ONEPIX_RELEASE_HARDENING_EXECUTABLE:
        "release/protected/mac-arm64/onePix.app/Contents/MacOS/onePix",
    })).toBe(resolve(
      repositoryRoot,
      "release/protected/mac-arm64/onePix.app/Contents/MacOS/onePix",
    ));
    expect(() => resolveReleaseHardeningStartupExecutable("darwin-arm64", {
      ONEPIX_RELEASE_HARDENING_EXECUTABLE: "release/protected/mac/onePix.app/Contents/MacOS/onePix",
    })).toThrow(/target|executable/iu);
    expect(() => resolveReleaseHardeningStartupExecutable("win32-x64", {
      ONEPIX_RELEASE_HARDENING_EXECUTABLE: "../../private/onePix.exe",
    })).toThrow(/target|executable/iu);
  });

  it("builds the desktop before packaging and collecting startup evidence", async () => {
    const manifest = JSON.parse(
      await readFile(resolve(import.meta.dirname, "../../package.json"), "utf8"),
    ) as { scripts: Record<string, string> };

    expect(manifest.scripts["release-hardening:startup"]).toBe(
      "pnpm --filter @onepix/desktop build && pnpm package:current && node scripts/quality/release-hardening/startup.mjs",
    );
  });

  it("defines ten cold and ten warm launches against the complete readiness boundary", () => {
    expect(RELEASE_HARDENING_STARTUP_PROTOCOL).toEqual({
      cold_launches: 10,
      max_launch_ms: 20_000,
      p95_launch_ms: 15_000,
      warm_launches: 10,
    });
    expect(RELEASE_HARDENING_STARTUP_READINESS).toEqual([
      "trusted_renderer_mount",
      "closed_preload_health",
      "utility_ready",
      "production_template_catalog",
    ]);
  });

  it("retains raw observations and enforces p95 and maximum budgets", () => {
    const report = createStartupReport(reportInput());

    expect(report.cold_launches).toHaveLength(10);
    expect(report.warm_launches).toHaveLength(10);
    expect(report.summary).toEqual({
      cold: { max_ms: 1_009, p95_ms: 1_009, pass: true },
      warm: { max_ms: 1_009, p95_ms: 1_009, pass: true },
    });
    expect(Object.isFrozen(report)).toBe(true);

    const slowP95 = reportInput();
    slowP95.cold_launches = slowP95.cold_launches.map((sample, index) =>
      index === 0 ? launch("cold", index, 15_001) : sample
    );
    expect(() => createStartupReport(slowP95)).toThrow(/p95/iu);

    const slowMaximum = reportInput();
    slowMaximum.warm_launches = slowMaximum.warm_launches.map((sample, index) =>
      index === 0 ? launch("warm", index, 20_001) : sample
    );
    expect(() => createStartupReport(slowMaximum)).toThrow(/maximum/iu);
  });

  it("fails closed on missing samples, incomplete readiness, unsafe work, or orphans", () => {
    const input = reportInput();
    expect(() => createStartupReport({
      ...input,
      cold_launches: input.cold_launches.slice(1),
    })).toThrow(/ten cold/iu);
    expect(() => createStartupReport({
      ...input,
      warm_launches: input.warm_launches.map((sample, index) => index === 3
        ? {
            ...sample,
            readiness: { ...sample.readiness, utility_ready: false },
          }
        : sample),
    })).toThrow(/readiness/iu);
    for (const unsafe of [
      { external_request_count: 1 },
      { orphan_process_count: 1 },
      { paid_operation_count: 1 },
    ]) {
      expect(() => createStartupReport({ ...input, ...unsafe })).toThrow();
    }
  });

  it("runs fresh and retained profiles sequentially and cleans every owned launch", async () => {
    const calls: string[] = [];
    let active = 0;
    let maximumActive = 0;
    const report = await runStartupProtocol({
      candidateSha: candidate,
      cleanup: async ({ kind, launchIndex }: { kind: string; launchIndex: number }) => {
        calls.push(`cleanup:${kind}:${launchIndex}`);
      },
      launch: async ({ kind, launchIndex, profileMode }: {
        kind: "cold" | "warm";
        launchIndex: number;
        profileMode: "fresh" | "retained";
      }) => {
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        calls.push(`launch:${kind}:${launchIndex}:${profileMode}`);
        active -= 1;
        return launch(kind, launchIndex);
      },
      runtimeTarget: "darwin-arm64",
    });

    expect(report.summary.cold.pass).toBe(true);
    expect(report.summary.warm.pass).toBe(true);
    expect(maximumActive).toBe(1);
    expect(calls.filter((value) => value.startsWith("launch:"))).toHaveLength(20);
    expect(calls.filter((value) => value.startsWith("cleanup:"))).toHaveLength(20);
    expect(calls[0]).toBe("launch:cold:0:fresh");
    expect(calls.at(-2)).toBe("launch:warm:9:retained");
  });
});
