import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, open, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { _electron as electron } from "@playwright/test";

const require = createRequire(import.meta.url);
const desktop = fileURLToPath(new URL("../../apps/desktop/", import.meta.url));
const executable = process.env.ONEPIX_TEST_PACKAGED_EXECUTABLE ?? require("electron");
const prefix = process.env.ONEPIX_TEST_PACKAGED_EXECUTABLE ? [] : [desktop];
const timeout = 90_000;
const runFile = promisify(execFile);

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

test("the compiled desktop CLI makes and verifies a video from registered project media", async t => {
  const caller = await mkdtemp(join(await realpath(tmpdir()), "onepix-cli-production-"));
  t.after(() => rm(caller, { recursive: true, force: true }));
  const home = join(caller, "home");
  const project = join(caller, "Approved project media");
  const profile = join(caller, "electron-profile");
  await Promise.all([mkdir(home), mkdir(project), mkdir(profile)]);
  const projectName = "Native CLI production project";
  const title = "Local audio through the CLI";
  const inputName = "approved music.wav";
  const inputBytes = await readFile(new URL("../../tests/fixtures/media/bgm.wav", import.meta.url));
  await writeFile(join(project, inputName), inputBytes);

  const mockKeychain = process.platform === "darwin" ? "--use-mock-keychain" : undefined;
  const environment = {
    ...process.env,
    ...(process.platform === "darwin" ? { CFFIXED_USER_HOME: home } : {}),
    HOME: home,
    USERPROFILE: home,
    ONEPIX_E2E_TEST_MODE: "1",
  };
  delete environment.ONEPIX_CREDENTIALS_FILE;
  const hostFile = join(caller, "installation.json");
  await writeFile(hostFile, JSON.stringify({
    schema_version: 1,
    onePixRoot: join(home, ".onepix"),
    executionMode: process.env.ONEPIX_TEST_PACKAGED_EXECUTABLE ? "packaged" : "development",
    resourcesRoot: caller,
    repositoryRoot: caller,
    nativeFsGuardResourcesRoot: caller,
    documentRuntimeRoot: caller,
  }));
  const requestFile = mockKeychain ?? "request.json";
  const cli = async (command, request, status = "ready") => {
    await writeFile(join(caller, requestFile), JSON.stringify(request));
    let result;
    try {
      result = await runFile(executable, [...prefix, "--onepix-agent", "--host", hostFile, command, requestFile], {
        cwd: caller, env: environment, timeout: 240_000, maxBuffer: 8 * 1024 * 1024,
      });
    } catch (error) {
      // The CLI reserves stdout for the bounded public response, even on failure.
      const output = error.stdout || error.stderr || error.message;
      if (command === "start" && request.task_id) {
        const root = join(home, ".onepix");
        const task = join(root, "data", "tasks", request.task_id);
        const [runFailure, lastStage, diagnostics] = await Promise.all([
          readFile(join(task, "run.json"), "utf8")
            .then(body => JSON.stringify(JSON.parse(body).error)).catch(() => undefined),
          readFile(join(task, "events.ndjson"), "utf8").then(body => {
            const last = body.trim().split("\n").map(line => JSON.parse(line))
              .findLast(record => record.kind === "pipeline" && record.event.type === "stage.started");
            return last && `Last attempted stage ${last.event.stage}`;
          }).catch(() => undefined),
          readFile(join(root, "cache", "creation-runtime-failures.jsonl"), "utf8")
            .then(body => body.trim().slice(-4_000)).catch(() => undefined),
        ]);
        assert.fail([`${command} exited with ${error.code}: ${output}`, runFailure, lastStage, diagnostics].filter(Boolean).join("\n"));
      }
      assert.fail(`${command} exited with ${error.code}: ${output}`);
    }
    const output = JSON.parse(result.stdout);
    assert.equal(output.schema_version, 1);
    assert.equal(output.command, command);
    assert.equal(output.status, status, JSON.stringify(output).slice(0, 4_000));
    return output.value;
  };
  const request = fields => ({ schema_version: 1, ...fields });

  const registered = await cli("register-root", request({ path: project, display_name: projectName }));
  const projectId = registered.project_id;
  const listed = await cli("projects", request({ search: projectName }));
  assert.deepEqual(listed.projects.map(item => item.project_id), [projectId]);
  const scope = { kind: "project", project_id: projectId };
  const files = await cli("files", request({ scope }));
  assert.ok(files.items.some(item => item.relative_path === inputName && item.kind === "file"));

  const modelId = "offline-cli-wording-model";
  const withDesktop = async action => {
    const application = await electron.launch({
      args: ["--force-color-profile=srgb", `--user-data-dir=${profile}`, ...(mockKeychain ? [mockKeychain] : []), ...prefix],
      cwd: caller,
      env: environment,
      executablePath: executable,
      timeout: 150_000,
    });
    try {
      assert.equal(await realpath(await application.evaluate(({ app }) => app.getPath("home"))), home);
      const page = await application.firstWindow({ timeout: 150_000 });
      await page.locator('main[data-onepix-workbench="ready"]').waitFor({ timeout: 150_000 });
      return await action(page);
    } finally {
      await application.close();
    }
  };
  const selection = await withDesktop(page => page.evaluate(async ({ id, secret }) => {
    const providers = window.onePix.providers;
    const profile = await providers.create({ alias: "Offline CLI fixture", template_id: "oneapi" });
    const credential = await providers.setCredential(profile.profile_id, { kind: "bearer", secret });
    if (!credential.credential_configured) throw Error("The offline model credential was not saved");
    // Standard fixed mode with an explicit title and graphic shot makes no model calls.
    const configured = await providers.update({
      profile_id: profile.profile_id,
      enabled: true,
      endpoint: { origin: "http://127.0.0.1:9" },
      model_ids: [id],
    });
    return { profile_id: profile.profile_id, provider_id: configured.provider_id, model_id: id };
  }, { id: modelId, secret: "inert-offline-cli-production-bearer" }));

  const taskId = `task_${"d".repeat(26)}`;
  const workspace = { display_title: title, output_policy: "project", project_id: projectId };
  const imported = await cli("file-reference", request({
    kind: "pipeline", scope, relative_path: inputName, task_id: taskId, workspace, expected_sha256: sha256(inputBytes),
  }));
  assert.equal(imported.resource.task_id, taskId);
  assert.equal(imported.resource.digest, sha256(inputBytes));
  const catalog = await cli("production-catalog", request({ section: "templates" }));
  const template = catalog.items.find(item => item.id === "onepix.1080x1920.image-default");
  assert.ok(template);
  const pipeline = {
    task_id: taskId,
    workspace,
    input: {
      schema_version: 1,
      pipeline_id: "standard",
      pipeline_version: "1.0.0",
      input: {
        schema_version: 2, mode: "fixed", split_mode: "paragraph", title, text: "Quiet movement and one local music track.",
        authoring: { schema_version: 1, narration: false, visual_kind: "graphic", shots: [
          { id: "local-graphic", visual_kind: "graphic", duration_frames: 60 },
        ] },
        text_selection: selection,
        template: { id: template.id, version: template.version, digest: template.digest },
        template_params: null,
        video_fps: 30,
        bgm: { mode: "loop", volume: 0.25, music: imported.resource },
        execution: { runninghub_concurrency: 1 },
        visual: { mode: "none", min_prompt_words: 30, max_prompt_words: 60 },
        speech: null,
      },
    },
  };
  const preflight = await cli("preflight", pipeline);
  assert.equal(preflight.ready, true);
  assert.deepEqual(preflight.issues, []);
  const finished = await cli("start", pipeline, "completed");
  const taskSessionId = finished.task_session_id;
  assert.ok(taskSessionId);
  const observed = await cli("status", request({ task_session_id: taskSessionId }), "completed");
  assert.equal(observed.task_session_id, taskSessionId);
  assert.equal(observed.state, "completed");

  const { document_revision, artifacts } = await cli("artifacts", request({ task_session_id: taskSessionId }));
  const final = artifacts.find(item => item.final);
  assert.equal(final?.artifact.kind, "video");
  assert.equal(final.availability, "ready");
  const delivery = request({ task_session_id: taskSessionId, document_revision, artifact: final.artifact });
  const preview = await cli("artifact-preview", { ...delivery, offset: 0, limit: 32 });
  assert.equal(preview.media_type, "video/mp4");
  assert.equal(preview.next_offset, 32);
  const exported = await cli("export", delivery, "completed");
  const output = exported.output_absolute_path;
  assert.ok(isAbsolute(output));
  const outputInProject = relative(project, output);
  assert.ok(outputInProject && !isAbsolute(outputInProject) && !outputInProject.startsWith(`..${sep}`));
  const video = await readFile(output);
  assert.equal(video.length, exported.byte_count);
  assert.equal(exported.sha256, final.sha256);
  assert.equal(sha256(video), final.sha256);
  assert.deepEqual(Buffer.from(preview.data_base64, "base64"), video.subarray(0, 32));
  const probe = JSON.parse((await runFile(mediaRuntimeExecutable("ffprobe"), [
    "-v", "error", "-count_frames", "-show_streams", "-show_format", "-of", "json", output,
  ], { timeout: 30_000 })).stdout);
  const videoStream = probe.streams.find(stream => stream.codec_type === "video");
  assert.equal(videoStream?.codec_name, "h264");
  assert.ok(Number(videoStream.nb_read_frames) > 0);
  assert.ok(probe.streams.some(stream => stream.codec_type === "audio"));
  assert.match(probe.format.format_name, /\bmp4\b/u);
  const audio = (await runFile(mediaRuntimeExecutable("ffmpeg"), [
    "-v", "error", "-i", output, "-map", "0:a:0", "-t", "1", "-ac", "1", "-f", "s16le", "pipe:1",
  ], { encoding: "buffer", timeout: 30_000 })).stdout;
  let audible = false;
  for (let offset = 0; offset + 1 < audio.length; offset += 2) {
    if (Math.abs(audio.readInt16LE(offset)) > 128) {
      audible = true;
      break;
    }
  }
  assert.ok(audible, "The exported video must contain audible local background music");

  // Reconnecting with the original one-click identity must reuse the existing run.
  const duplicate = await cli("start", pipeline, "completed");
  assert.equal(duplicate.task_session_id, taskSessionId);
  assert.equal(duplicate.creation_document.revision, document_revision);
  const tasks = await cli("tasks", request({ project_id: projectId, search: title }));
  assert.deepEqual(tasks.items.map(item => item.task_session_id), [taskSessionId]);

  await withDesktop(async page => {
    const group = page.locator(`.project-group[data-project-id="${projectId}"]`);
    await group.waitFor({ timeout: 30_000 });
    await group.locator(".project-expand-button").click();
    const task = group.locator(`[data-task-session-id="${taskSessionId}"]`);
    await task.getByRole("button", { name: title, exact: true }).click({ timeout: 30_000 });
    const taskRoute = page.locator(`.task-session-route[data-task-session-id="${taskSessionId}"]`);
    await taskRoute.getByRole("heading", { name: title, exact: true }).waitFor({ timeout: 30_000 });
  });
});

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function mediaRuntimeExecutable(name) {
  const binary = name + (process.platform === "win32" ? ".exe" : "");
  if (process.env.ONEPIX_TEST_PACKAGED_EXECUTABLE) {
    const appBinaryDir = dirname(executable);
    const resources = process.platform === "darwin" ? join(appBinaryDir, "..", "Resources") : join(appBinaryDir, "resources");
    return join(resources, "ffmpeg", binary);
  }
  const root = fileURLToPath(new URL("../../", import.meta.url));
  return join(root, ".cache", "ffmpeg", `${process.platform}-${process.arch}`, binary);
}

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

