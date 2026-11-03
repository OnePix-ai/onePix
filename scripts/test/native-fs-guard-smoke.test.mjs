import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";

import { createNativeFsGuardTargetManifest, loadNativeFsGuardPolicy } from "../native-fs-guard/manifest.mjs";
import { smokeNativeFsGuard } from "../native-fs-guard/smoke.mjs";
import * as verification from "../native-fs-guard/verify.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const roots = [];
const posixFixture = { skip: process.platform === "win32" ? "fixture uses a POSIX executable" : false };

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

test("publication process summaries expose only bounded validated frame and API enums", () => {
  const format = verification.formatNativeFsGuardProcessDiagnostic;
  assert.equal(typeof format, "function");
  const stdout = [
    { type: "ready", frame_sequence: 0, protocol_version: "2.0" },
    { type: "lease-acquired", frame_sequence: 1, root_identity: "must-not-leak-root" },
    { type: "artifact-ready", frame_sequence: 2, index: 0 },
    { type: "artifact-verified", frame_sequence: 3, index: 0 },
    { type: "committed", frame_sequence: 4, attempt_id: "must-not-leak-attempt", manifest_sha256: "b".repeat(64) },
    { type: "exact-publication-proof", frame_sequence: 5, attempt_id: "must-not-leak-attempt", manifest_sha256: "b".repeat(64) },
    { type: "failed", frame_sequence: 6, code: "TARGET_EXISTS" },
    { type: "retained", frame_sequence: 7, code: "IO" },
    { type: "released", frame_sequence: 8 },
  ].map(frame => JSON.stringify(frame)).join("\n") + "\n";
  const summary = format({ code: 1, signal: null, stdout, stderr: "onepix-native-api NtCreateFileReopen ntstatus=0xc0000022 access=0x00100000 share=0x00000007\n" });
  for (const type of ["artifact-ready", "artifact-verified", "committed", "exact-publication-proof"]) {
    assert.ok(summary.includes(`"type":"${type}"`));
  }
  assert.ok(summary.includes('"code":"TARGET_EXISTS"'));
  assert.ok(summary.includes('"frameCount":9'));
  assert.ok(summary.includes('"truncated":true'));
  assert.ok(summary.includes('"ntstatus":3221225506'));
  assert.equal(summary.match(/"type":/gu)?.length, 8);
  assert.doesNotMatch(summary, /must-not-leak|root_identity|manifest_sha256|attempt_id|"index"/u);
  assert.ok(summary.length < 1_500);
});

test("publication summaries withhold malformed fields, unknown codes, and raw stderr", () => {
  const format = verification.formatNativeFsGuardProcessDiagnostic;
  assert.equal(typeof format, "function");
  const stdout = [
    { type: "artifact-ready", frame_sequence: 0, index: "must-not-leak" },
    { type: "committed", frame_sequence: 1, attempt_id: "must-not-leak", manifest_sha256: "b".repeat(64), path: "must-not-leak" },
    { type: "failed", frame_sequence: 2, code: "must-not-leak" },
  ].map(frame => JSON.stringify(frame)).join("\n") + "\n";
  const summary = format({ code: 7, signal: null, stdout, stderr: "must-not-leak\n" });
  assert.match(summary, /code=7 signal=none/u);
  assert.equal(summary.match(/"type":"unrecognized"/gu)?.length, 3);
  assert.match(summary, /native_api=unavailable/u);
  assert.doesNotMatch(summary, /must-not-leak/u);
});

async function smokeFixture(mode) {
  const root = await mkdtemp(join(tmpdir(), "onepix-native-smoke-test-"));
  roots.push(root);
  const target = `${process.platform}-${process.arch}`;
  const directory = join(root, ".cache/native-fs-guard", target);
  const policyDirectory = join(root, "resources/native/onepix-fs-guard");
  await mkdir(directory, { recursive: true });
  await mkdir(policyDirectory, { recursive: true });
  await writeFile(join(policyDirectory, "policy.json"), await readFile(join(repositoryRoot, "resources/native/onepix-fs-guard/policy.json")));
  const policy = await loadNativeFsGuardPolicy(root);
  const bytes = Buffer.from(`#!${process.execPath}\n` +
    `const fs=require('node:fs'),path=require('node:path'),mode=${JSON.stringify(mode)};` +
    `const emit=f=>process.stdout.write(JSON.stringify(f)+'\\n');` +
    `emit({type:'ready',frame_sequence:0,protocol_version:'2.0'});` +
    `emit({type:'lease-acquired',frame_sequence:1,root_identity:'opaque-test-identity'});` +
    `if(process.argv[2]==='lease'){emit({type:'released',frame_sequence:2});process.exit(0);}` +
    `if(mode==='process_failure'){emit({type:'artifact-ready',frame_sequence:2,index:0});emit({type:'failed',frame_sequence:3,code:'IO'});process.stderr.write('onepix-native-api NtCreateFileReopen ntstatus=0xc0000022 access=0x00100000 share=0x00000007\\n');process.exit(1);}` +
    `const project=process.argv[process.argv.indexOf('--project-root')+1],output=path.join(project,'onepix-output/native-smoke-owner/media/native-smoke-task');` +
    `if(!fs.existsSync(output)){fs.mkdirSync(path.join(output,'nested'),{recursive:true});fs.writeFileSync(path.join(output,'first.txt'),mode==='corrupt_initial'?'corrupt':'alpha\\n');fs.writeFileSync(path.join(output,'nested/second.txt'),'beta\\n');emit({type:'committed',frame_sequence:2,attempt_id:'fixture-attempt',manifest_sha256:'b'.repeat(64)});process.exit(0);}` +
    `if(mode==='overwrite_conflict')fs.writeFileSync(path.join(output,'first.txt'),'replacement');` +
    `emit({type:'failed',frame_sequence:2,code:'TARGET_EXISTS'});process.exit(mode==='conflict_zero'?0:1);\n`);
  await writeFile(join(directory, "onepix-fs-guard"), bytes, { mode: 0o500 });
  await writeFile(join(directory, "manifest.json"), `${JSON.stringify(createNativeFsGuardTargetManifest(policy, target, bytes))}\n`, { mode: 0o400 });
  return { repositoryRoot: root, target };
}

test("two-file publication failure includes the real child process summary", posixFixture, async () => {
  await assert.rejects(smokeNativeFsGuard(await smokeFixture("process_failure")), error => {
    assert.match(error.message, /two-file publication failed: code=1 signal=none/u);
    assert.ok(error.message.includes('"type":"artifact-ready","frame_sequence":2'));
    assert.ok(error.message.includes('"type":"failed","frame_sequence":3,"code":"IO"'));
    assert.ok(error.message.includes('"api":"NtCreateFileReopen"'));
    assert.doesNotMatch(error.message, /opaque-test-identity|onepix-native-smoke-test-|root_identity/u);
    return true;
  });
});

for (const [mode, expected] of [
  ["corrupt_initial", /published bytes changed/u],
  ["conflict_zero", /existing-target attempt did not fail closed/u],
  ["overwrite_conflict", /existing target was overwritten/u],
]) {
  test(`publication smoke retains its ${mode} rejection`, posixFixture, async () => {
    await assert.rejects(smokeNativeFsGuard(await smokeFixture(mode)), expected);
  });
}

test("publication smoke still checks both files and preserves an existing target", posixFixture, async () => {
  const fixture = await smokeFixture("success");
  assert.deepEqual(await smokeNativeFsGuard(fixture), {
    artifacts: 2, no_overwrite: true, schema_version: 1, target: fixture.target,
  });
});
