import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const skillDirectory = fileURLToPath(new URL("../../skills/onepix-cli-dev", import.meta.url));
const wrapper = join(skillDirectory, "scripts", "onepix.mjs");
const launchTimeoutMs = 30_000;
const credential = '{"fixture":"local-test-credential"}';
const credentialRef = `credential_${"s".repeat(26)}`;
const profileId = `provider_profile_${"r".repeat(26)}`;
const fakeCli = `
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";

const args = process.argv.slice(2);
assert.equal(args.shift(), "--host");
const hostPath = args.shift();
assert.ok(isAbsolute(hostPath));
const serializedHost = readFileSync(hostPath, "utf8");
const host = JSON.parse(serializedHost);
assert.equal(process.cwd(), host.repositoryRoot);

let credentialsReceived = false;
if (args[0] === "--credential-fd") {
  args.shift();
  const descriptor = Number(args.shift());
  assert.ok(Number.isSafeInteger(descriptor) && descriptor >= 3);
  const credential = ${JSON.stringify(credential)};
  assert.equal(readFileSync(descriptor, "utf8"), credential);
  assert.ok(!process.argv.some(value => value.includes("local-test-credential") || value.includes("credential-file.json")));
  assert.ok(!Object.values(process.env).some(value => value.includes("local-test-credential")));
  assert.ok(!serializedHost.includes("local-test-credential"));
  credentialsReceived = true;
}

const [command, requestPath] = args;
if (command === "capabilities") {
  assert.equal(args.length, 1);
  process.stdout.write(JSON.stringify({ schema_version: 1, status: "ready", command, value: { host, credentialsReceived } }) + "\\n");
} else {
  assert.equal(command, "inspect");
  assert.equal(args.length, 2);
  const request = JSON.parse(readFileSync(requestPath, "utf8"));
  assert.equal(request.schema_version, 1);
  const outcome = {
    a: ["awaiting_plan_approval", 10],
    b: ["awaiting_review", 11],
    c: ["pending", 12],
    d: ["unknown", 13],
  }[request.task_session_id.at(-1)];
  const [status, code] = outcome;
  process.stdout.write(JSON.stringify({ schema_version: 1, status, command, value: { task_session_id: request.task_session_id } }) + "\\n");
  process.exitCode = code;
}
`;

async function fixture(t) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "onepix-skill-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, "onepix source");
  const caller = join(root, "agent workspace");
  const dataRoot = join(root, ".onepix");
  const nativeRoot = join(repo, ".cache", "native-fs-guard", `${process.platform}-${process.arch}`);
  const documentRoot = join(repo, "apps", "desktop", "out", "document-runtime");
  await Promise.all([
    mkdir(join(repo, "scripts"), { recursive: true }),
    mkdir(join(repo, "resources"), { recursive: true }),
    mkdir(nativeRoot, { recursive: true }),
    mkdir(documentRoot, { recursive: true }),
    mkdir(caller),
  ]);
  await Promise.all([
    writeFile(join(repo, "scripts", "onepix-agent.mjs"), fakeCli),
    writeFile(join(repo, "scripts", "register-typescript-relative-loader.mjs"), ""),
    writeFile(join(repo, "package.json"), JSON.stringify({
      name: "onepix",
      scripts: { "agent:cli": "node --experimental-transform-types --import ./scripts/register-typescript-relative-loader.mjs scripts/onepix-agent.mjs" },
    })),
  ]);
  const env = { ...process.env };
  delete env.ONEPIX_REPO;
  delete env.ONEPIX_CHROMIUM;
  delete env.ONEPIX_CREDENTIALS_FILE;
  delete env.CODEX_SANDBOX;
  return {
    caller,
    dataRoot,
    repo,
    run(args, { stdio, env: overrides, entry = wrapper } = {}) {
      const result = spawnSync(process.execPath, [entry, "--data-root", dataRoot, ...args], {
        cwd: caller,
        env: { ...env, ...overrides },
        encoding: "utf8",
        stdio,
        timeout: launchTimeoutMs,
      });
      assert.ifError(result.error);
      assert.equal(result.signal, null);
      return result;
    },
  };
}

