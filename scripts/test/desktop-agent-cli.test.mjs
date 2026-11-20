import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, open, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const desktop = fileURLToPath(new URL("../../apps/desktop/", import.meta.url));
const executable = process.env.ONEPIX_TEST_PACKAGED_EXECUTABLE ?? require("electron");
const prefix = process.env.ONEPIX_TEST_PACKAGED_EXECUTABLE ? [] : [desktop];
const timeout = 90_000;

test("the compiled desktop CLI validates offline from the caller's working directory", async (t) => {
  const caller = await mkdtemp(join(await realpath(tmpdir()), "onepix-desktop-cli-"));
  t.after(() => rm(caller, { recursive: true, force: true }));
  await writeFile(join(caller, "inspect request.json"), JSON.stringify({
    schema_version: 1,
    task_session_id: `task_session_${"a".repeat(26)}`,
  }));

  const result = spawnSync(executable, [
    ...prefix, "--onepix-agent", "--host", "absent.json", "--credential-fd", "3",
    "validate", "inspect", "inspect request.json",
  ], { cwd: caller, encoding: "utf8", timeout });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    schema_version: 1, status: "valid", command: "inspect",
  });
});

test("the compiled desktop CLI keeps canonical statuses and exit codes", async () => {
  const cases = [
    [["capabilities"], 4, { status: "unavailable", command: "capabilities", error: "HOST_UNAVAILABLE" }],
    [["invalid-command"], 2, { status: "invalid", error: "INVALID_REQUEST" }],
  ];
  for (const [args, code, output] of cases) {
    const result = spawnSync(executable, [...prefix, "--onepix-agent", ...args], {
      encoding: "utf8",
      timeout,
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    assert.equal(result.status, code, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { schema_version: 1, ...output });
  }
});

test("the compiled desktop CLI starts the installed host and reads a private descriptor", async (t) => {
  const caller = await mkdtemp(join(await realpath(tmpdir()), "onepix-desktop-cli-"));
  t.after(() => rm(caller, { recursive: true, force: true }));
  const config = join(caller, "installation.json");
  const credentials = join(caller, "credentials.json");
  const callerPath = join(caller, "untrusted-installation-root");
  await Promise.all([
    writeFile(config, JSON.stringify({
      schema_version: 1,
      onePixRoot: join(caller, ".onepix"),
      // The compiled entry resolves its runtime from its own installation.
      resourcesRoot: callerPath,
      nativeFsGuardResourcesRoot: callerPath,
      repositoryRoot: callerPath,
      documentRuntimeRoot: callerPath,
      executionMode: process.env.ONEPIX_TEST_PACKAGED_EXECUTABLE ? "development" : "packaged",
    })),
    writeFile(credentials, JSON.stringify({ schema_version: 1, records: [] }), { mode: 0o600 }),
  ]);
  const descriptor = await open(credentials, "r");
  let result;
  try {
    result = spawnSync(executable, [
      ...prefix, "--onepix-agent", "--host", config, "--credential-fd", "3", "capabilities",
    ], { cwd: caller, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe", descriptor.fd] });
  } finally {
    await descriptor.close();
  }
  assert.ifError(result.error);
  assert.equal(result.signal, null, result.stderr);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const output = JSON.parse(result.stdout);
  assert.equal(output.status, "ready");
  assert.deepEqual(output.value.items.find(item => item.id === "host.credentials"), {
    id: "host.credentials", version: "1.0.0", availability: "ready",
  });
});
