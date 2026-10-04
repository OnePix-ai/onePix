import { execFile } from "node:child_process";
import { access, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// @ts-expect-error Executable capability inventory intentionally has no declaration file.
import { validateCapabilityInventory, verifyCapabilityInventory } from "../../scripts/quality/repository/capability-inventory.mjs";

const execFileAsync = promisify(execFile);
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const inventoryPath = resolve(repositoryRoot, "docs/quality/capability-inventory.json");
const inventoryModulePath = resolve(repositoryRoot, "scripts/quality/repository/capability-inventory.mjs");
const expectedCapabilityGroups = [
  "compatibility-baseline",
  "desktop-foundation",
  "deterministic-core",
  "media-resources",
  "standard-pipeline",
  "provider-platform",
  "specialized-pipelines",
  "desktop-workflows",
  "release-hardening",
  "agent-creation",
] as const;

function resolveRepositoryPath(path: string): string {
  expect(isAbsolute(path)).toBe(false);
  const resolved = resolve(repositoryRoot, path);
  const fromRoot = relative(repositoryRoot, resolved);
  expect(fromRoot === ".." || fromRoot.startsWith("../") || isAbsolute(fromRoot)).toBe(false);
  return resolved;
}

describe("capability inventory", () => {
  it("validates the schema-2 capability groups", async () => {
    const source = await readFile(inventoryPath, "utf8");
    const inventory = await verifyCapabilityInventory(repositoryRoot, JSON.parse(source));

    expect(inventory.schema_version).toBe(2);
    expect(inventory).not.toHaveProperty("source_task_id");
    expect(inventory).not.toHaveProperty("milestones");
    expect(inventory.capability_groups.map(({ id }: { id: string }) => id)).toEqual(expectedCapabilityGroups);
    expect(new Set(inventory.capability_groups.map(({ id }: { id: string }) => id)).size)
      .toBe(inventory.capability_groups.length);
    expect(new Set(inventory.capability_groups.flatMap(({ capabilities }: { capabilities: string[] }) => capabilities)).size)
      .toBe(inventory.capability_groups.flatMap(({ capabilities }: { capabilities: string[] }) => capabilities).length);
    expect(source).not.toContain("docs/migration/");

    for (const group of inventory.capability_groups) {
      expect(group.capabilities.length).toBeGreaterThan(0);
      expect(group.owners.length).toBeGreaterThan(0);
      expect(group.tests.length).toBeGreaterThan(0);
      expect(group.gates.length).toBeGreaterThan(0);
      expect(group.verification).toEqual({ local_status: "PASS" });
      await Promise.all([
        ...group.owners.map((path: string) => access(resolveRepositoryPath(path))),
        ...group.tests.map((path: string) => access(resolveRepositoryPath(path))),
      ]);
    }
  });

  it("preserves the provider platform associations through semantic substitution", async () => {
    const inventory = await verifyCapabilityInventory(
      repositoryRoot,
      JSON.parse(await readFile(inventoryPath, "utf8")),
    );
    const providerPlatform = inventory.capability_groups.find(
      ({ id }: { id: string }) => id === "provider-platform",
    );

    expect(providerPlatform?.capabilities).toEqual(["provider-adapters", "speech-providers"]);
    expect(providerPlatform?.owners).toEqual([
      "packages/provider-adapters",
      "apps/desktop/src/utility/provider",
      "apps/desktop/src/utility/speech",
    ]);
    expect(providerPlatform?.tests).toEqual([
      "packages/provider-adapters/test/dashscope-image.test.ts",
      "packages/provider-adapters/test/openai-compatible-text.test.ts",
      "packages/provider-adapters/test/edge-speech-registration.test.ts",
    ]);
    expect(providerPlatform?.gates).toEqual(["pnpm provider-verification:gate"]);
  });

  it("rejects missing or malformed capability verification", async () => {
    const inventory = JSON.parse(await readFile(inventoryPath, "utf8"));

    const withoutVerification = structuredClone(inventory);
    delete withoutVerification.capability_groups[0].verification;
    expect(() => validateCapabilityInventory(withoutVerification))
      .toThrow(/compatibility-baseline verification/u);

    const withUnavailableLocalStatus = structuredClone(inventory);
    withUnavailableLocalStatus.capability_groups[1].verification.local_status = "NOT_AVAILABLE";
    expect(() => validateCapabilityInventory(withUnavailableLocalStatus))
      .toThrow(/desktop-foundation verification/u);

    const withHistoricalAuditAnchor = structuredClone(inventory);
    const historicalMilestoneAnchor = ["m", "2-deterministic-kernel"].join("");
    withHistoricalAuditAnchor.capability_groups[2].verification.audit_anchor =
      `docs/migration/final-completion-audit.md#${historicalMilestoneAnchor}`;
    expect(() => validateCapabilityInventory(withHistoricalAuditAnchor))
      .toThrow(/deterministic-core verification/u);
  });

  it("rejects deprecated and unexpected schema fields", async () => {
    const inventory = JSON.parse(await readFile(inventoryPath, "utf8"));

    expect(() => validateCapabilityInventory({
      ...inventory,
      source_task_id: "deprecated-task-id",
    })).toThrow(/fields/u);
    expect(() => validateCapabilityInventory({
      ...inventory,
      milestones: [],
    })).toThrow(/fields/u);

    const withUnexpectedGroupField = structuredClone(inventory);
    withUnexpectedGroupField.capability_groups[0].evidence = {};
    expect(() => validateCapabilityInventory(withUnexpectedGroupField)).toThrow(/fields/u);
  });

  it("rejects existing paths that are not canonical repository-relative paths", async () => {
    const inventory = JSON.parse(await readFile(inventoryPath, "utf8"));
    const absoluteExistingPath = repositoryRoot;
    const traversalExistingPath = "..";
    await access(absoluteExistingPath);
    await access(resolve(repositoryRoot, traversalExistingPath));

    const withAbsoluteOwner = structuredClone(inventory);
    withAbsoluteOwner.capability_groups[0].owners = [absoluteExistingPath];
    expect(() => validateCapabilityInventory(withAbsoluteOwner)).toThrow(/canonical repository-relative/u);

    const withTraversalTest = structuredClone(inventory);
    withTraversalTest.capability_groups[0].tests = [traversalExistingPath];
    expect(() => validateCapabilityInventory(withTraversalTest)).toThrow(/canonical repository-relative/u);
  });

  it("rejects an inventory path that physically escapes through an in-repository symlink", async (context) => {
    const inventory = JSON.parse(await readFile(inventoryPath, "utf8"));
    const symlinkName = ".capability-inventory-external-target";
    const symlinkPath = resolve(repositoryRoot, symlinkName);
    try {
      await symlink(tmpdir(), symlinkPath, "dir");
    } catch (error: unknown) {
      if (error && typeof error === "object" && "code" in error && (error.code === "EPERM" || error.code === "EACCES" || error.code === "ENOTSUP")) {
        context.skip();
        return;
      }
      throw error;
    }
    try {
      const escapingInventory = structuredClone(inventory);
      escapingInventory.capability_groups[0].owners = [symlinkName];
      await expect(verifyCapabilityInventory(repositoryRoot, escapingInventory)).rejects.toThrow(/resolves outside/u);
    } finally {
      await rm(symlinkPath, { force: true });
    }
  });

  it("emits the stable capability inventory success token", async () => {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [inventoryModulePath],
      { cwd: repositoryRoot, encoding: "utf8" },
    );
    expect(stderr).toBe("");
    expect(stdout).toBe("CAPABILITY_INVENTORY_VALID groups=10\n");
  });
});