test("uses the onePix source installation from a separately installed skill", async (t) => {
  const { caller, dataRoot, repo, run } = await fixture(t);
  const installed = join(caller, "skills", "onepix-cli-dev");
  await cp(skillDirectory, installed, { recursive: true });
  const result = run(["--repo", repo, "capabilities"], {
    entry: join(installed, "scripts", "onepix.mjs"),
    env: { ONEPIX_CHROMIUM: "/this/browser/does/not/exist" },
  });

  assert.equal(result.status, 0, result.stderr);
  const { value } = JSON.parse(result.stdout);
  assert.deepEqual(value.host, {
    schema_version: 1,
    onePixRoot: dataRoot,
    resourcesRoot: join(repo, "resources"),
    nativeFsGuardResourcesRoot: join(repo, ".cache", "native-fs-guard", `${process.platform}-${process.arch}`),
    repositoryRoot: repo,
    documentRuntimeRoot: join(repo, "apps", "desktop", "out", "document-runtime"),
    executionMode: "development",
  });
});

test("source queries stay in Node even when a compiled desktop is available", { skip: process.platform === "win32" }, async (t) => {
  const { dataRoot, repo, run } = await fixture(t);
  const appRoot = join(repo, "apps", "desktop");
  const electron = join(repo, "node_modules", "electron");
  const executable = join(electron, "dist", "fixture-cli.mjs");
  await Promise.all([
    mkdir(join(appRoot, "out", "main"), { recursive: true }),
    mkdir(join(electron, "dist"), { recursive: true }),
  ]);
  const flags = [appRoot, "--onepix-agent"];
  await Promise.all([
    writeFile(join(appRoot, "out", "main", "index.js"), ""),
    writeFile(join(electron, "package.json"), '{"name":"electron","main":"index.js"}'),
    writeFile(join(electron, "path.txt"), "fixture-cli.mjs"),
    writeFile(join(electron, "index.js"), 'throw Error("launcher must use the installed binary without loading Electron npm entry");'),
    writeFile(executable, `#!/usr/bin/env node\nassert.deepEqual(process.argv.splice(2, ${flags.length}), ${JSON.stringify(flags)});\n${fakeCli}`, { mode: 0o700 }),
  ]);

  const args = ["--repo", repo, "capabilities"];
  const options = { env: { ONEPIX_CHROMIUM: "/this/browser/does/not/exist" } };
  const result = run(args, options);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const { value } = JSON.parse(result.stdout);
  assert.equal(value.host.onePixRoot, dataRoot);
  assert.equal(value.host.documentRuntimeRoot, join(appRoot, "out", "document-runtime"));
  assert.equal(value.host.render, undefined);
  assert.equal(value.credentialsReceived, false);

  await rm(executable);
  const fallback = run(args, options);
  assert.equal(fallback.status, 0, fallback.stderr || fallback.stdout);
  assert.equal(JSON.parse(fallback.stdout).value.host.render, undefined);
});