test("the compiled desktop CLI reads a private descriptor and keeps isolated homes separate", async (t) => {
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
  assertCredentialAvailability(result, "ready");

  const isolated = spawnSync(executable, [
    ...prefix, "--onepix-agent", "--host", config, "capabilities",
  ], { cwd: caller, encoding: "utf8", timeout: 180_000 });
  assertCredentialAvailability(isolated, "unavailable");
});

function assertCredentialAvailability(result, availability) {
  assert.ifError(result.error);
  assert.equal(result.signal, null, result.stderr);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const output = JSON.parse(result.stdout);
  assert.equal(output.status, "ready");
  assert.deepEqual(output.value.items.find(item => item.id === "host.credentials"), {
    id: "host.credentials", version: "1.0.0", availability,
  });
}

test("the desktop automatically imports Electron credentials once on macOS", { skip: process.platform !== "darwin" }, async t => {
  const temp = await mkdtemp(join(await realpath(tmpdir()), "onepix-credential-upgrade-"));
  t.after(() => rm(temp, {recursive:true, force:true}));
  const launch = async home => {
    await mkdir(home, {recursive:true});
    const app = await electron.launch({
      executablePath: executable, cwd: temp, timeout,
      args: ["--force-color-profile=srgb", "--use-mock-keychain", `--user-data-dir=${join(temp, "profile")}`, ...prefix],
      env: {...process.env, CFFIXED_USER_HOME:home, HOME:home, USERPROFILE:home, ONEPIX_E2E_TEST_MODE:"1"},
    });
    try {
      assert.equal(await realpath(await app.evaluate(({app}) => app.getPath("home"))), home);
      const page = await app.firstWindow({timeout});
      await page.locator('main[data-onepix-workbench="ready"]').waitFor({timeout});
      return {app, page};
    } catch (error) {
      await app.close();
      throw error;
    }
  };
  const seed = await launch(join(temp, "fixture"));
  let legacy;
  try {
    legacy = await seed.app.evaluate(({safeStorage}) => [
      safeStorage.encryptString(JSON.stringify({ schema_version:1, records:{} })).toString("base64"),
      safeStorage.encryptString(JSON.stringify({ exa:"local-search-fixture" })).toString("base64"),
    ]);
  } finally { await seed.app.close(); }
  const home = join(temp, "upgrade");
  const config = join(home, ".onepix", "config");
  await mkdir(config, {recursive:true, mode:0o700});
  const files = ["credentials.bin", "search-credentials.bin"].map(name => join(config, name));
  await Promise.all(files.map((file, i) => writeFile(file, Buffer.from(legacy[i], "base64"), {mode:0o600})));
  let previous;
  for (let i = 0; i < 2; i++) {
    const {app, page} = await launch(home);
    try {
      assert.equal(await page.evaluate(async () => (await window.onePix.searchConnectors.get()).connectors[0].configured), true);
      const encrypted = await Promise.all(files.map(file => readFile(file)));
      assert.ok(encrypted.every(bytes => bytes.subarray(0,13).equals(Buffer.from("onePix-local\0"))));
      if (previous) assert.ok(encrypted.every((bytes, index) => bytes.equals(previous[index])));
      previous = encrypted;
    } finally { await app.close(); }
  }
});

