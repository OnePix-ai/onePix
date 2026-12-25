import { mkdtemp, readFile, rm } from "node:fs/promises";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

describe("unsigned native installer regression gate", () => {
  it("keeps the RC and stable builds read-only and passes the selected channel to both version checks", async () => {
    const workflow = parse(await readFile(new URL(
      "../../.github/workflows/rc-test-installers.yml", import.meta.url,
    ), "utf8"));
    const job = workflow.jobs.package;
    const steps = job.steps as { name?: string; run?: string }[];
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(job.if).toContain("github.repository == 'OnePix-ai/onePix'");
    expect(job.if).toContain("github.ref == 'refs/heads/main'");
    expect(job.if).toContain("github.ref == 'refs/heads/codex/release-0.2.0'");
    expect(job.strategy.matrix.include.map(({ target }: { target: string }) => target))
      .toEqual(["darwin-x64", "darwin-arm64", "win32-x64"]);
    expect(steps.find(step => step.run?.includes("pnpm release:version"))?.run)
      .toContain('pnpm release:version -- "$RC_VERSION" "$INSTALLER_CHANNEL" --check');
    expect(steps.find(step => step.name === "Collect installers and checksums")?.run)
      .toContain('--version "$RC_VERSION" --channel "$INSTALLER_CHANNEL"');
  });

  it("binds the packaging channel to the release branch, version and checked-out Git SHA", async () => {
    const workflow = parse(await readFile(new URL(
      "../../.github/workflows/rc-test-installers.yml", import.meta.url,
    ), "utf8"));
    const steps = workflow.jobs.package.steps as { name?: string; run: string }[];
    const gate = steps.find(step => step.name === "Check immutable source and native host")!;
    const run = promisify(execFile);
    const sha = (await run("git", ["rev-parse", "HEAD"])).stdout.trim();
    const temp = await mkdtemp(join(tmpdir(), "onepix-installer-gate-"));
    const check = async (ref: string, version: string, source = sha) => {
      const envFile = join(temp, "env");
      await rm(envFile, { force: true });
      await run("bash", ["-ec", gate.run], {
        env: {
          ...process.env, GITHUB_REF: ref, GITHUB_ENV: envFile, GITHUB_SHA: sha,
          RC_TARGET: `${process.platform}-${process.arch}`, RC_VERSION: version, RC_SOURCE_SHA: source,
        },
      });
      return readFile(envFile, "utf8");
    };
    const stable = "refs/heads/codex/release-0.2.0";
    try {
      await expect(check(stable, "0.2.0")).resolves.toContain("INSTALLER_CHANNEL=stable");
      await expect(check("refs/heads/main", "0.2.0-rc.1")).resolves.toContain("INSTALLER_CHANNEL=rc");
      await expect(check(stable, "0.2.1")).rejects.toMatchObject({ code: 1 });
      await expect(check(stable, "0.2.0-rc.1")).rejects.toMatchObject({ code: 1 });
      await expect(check("refs/heads/codex/release-0.2.1", "0.2.0")).rejects.toMatchObject({ code: 1 });
      await expect(check(stable, "0.2.0", "0".repeat(40))).rejects.toMatchObject({ code: 1 });
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform !== "darwin")("runs the macOS signature check for a stable installer", async () => {
    await expect(promisify(execFile)("bash", [
      "scripts/release/verify-rc-macos-installers.sh", "missing-onePix.app", "darwin-arm64", "0.2.0",
    ])).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining("missing-onePix.app") });
  });

  it("verifies the signed apps inside both staged macOS installers before upload", async () => {
    const workflow = parse(await readFile(new URL(
      "../../.github/workflows/rc-test-installers.yml", import.meta.url,
    ), "utf8"));
    const steps = workflow.jobs.package.steps as { name?: string; run?: string; if?: string }[];
    const gate = steps.findIndex(step => step.name === "Verify macOS installer signatures");
    expect(gate).toBeGreaterThan(steps.findIndex(step => step.name === "Collect installers and checksums"));
    expect(gate).toBeLessThan(steps.findIndex(step => step.name === "Upload verified unsigned test installers"));
    expect(steps[gate]).toMatchObject({
      if: "startsWith(matrix.target, 'darwin-')",
      run: 'bash scripts/release/verify-rc-macos-installers.sh "$RC_UNPACKED" "$RC_TARGET" "$RC_VERSION"',
    });
  });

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

  it("runs pinned target ACL regressions before building and publishing any installer artifact", async () => {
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
      "Native packaged application startup smoke", "Upload verified unsigned test installers"]) {
      expect(index(gateName)).toBeLessThan(index(name));
    }
  });

  it("sets restricted inheritable ACLs on the Windows build outputs before building", async () => {
    const workflow = parse(await readFile(new URL(
      "../../.github/workflows/rc-test-installers.yml", import.meta.url,
    ), "utf8"));
    const steps = workflow.jobs.package.steps as { name?: string; run?: string; if?: string; shell?: string }[];
    const gate = steps.findIndex(step => step.name === "Prepare restricted Windows build output directories");
    expect(gate).toBeGreaterThan(steps.findIndex(step => step.name === "Check immutable source and native host"));
    expect(gate).toBeLessThan(steps.findIndex(step => step.name === "Build and verify native helper"));
    expect(steps[gate]).toMatchObject({ if: "matrix.target == 'win32-x64'", shell: "pwsh" });
    const command = steps[gate]?.run;
    expect(command).toContain(".cache/native-fs-guard/win32-x64");
    expect(command).toContain("release/rc-test");
    expect(command).toContain("SetAccessRuleProtection($true, $false)");
    expect(command).toContain("ContainerInherit, ObjectInherit");
  });
});