test("defaults to the same home data root as Desktop", async (t) => {
  const { repo } = await fixture(t);
  const result = spawnSync(process.execPath, [wrapper, "--repo", repo, "capabilities"], {
    encoding: "utf8",
    timeout: launchTimeoutMs,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const { value } = JSON.parse(result.stdout);
  assert.equal(value.host.onePixRoot, join(await realpath(homedir()), ".onepix"));
});

test("requires an explicit source checkout for a separately installed skill", async (t) => {
  const { dataRoot, repo } = await fixture(t);
  const installed = join(dataRoot, "skills", "onepix-cli-dev");
  await cp(skillDirectory, installed, { recursive: true });
  const result = spawnSync(process.execPath, [join(installed, "scripts", "onepix.mjs"), "--data-root", dataRoot, "capabilities"], {
    cwd: repo,
    env: { ...process.env, ONEPIX_REPO: "" },
    encoding: "utf8",
    timeout: launchTimeoutMs,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 4);
  assert.equal(JSON.parse(result.stdout).error, "SOURCE_REPOSITORY_REQUIRED");
});

for (const mode of ["development", "packaged"]) {
  test(`routes ${mode} queries and management to Node, keeping desktop execution separate`, async t => {
    const { caller, dataRoot, repo, run } = await fixture(t);
    const installed = join(caller, "skills", mode === "packaged" ? "onepix-cli" : "onepix-cli-dev");
    await cp(skillDirectory, installed, { recursive: true });
    const executable = join(caller, "desktop-unavailable.mjs");
    const runtime = join(repo, "agent-cli-runtime");
    await mkdir(runtime);
    await writeFile(join(runtime, "onepix-agent.mjs"), `
      const args = process.argv.slice(2);
      console.log(JSON.stringify({ command: args[0] === "--host" ? args[2] : args[0], cwd: process.cwd() }));
    `);
    const flags = mode === "development" ? [join(repo, "apps", "desktop"), "--onepix-agent"] : ["--onepix-agent"];
    await writeFile(join(installed, "runtime.json"), JSON.stringify({
      schema_version: 1, mode, executable, arguments: flags,
      onePixRoot: dataRoot,
      repositoryRoot: repo, resourcesRoot: repo, nativeFsGuardResourcesRoot: repo, documentRuntimeRoot: join(repo, "document-runtime"),
    }));
    const entry = join(installed, "scripts", "onepix.mjs");
    const options = { entry, env: { CODEX_SANDBOX: "seatbelt" } };
    for (const command of ["capabilities", "validate", "tasks", "inspect", "status", "cloud-tasks", "update", "undo", "cancel",
      "asset-import", "skill-export", "knowledge-import", "skill-effect-status", "skill-cancel"]) {
      const result = run([command], options);
      assert.equal(result.status, 0, result.stderr || result.stdout);
      assert.deepEqual(JSON.parse(result.stdout), { command, cwd: repo });
    }
    await writeFile(join(caller, "draft.json"), JSON.stringify({ kind: "manual", request: {} }));
    const draft = run(["create", "draft.json"], options);
    assert.equal(draft.status, 0, draft.stderr || draft.stdout);
    assert.equal(JSON.parse(draft.stdout).command, "create");
    if (process.platform !== "win32") {
      await writeFile(executable, `#!/usr/bin/env node\nimport assert from "node:assert/strict";\nassert.deepEqual(process.argv.splice(2, ${flags.length}), ${JSON.stringify(flags)});\nprocess.stdout.write("desktop");`, { mode: 0o700 });
      const desktop = run(["start"], { entry });
      assert.equal(desktop.stdout, "desktop", desktop.stderr);
      const preview = { schema_version: 1, scope: { kind: "global" }, relative_path: "pages/资产库.html" };
      await writeFile(join(caller, "preview.json"), JSON.stringify(preview));
      assert.equal(JSON.parse(run(["file-preview", "preview.json"], options).stdout).command, "file-preview");
      await writeFile(join(caller, "preview.json"), JSON.stringify({ ...preview, view: "browser" }));
      const browser = run(["file-preview", "preview.json"], { entry });
      assert.equal(browser.stdout, "desktop", browser.stderr);
      assert.equal(JSON.parse(run(["validate", "file-preview", "preview.json"], options).stdout).command, "validate");
      const recovery = run(["recover-download", "draft.json"], { entry });
      assert.equal(recovery.stdout, "desktop", recovery.stderr);
      await writeFile(join(caller, "check.json"), JSON.stringify({ refresh: true, cloud_task_key: "receipt" }));
      const check = run(["cloud-tasks", "check.json"], { entry });
      assert.equal(check.stdout, "desktop", check.stderr);
      const evaluation = run(["skill-validate", "draft.json"], { entry });
      assert.equal(evaluation.stdout, "desktop", evaluation.stderr);
      await writeFile(join(caller, "plan.json"), JSON.stringify({ kind: "agent", request: { initial_message: "Plan" } }));
      const plan = run(["create", "plan.json"], { entry });
      assert.equal(plan.stdout, "desktop", plan.stderr);
      if (process.platform === "darwin") {
        const blocked = run(["start"], options);
        assert.equal(blocked.status, 4);
        assert.equal(JSON.parse(blocked.stdout).error, "DESKTOP_SESSION_REQUIRED");
      }
    }
    await writeFile(join(runtime, "onepix-agent.mjs"), 'process.kill(process.pid, "SIGTERM");');
    if (process.platform !== "win32") {
      const interrupted = run(["tasks"], options);
      assert.equal(interrupted.status, 13);
      assert.deepEqual(JSON.parse(interrupted.stdout), {
        schema_version: 1, status: "unknown", error: "CLI_PROCESS_INTERRUPTED", signal: "SIGTERM",
      });
    }
  });
}

test("opens request paths relative to the invoking agent and preserves CLI outcomes", async (t) => {
  const { caller, repo, run } = await fixture(t);
  const outcomes = [
    ["a", "awaiting_plan_approval", 10],
    ["b", "awaiting_review", 11],
    ["c", "pending", 12],
    ["d", "unknown", 13],
  ];
  for (const [suffix, status, code] of outcomes) {
    const task = `task_session_${suffix.repeat(26)}`;
    await writeFile(join(caller, "inspect request.json"), JSON.stringify({ schema_version: 1, task_session_id: task }));

    const result = run(["inspect", "inspect request.json"], { env: { ONEPIX_REPO: repo } });

    assert.equal(result.status, code, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      schema_version: 1,
      command: "inspect",
      status,
      value: { task_session_id: task },
    });
  }
});

test("passes a local credential file through a private descriptor", async (t) => {
  const { caller, repo, run } = await fixture(t);
  const path = join(caller, "credential-file.json");
  await writeFile(path, credential, { mode: 0o600 });

  const result = run(["--repo", repo, "--credentials", path, "capabilities"]);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).value.credentialsReceived, true);
  assert.doesNotMatch(result.stdout + result.stderr, /local-test-credential|credential-file\.json/u);
});