test("the compiled desktop CLI uses the desktop credential for a task's selected model", async (t) => {
  const settingsTimeout = 150_000;
  const caller = await mkdtemp(join(await realpath(tmpdir()), "onepix-desktop-cli-settings-"));
  t.after(() => rm(caller, { recursive: true, force: true }));
  const home = join(caller, "home");
  const onePixRoot = join(home, ".onepix");
  const profile = join(caller, "electron-profile");
  const mockKeychain = process.platform === "darwin" ? "--use-mock-keychain" : undefined;
  const environment = {
    ...process.env,
    ...(process.platform === "darwin" ? { CFFIXED_USER_HOME: home } : {}),
    HOME: home,
    USERPROFILE: home,
    ONEPIX_E2E_TEST_MODE: "1",
  };
  delete environment.ONEPIX_CREDENTIALS_FILE;
  await Promise.all([mkdir(home), mkdir(profile)]);

  const secret = "inert-local-cli-test-bearer";
  const defaultModel = "global-fixture-model";
  const taskModel = "task-fixture-model";
  const reply = "The selected task model replied.";
  const taskCalls = [];
  const server = createServer(async (request, response) => {
    if (request.headers.authorization !== `Bearer ${secret}`) {
      response.writeHead(401).end();
      return;
    }
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
      response.writeHead(404).end();
      return;
    }
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const prompt = body.messages?.map(message => message.content).join("\n");
      const probe = prompt?.match(/Return only a JSON object for nonce ([a-f0-9]{32})/u);
      if (!probe) taskCalls.push(body.model);
      const content = probe
        ? { nonce: probe[1], result: { ok: true, values: [1, 2] } }
        : {
          schema_version: 2,
          type: "reply",
          assistant_message: reply,
          rolling_summary: reply,
          planning_intent: "none",
        };
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        choices: [{ finish_reason: "stop", index: 0, message: { role: "assistant", content: JSON.stringify(content) } }],
        model: body.model,
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
      }));
    } catch {
      response.writeHead(400).end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise(resolve => {
    server.closeAllConnections();
    server.close(resolve);
  }));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const app = await electron.launch({
    args: [
      "--force-color-profile=srgb",
      `--user-data-dir=${profile}`,
      ...(mockKeychain ? [mockKeychain] : []),
      ...prefix,
    ],
    cwd: caller,
    env: environment,
    executablePath: executable,
    timeout: settingsTimeout,
  });
  let selected;
  try {
    assert.equal(await realpath(await app.evaluate(({ app }) => app.getPath("home"))), home);
    const page = await app.firstWindow({ timeout: settingsTimeout });
    await page.locator('main[data-onepix-workbench="ready"]').waitFor({ timeout: settingsTimeout });
    selected = await page.evaluate(async ({ defaultModel, taskModel, origin, secret }) => {
      const providers = window.onePix.providers;
      const setup = async (step, action) => {
        try {
          return await action();
        } catch (error) {
          throw Error(`Desktop provider setup ${step} failed: ${error?.code ?? error?.message}`);
        }
      };
      const { profile_id } = await setup("create", () => providers.create({
        alias: "Controlled CLI test provider",
        template_id: "oneapi",
      }));
      const credential = await setup("credential", () =>
        providers.setCredential(profile_id, { kind: "bearer", secret })
      );
      if (!credential.credential_configured) throw Error("Desktop provider key was not saved");
      await setup("enable", () => providers.update({
        profile_id,
        enabled: true,
        endpoint: { origin },
        model_ids: [defaultModel, taskModel],
      }));
      for (const model_id of [defaultModel, taskModel]) {
        const { observation } = await setup(`verify ${model_id}`, () => providers.probeModelCapabilities({
          schema_version: 1,
          profile_id,
          model_id,
          probe_authorization: { allow_unknown_cost: true, max_calls: 1 },
        }));
        if (observation.state !== "supported") throw Error(`Controlled fixture model was not verified: ${observation.reason}`);
      }
      const { provider_id } = await setup("planning default", () =>
        providers.setAgentDefault({ profile_id, model_id: defaultModel })
      );
      return { profile_id, provider_id, model_id: taskModel };
    }, { defaultModel, taskModel, origin, secret });
  } finally {
    await app.close();
  }
  const credentialFile = join(onePixRoot, "config", "credentials.bin");
  const ciphertext = await readFile(credentialFile);
  const keyFile = join(onePixRoot, "config", "credentials.key");
  const localKey = await readFile(keyFile);
  assert.equal(localKey.byteLength, 32);
  assert.ok(ciphertext.subarray(0, 13).equals(Buffer.from("onePix-local\0")));
  assert.ok(!ciphertext.includes(Buffer.from(secret)));

  const config = join(caller, "installation.json");
  // Electron retains Chromium flags in argv. Use the switch as the request's
  // relative filename so both processes use a mock keychain on macOS.
  const requestFile = mockKeychain ?? "create.json";
  await writeFile(config, JSON.stringify({
    schema_version: 1,
    onePixRoot,
    resourcesRoot: caller,
    nativeFsGuardResourcesRoot: caller,
    repositoryRoot: caller,
    documentRuntimeRoot: caller,
    executionMode: "development",
  }));
  await writeFile(join(caller, requestFile), JSON.stringify({
    kind: "agent",
    request: {
      schema_version: 1,
      task_session_id: `task_session_${"b".repeat(26)}`,
      idempotency_key: `task_session_operation_${"c".repeat(26)}`,
      display_title: "CLI task with a selected model",
      initial_message: "Reply with a short greeting and wait for my next instruction.",
      output_policy: "global",
      agent_composition: {
        schema_version: 3,
        source_selections: { knowledge: [], skills: [] },
        model_overrides: { schema_version: 2, planning: selected },
      },
    },
  }));
  taskCalls.length = 0;
  const result = await runFile(executable, [...prefix, "--onepix-agent", "--host", config, "create", requestFile], {
    cwd: caller,
    env: environment,
    timeout: 180_000,
  });
  assert.ok(!result.stdout.includes(secret));
  assert.ok(!result.stderr.includes(secret));
  assert.ok(taskCalls.length > 0, "CLI must use the saved key for the task-level model");
  assert.deepEqual([...new Set(taskCalls)], [taskModel]);
  const output = JSON.parse(result.stdout);
  assert.equal(output.status, "ready");
  assert.deepEqual(output.value.agent_composition.model_overrides.planning, selected);
  assert.ok(
    output.value.conversation.some(({ payload }) =>
      payload.type === "assistant.reply" && payload.message === reply
    ),
    "The authenticated task model's reply must be saved",
  );
  assert.deepEqual(await readFile(credentialFile), ciphertext);
  assert.ok((await readFile(keyFile)).equals(localKey));
});
