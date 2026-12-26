import { execFile } from "node:child_process";
import { lstat, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { buildDocumentRuntime } from "../src/build/document-runtime.js";
import { agentCliRuntimeAssets } from "../src/build/agent-cli-runtime.js";
// @ts-expect-error The package verifier is an executable module without declarations.
import { validateProviderCoreExternalPackageFiles } from "../../../scripts/verify-package.runtime.mjs";

const repository = fileURLToPath(new URL("../../../", import.meta.url));
const run = promisify(execFile);

it("ships a CLI runtime that passes the external package file scan", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "onepix-cli-package-"));
  try {
    await agentCliRuntimeAssets(repository, join(root, "agent-cli-runtime")).closeBundle();
    const host = await readFile(join(root, "agent-cli-runtime/harness/lib/host.js"), "utf8");
    expect(host).not.toMatch(/tsconfig\.base\.json|\.\/bin\.ts|tsx\/esm/u);
    await validateProviderCoreExternalPackageFiles(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 90_000);

it("ships a standalone Node CLI that validates requests outside the checkout without a desktop", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "onepix-node-cli-"));
  try {
    const output = join(root, "agent-cli-runtime");
    await agentCliRuntimeAssets(repository, output).closeBundle();
    await expect(lstat(join(output, "playwright-core"))).rejects.toMatchObject({code: "ENOENT"});
    const driver = (await readdir(output)).find(file => /^conversation-driver-.*\.mjs$/u.test(file));
    expect(driver).toBeDefined();
    await writeFile(join(root, "conversation.mjs"), [
      'import { driveConversation } from "./agent-cli-runtime/' + driver + '";',
      'async function* request() {',
      '  yield { id: "start", prompt: "test", tools: [], decide: async () => ({ type: "reply" }) };',
      '  return { status: "completed", reason: "reply" };',
      '}',
      'console.log((await driveConversation(request())).status);',
    ].join("\n"));
    const conversation = await run(process.execPath, ["conversation.mjs"], { cwd: root, timeout: 20_000 });
    expect(conversation.stdout.trim()).toBe("completed");
    // Exercise the actual published host chunks without the checkout or a model key.
    await writeFile(join(root, "delegation.mjs"), [
      'import {delegateReviews} from "./agent-cli-runtime/harness/lib/host.js";',
      'const tasks = ["editor","sound"].map(role=>({role,prompt:"Review "+role}));',
      'const reports = await delegateReviews("cli",tasks,new AbortController().signal,async role=>role);',
      'console.log(JSON.stringify(reports));',
    ].join("\n"));
    const delegated = await run(process.execPath, ["delegation.mjs"], {cwd:root, timeout:20_000});
    expect(JSON.parse(delegated.stdout)).toEqual(["editor","sound"]);
    await writeFile(join(root, "request.json"), JSON.stringify({
      schema_version: 1, task_session_id: `task_session_${"a".repeat(26)}`,
    }));
    const result = await run(process.execPath, [
      join(output, "onepix-agent.mjs"), "validate", "inspect", "request.json",
    ], { cwd: root, timeout: 20_000 });
    expect(JSON.parse(result.stdout)).toEqual({ schema_version: 1, status: "valid", command: "inspect" });
    const onePixRoot = join(root, ".onepix");
    const installation = {
      schema_version: 1, executionMode: "packaged", onePixRoot, resourcesRoot: root,
      repositoryRoot: root, nativeFsGuardResourcesRoot: root, documentRuntimeRoot: root,
    };
    await writeFile(join(root, "host.json"), JSON.stringify(installation));
    const capabilities = await run(process.execPath, [
      join(output, "onepix-agent.mjs"), "--host", "host.json", "capabilities",
    ], { cwd: root, timeout: 20_000 });
    expect(JSON.parse(capabilities.stdout)).toMatchObject({
      status: "ready", value: { host: expect.objectContaining({runtime:"node",build_time:expect.stringMatching(/^\d{4}-/),cli_protocol:1,engine_protocol:1,build_version:expect.stringMatching(/^\d+\./)}), items: expect.arrayContaining([
        expect.objectContaining({ id: "tasks", availability: "ready" }),
        expect.objectContaining({ id: "host.render", availability: "unavailable" }),
        expect.objectContaining({ id: "host.credentials", availability: "unavailable" }),
      ]) },
    });
    const documentRuntimeRoot = join(root, "document-runtime");
    await buildDocumentRuntime(documentRuntimeRoot, repository);
    await writeFile(join(root, "host.json"), JSON.stringify({
      ...installation, documentRuntimeRoot,
    }));
    const configured = await run(process.execPath, [
      join(output, "onepix-agent.mjs"), "--host", "host.json", "capabilities",
    ], { cwd: root, timeout: 20_000 });
    expect(JSON.parse(configured.stdout).value.items).toContainEqual(
      expect.objectContaining({ id: "host.render", availability: "ready" }),
    );
    await expect(lstat(onePixRoot)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 90_000);