test("forwards an inherited credential descriptor to the source CLI", async (t) => {
  const { caller, repo, run } = await fixture(t);
  const path = join(caller, "credential-file.json");
  await writeFile(path, credential, { mode: 0o600 });
  const descriptor = openSync(path, "r");
  t.after(() => closeSync(descriptor));

  const result = run(["--repo", repo, "--credential-fd", "4", "capabilities"], {
    stdio: ["ignore", "pipe", "pipe", "ignore", descriptor],
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).value.credentialsReceived, true);
  assert.doesNotMatch(result.stdout + result.stderr, /local-test-credential|credential-file\.json/u);
});

function assertModelsUnavailable(result) {
  assert.equal(result.status, 4, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.schema_version, 1);
  assert.equal(output.status, "unavailable");
  assert.equal(output.error, "MODEL_CONFIGURATION_REQUIRED");
  assert.match(output.hint, /onePix.*Settings/u);
}

test("directs the user to onePix Settings when there is no usable video model", async (t) => {
  const { dataRoot, repo, run } = await fixture(t);
  assertModelsUnavailable(run(["--repo", repo, "models", "video"]));

  const config = join(dataRoot, "config");
  await mkdir(config, { recursive: true });
  await writeFile(join(config, "providers.json"), JSON.stringify(providerSettings(false)));

  assertModelsUnavailable(run(["--repo", repo, "models", "video"]));
});

test("lists usable video model IDs without returning provider settings", async (t) => {
  const { dataRoot, repo, run } = await fixture(t);
  const config = join(dataRoot, "config");
  await mkdir(config, { recursive: true });
  await writeFile(join(config, "providers.json"), JSON.stringify(providerSettings(true)));

  const result = run(["--repo", repo, "models", "video"]);

  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.schema_version, 1);
  assert.equal(output.status, "ready");
  assert.deepEqual(output.value.models, [{
    provider_id: "volcengine-agent-plan",
    profile_id: profileId,
    model_id: "ready-video",
    capabilities: ["video"],
    requires_credentials: true,
  }]);
  assert.doesNotMatch(result.stdout + result.stderr, /private\.example|credential_s{26}/u);
});

function providerSettings(includeReady) {
  const providerId = "volcengine-agent-plan";
  const adapter = { id: providerId, version: "1.0.0" };
  const model = (model_id, verified, catalog_status) => ({
    adapter,
    capabilities: ["video"],
    catalog_status,
    input_modalities: ["image"],
    model_id,
    output_modalities: ["video"],
    parameter_schema: {},
    provider_id: providerId,
    verified,
    version: "1.0.0",
  });
  const profile = {
    adapter,
    alias: "Agent Plan",
    config: {},
    credential_kind: "bearer",
    credential_ref: credentialRef,
    display_name: "Agent Plan",
    enabled: true,
    endpoint: { kind: "https", origin: "https://private.example", proxy: null },
    limits: {
      concurrency: 1,
      connect_timeout_ms: 1000,
      first_byte_timeout_ms: 1000,
      idle_timeout_ms: 1000,
      max_attempts: 1,
      retry_base_delay_ms: 100,
      retry_max_delay_ms: 100,
      total_timeout_ms: 3000,
    },
    profile_id: profileId,
    provider_id: providerId,
    result_origins: [],
    template_id: providerId,
    template_version: 1,
  };
  const models = [model("unverified-video", false, "available"), model("pending-video", true, "pending")];
  if (includeReady) models.push(model("ready-video", true, "available"));
  return {
    schema_version: 6,
    agent_defaults: {},
    defaults: {},
    profiles: [
      { ...profile, models },
      { ...profile, alias: "Disabled Agent Plan", enabled: false, profile_id: `provider_profile_${"d".repeat(26)}`, models: [model("disabled-video", true, "available")] },
    ],
    revision: 1,
  };
}
