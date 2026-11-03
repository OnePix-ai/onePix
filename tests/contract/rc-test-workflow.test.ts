import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

describe("unsigned RC native security regression gate", () => {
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
});
