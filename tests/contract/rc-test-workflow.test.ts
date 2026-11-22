import { readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

describe("unsigned RC native security regression gate", () => {
  it("passes a workspace-root config as one argument through the actual Bash package command", async () => {
    const workflow = parse(await readFile(new URL(
      "../../.github/workflows/rc-test-installers.yml", import.meta.url,
    ), "utf8"));
    expect(workflow.jobs.package.defaults.run.shell).toBe("bash");
    const step = workflow.jobs.package.steps.find((value: { name?: string }) => value.name === "Package unsigned test installers");
    const { stdout } = await promisify(execFile)("bash", ["-c", `pnpm() { printf '%s\\0' "$@"; }\n${step.run}`], {
      env: { ...process.env, GITHUB_WORKSPACE: "/tmp/onepix workspace", RC_PLATFORM_FLAG: "--mac", RC_ARCH_FLAG: "--x64" },
    });
    expect(stdout.split("\0").filter(Boolean)).toEqual([
      "--filter", "@onepix/desktop", "exec", "electron-builder", "--config",
      "/tmp/onepix workspace/electron-builder.rc-test.yml", "--mac", "--x64", "--publish", "never",
    ]);
  });

  it("requires host bootstrap environment regressions before inspecting an installer", async () => {
    const workflow = parse(await readFile(new URL(
      "../../.github/workflows/rc-test-installers.yml", import.meta.url,
    ), "utf8"));
    const steps = workflow.jobs.package.steps as { name?: string; run?: string; if?: string }[];
    const gate = steps.findIndex(step => step.name === "Test package bootstrap environment");
    expect(gate).toBeGreaterThanOrEqual(0);
    expect(steps[gate]?.if).toBeUndefined();
    expect(steps[gate]?.run).toBe(
      "node node_modules/vitest/vitest.mjs run tests/contract/provider-core-bootstrap.test.ts -t 'PROVIDER_CORE immutable execution context'",
    );
    expect(gate).toBeGreaterThan(steps.findIndex(step => step.name === "Install pinned dependencies"));
    expect(gate).toBeLessThan(steps.findIndex(step => step.name === "Verify actual unpacked application"));
  });

  it("runs pinned target ACL regressions before building installers and uploading evidence", async () => {
    const workflow = parse(await readFile(new URL(
      "../../.github/workflows/rc-test-installers.yml", import.meta.url,
    ), "utf8")) as {
      jobs: { package: { steps: {
        name?: string;
        run?: string;
        if?: string;
        env?: Record<string, string>;
      }[] } };
    };
    const steps = workflow.jobs.package.steps;
    const gateName = "Test native Windows filesystem contracts";
    const tests = steps.find(step => step.name === gateName);
    expect(tests).toBeDefined();
    expect(tests?.if).toBeUndefined();
    expect(tests?.env?.RC_RUST_TARGET).toBe("${{ matrix.rust_target }}");
    expect(tests?.run?.trim()).toBe([
      'cargo +1.85.1 test --locked --manifest-path native/onepix-fs-guard/Cargo.toml --target "$RC_RUST_TARGET" --lib windows_executable_acl_tests',
      'cargo +1.85.1 test --locked --manifest-path native/onepix-fs-guard/Cargo.toml --target "$RC_RUST_TARGET" --lib windows_same_object_reopen_tests -- --nocapture',
      'cargo +1.85.1 test --locked --manifest-path native/onepix-fs-guard/Cargo.toml --target "$RC_RUST_TARGET" --test windows_native -- --test-threads=1 --nocapture',
    ].join("\n"));
    const index = (name: string) => {
      const result = steps.findIndex(step => step.name === name);
      expect(result).toBeGreaterThanOrEqual(0);
      return result;
    };
    expect(index(gateName)).toBeGreaterThan(index("Check immutable source and native host"));
    for (const name of ["Build and verify native helper", "Verify actual unpacked application",
      "Native packaged application startup smoke", "Upload unsigned RC verification evidence"]) {
      expect(index(gateName)).toBeLessThan(index(name));
    }
  });

  it("uploads only the build report and checksums after package and startup verification", async () => {
    const workflow = parse(await readFile(new URL(
      "../../.github/workflows/rc-test-installers.yml", import.meta.url,
    ), "utf8")) as { jobs: Record<string, { steps: {
      name?: string;
      uses?: string;
      with?: { path: string; "if-no-files-found": string };
    }[] }> };
    const uploads = Object.values(workflow.jobs).flatMap(job => job.steps)
      .filter(step => step.uses?.startsWith("actions/upload-artifact@"));
    expect(uploads).toHaveLength(1);
    expect(uploads[0]?.with?.path.trim().split("\n")).toEqual([
      "release/rc-test/installers/BUILD-INFO.json",
      "release/rc-test/installers/SHA256SUMS.txt",
    ]);
    expect(uploads[0]?.with?.["if-no-files-found"]).toBe("error");

    const steps = workflow.jobs.package!.steps;
    const uploadIndex = steps.indexOf(uploads[0]!);
    for (const name of ["Verify actual unpacked application", "Native packaged application startup smoke",
      "Collect installer report and checksums"]) {
      const stepIndex = steps.findIndex(step => step.name === name);
      expect(stepIndex).toBeGreaterThanOrEqual(0);
      expect(stepIndex).toBeLessThan(uploadIndex);
    }
  });
});
