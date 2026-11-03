import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { formatNativeFsGuardProcessDiagnostic, runNativeFsGuardProtocolSelfTest, runWindowsNativeFsGuardSelfVerification } from "../native-fs-guard/verify.mjs";

const roots = [];
const posixFixture = { skip: process.platform === "win32" ? "fixture uses a POSIX executable" : false };

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

async function selfVerifier(stdout, stderr = "", exitCode = 1) {
  const root = await mkdtemp(join(tmpdir(), "onepix-native-self-verification-"));
  roots.push(root);
  const executable = join(root, "self-verifier");
  await writeFile(executable, `#!${process.execPath}\n` +
    `process.stdout.write(${JSON.stringify(stdout)});` +
    `process.stderr.write(${JSON.stringify(stderr)});process.exit(${exitCode});\n`, { mode: 0o500 });
  return executable;
}

test("failed native self-verification reports exit and only canonical safety booleans", posixFixture, async () => {
  const stdout = '{"acl_safe":false,"executable_type":true,"reparse_point":false,"schema_version":1}\n';
  const executable = await selfVerifier(stdout);

  await assert.rejects(runWindowsNativeFsGuardSelfVerification(executable), error => {
    assert.match(error.message, /process failed/iu);
    assert.match(error.message, /code=1 signal=none/iu);
    assert.match(error.message, new RegExp(`stdout_bytes=${Buffer.byteLength(stdout)} stderr_bytes=0`, "u"));
    assert.ok(error.message.includes(`report=${stdout.trimEnd()}`));
    return true;
  });
});

test("native self-verification diagnostics exclude malformed output and stderr contents", posixFixture, async () => {
  const executable = await selfVerifier("unrecognized-output-must-not-leak\n", "stderr-must-not-leak\n", 7);

  await assert.rejects(runWindowsNativeFsGuardSelfVerification(executable), error => {
    assert.match(error.message, /code=7 signal=none/iu);
    assert.match(error.message, /report=unavailable/iu);
    assert.doesNotMatch(error.message, /must-not-leak/u);
    assert.ok(error.message.length < 512);
    return true;
  });
});

test("native self-verification diagnostics reject reports outside the exact boolean schema", posixFixture, async () => {
  for (const stdout of [
    '{"acl_safe":"false","executable_type":true,"reparse_point":false,"schema_version":1}\n',
    '{"acl_safe":false,"executable_type":true,"reparse_point":false,"schema_version":1,"extra":"must-not-leak"}\n',
    '{"acl_safe":true,"acl_safe":false,"executable_type":true,"reparse_point":false,"schema_version":1}\n',
  ]) {
    const executable = await selfVerifier(stdout);
    await assert.rejects(runWindowsNativeFsGuardSelfVerification(executable), error => {
      assert.match(error.message, /report=unavailable/iu);
      assert.doesNotMatch(error.message, /acl_safe|must-not-leak/u);
      return true;
    });
  }
});

test("native self-verification rejects unsafe safety booleans even after a zero exit", posixFixture, async () => {
  const executable = await selfVerifier(
    '{"acl_safe":false,"executable_type":true,"reparse_point":false,"schema_version":1}\n', "", 0,
  );

  await assert.rejects(runWindowsNativeFsGuardSelfVerification(executable), /output is unsafe/iu);
});

test("native self-verification still accepts only a successful safe report", posixFixture, async () => {
  const safeReport = '{"acl_safe":true,"executable_type":true,"reparse_point":false,"schema_version":1}\n';
  const executable = await selfVerifier(safeReport, "", 0);

  assert.deepEqual(await runWindowsNativeFsGuardSelfVerification(executable), {
    aclSafe: true, executableType: true, reparsePoint: false,
  });
});

test("protocol self-test failures report exit and fixed frame enums without identities or stderr", posixFixture, async () => {
  const stdout = [
    { type: "ready", frame_sequence: 0, protocol_version: "2.0" },
    { type: "lease-acquired", frame_sequence: 1, root_identity: "C:\\private\\must-not-leak" },
    { type: "failed", frame_sequence: 2, code: "IO" },
  ].map(frame => JSON.stringify(frame)).join("\n") + "\n";
  const stderr = "stderr-must-not-leak\n";
  const executable = await selfVerifier(stdout, stderr);

  await assert.rejects(runNativeFsGuardProtocolSelfTest({
    binaryPath: executable, target: "win32-x64", temporaryRoot: tmpdir(),
  }), error => {
    assert.match(error.message, /protocol self-test process failed/iu);
    assert.match(error.message, /code=1 signal=none/iu);
    assert.ok(error.message.includes(`stdout_bytes=${Buffer.byteLength(stdout)} stderr_bytes=${Buffer.byteLength(stderr)}`));
    assert.ok(error.message.includes('"frameCount":3'));
    assert.ok(error.message.includes('"type":"lease-acquired","frame_sequence":1'));
    assert.ok(error.message.includes('"type":"failed","frame_sequence":2,"code":"IO"'));
    assert.doesNotMatch(error.message, /must-not-leak|root_identity/u);
    return true;
  });
});

test("protocol self-test diagnostics cap frames and withhold non-schema fields and codes", posixFixture, async () => {
  const stdout = [
    { type: "failed", frame_sequence: 0, code: "must-not-leak" },
    { type: "failed", frame_sequence: 1, code: "IO", path: "must-not-leak" },
    ...Array.from({ length: 10 }, (_, index) => ({ type: "failed", frame_sequence: index + 2, code: "PROTOCOL" })),
  ].map(frame => JSON.stringify(frame)).join("\n") + "\n";
  const executable = await selfVerifier(stdout, "", 7);

  await assert.rejects(runNativeFsGuardProtocolSelfTest({
    binaryPath: executable, target: "win32-x64", temporaryRoot: tmpdir(),
  }), error => {
    assert.match(error.message, /code=7 signal=none/iu);
    assert.ok(error.message.includes('"frameCount":12'));
    assert.ok(error.message.includes('"truncated":true'));
    assert.equal(error.message.match(/"type":/gu)?.length, 8);
    assert.ok(error.message.includes('"type":"unrecognized"'));
    assert.doesNotMatch(error.message, /must-not-leak/u);
    assert.ok(error.message.length < 1_500);
    return true;
  });
});

test("protocol self-test still requires the exact successful lease handshake", posixFixture, async () => {
  const stdout = [
    { type: "ready", frame_sequence: 0, protocol_version: "2.0" },
    { type: "lease-acquired", frame_sequence: 1, root_identity: "opaque-identity" },
    { type: "released", frame_sequence: 2 },
  ].map(frame => JSON.stringify(frame)).join("\n") + "\n";
  const executable = await selfVerifier(stdout, "", 0);
  await runNativeFsGuardProtocolSelfTest({
    binaryPath: executable, target: "win32-x64", temporaryRoot: tmpdir(),
  });
  const invalid = await selfVerifier(stdout.replace('"frame_sequence":2', '"frame_sequence":3'), "", 0);
  await assert.rejects(runNativeFsGuardProtocolSelfTest({
    binaryPath: invalid, target: "win32-x64", temporaryRoot: tmpdir(),
  }), /protocol self-test output is invalid/iu);
});

test("protocol self-test reports only the fixed numeric native API stderr schema", posixFixture, async () => {
  const stderr = "onepix-native-api ReOpenFile win32=Some(5) access=0x00100000 share=0x00000007\n";
  const executable = await selfVerifier("", stderr);

  await assert.rejects(runNativeFsGuardProtocolSelfTest({
    binaryPath: executable, target: "win32-x64", temporaryRoot: tmpdir(),
  }), error => {
    assert.ok(error.message.includes('native_api=[{"api":"ReOpenFile","win32":5,"access":1048576,"share":7}]'));
    assert.ok(error.message.includes('"frameCount":0'));
    return true;
  });
});

test("protocol self-test reports numeric same-handle reopen status without raw output", posixFixture, async () => {
  const stderr = "onepix-native-api NtCreateFileReopen ntstatus=0xc0000022 access=0x00100081 share=0x00000003\n";
  const executable = await selfVerifier("", stderr);
  await assert.rejects(runNativeFsGuardProtocolSelfTest({
    binaryPath: executable, target: "win32-x64", temporaryRoot: tmpdir(),
  }), error => {
    assert.ok(error.message.includes(`native_api=${JSON.stringify([{
      api: "NtCreateFileReopen", ntstatus: 0xc0000022, access: 0x00100081, share: 3,
    }])}`));
    assert.doesNotMatch(error.message, /ntstatus=0x/u);
    return true;
  });
});

test("protocol self-test withholds mixed, excessive, or out-of-range native API stderr", posixFixture, async () => {
  const line = "onepix-native-api ReOpenFile win32=Some(5) access=0x00100000 share=0x00000007\n";
  for (const stderr of [
    `${line}must-not-leak\n`,
    line.repeat(9),
    line.replace("Some(5)", "Some(4294967296)"),
    "onepix-native-api NtCreateFileReopen ntstatus=0x1c0000022 access=0x00100081 share=0x00000003\n",
    "onepix-native-api NtCreateFileReopen ntstatus=0xc0000022 access=0x00100081 share=0x00000003 must-not-leak\n",
  ]) {
    const executable = await selfVerifier("", stderr);
    await assert.rejects(runNativeFsGuardProtocolSelfTest({
      binaryPath: executable, target: "win32-x64", temporaryRoot: tmpdir(),
    }), error => {
      assert.match(error.message, /native_api=unavailable/iu);
      assert.doesNotMatch(error.message, /ReOpenFile|must-not-leak/u);
      return true;
    });
  }
});

test("native API diagnostics parse only fixed child-open and rename numeric fields", () => {
  const stderr = [
    "onepix-native-api NtCreateFileChild ntstatus=0xc0000022 access=0x00100181 share=0x00000007 disposition=0x00000001 kind=0x00000001",
    "onepix-native-api SetFileInformationByHandleRename win32=0x00000005 replace=0",
    "onepix-native-api SetFileInformationByHandleRename win32=0xffffffff replace=1",
  ].join("\n") + "\n";
  const summary = formatNativeFsGuardProcessDiagnostic({ code: 1, signal: null, stdout: "", stderr });
  assert.ok(summary.includes(`native_api=${JSON.stringify([
    { api: "NtCreateFileChild", ntstatus: 0xc0000022, access: 0x00100181, share: 7, disposition: 1, kind: 1 },
    { api: "SetFileInformationByHandleRename", win32: 5, replace: 0 },
    { api: "SetFileInformationByHandleRename", win32: 0xffff_ffff, replace: 1 },
  ])}`));
  assert.doesNotMatch(summary, /ntstatus=0x|win32=0x/u);
});

test("native API diagnostics retain strict whole-stderr matching and caps for publication failures", () => {
  const child = "onepix-native-api NtCreateFileChild ntstatus=0xc0000022 access=0x00100181 share=0x00000007 disposition=0x00000001 kind=0x00000001\n";
  const rename = "onepix-native-api SetFileInformationByHandleRename win32=0x00000005 replace=0\n";
  const validEight = formatNativeFsGuardProcessDiagnostic({ code: 1, signal: null, stdout: "", stderr: child.repeat(7) + rename });
  assert.equal(validEight.match(/"api":/gu)?.length, 8);
  for (const stderr of [
    child.replace("0xc0000022", "0x1c0000022"),
    child.replace("kind=0x00000001", "kind=must-not-leak"),
    `${child}must-not-leak\n`,
    rename.replace("replace=0", "replace=2"),
    rename.replace("win32=0x00000005", "win32=-1"),
    rename.replace("replace=0", "replace=0 must-not-leak"),
    rename.trimEnd(),
    child.repeat(8) + rename,
  ]) {
    const summary = formatNativeFsGuardProcessDiagnostic({ code: 1, signal: null, stdout: "", stderr });
    assert.match(summary, /native_api=unavailable/u);
    assert.doesNotMatch(summary, /"api":|must-not-leak/u);
  }
  const silent = formatNativeFsGuardProcessDiagnostic({ code: 1, signal: null, stdout: "", stderr: "" });
  assert.match(silent, /native_api=\[\]$/u);
});

test("native rename diagnostics parse only fixed NT status and replacement fields", () => {
  const stderr = "onepix-native-api NtSetInformationFileRename ntstatus=0xc000000d replace=0\n" +
    "onepix-native-api NtSetInformationFileRename ntstatus=0xffffffff replace=1\n";
  const summary = formatNativeFsGuardProcessDiagnostic({ code: 1, signal: null, stdout: "", stderr });
  assert.ok(summary.includes(`native_api=${JSON.stringify([
    { api: "NtSetInformationFileRename", ntstatus: 0xc000000d, replace: 0 },
    { api: "NtSetInformationFileRename", ntstatus: 0xffff_ffff, replace: 1 },
  ])}`));
  assert.doesNotMatch(summary, /ntstatus=0x/u);
});

test("native rename diagnostics keep strict numeric schemas and whole-stderr caps", () => {
  const line = "onepix-native-api NtSetInformationFileRename ntstatus=0xc000000d replace=0\n";
  const validEight = formatNativeFsGuardProcessDiagnostic({ code: 1, signal: null, stdout: "", stderr: line.repeat(8) });
  assert.equal(validEight.match(/"api":/gu)?.length, 8);
  for (const stderr of [
    line.replace("0xc000000d", "0x1c000000d"),
    line.replace("0xc000000d", "-1"),
    line.replace("replace=0", "replace=2"),
    line.replace("replace=0", "replace=0 must-not-leak"),
    `${line}must-not-leak\n`,
    line.repeat(9),
    line.trimEnd(),
  ]) {
    const summary = formatNativeFsGuardProcessDiagnostic({ code: 1, signal: null, stdout: "", stderr });
    assert.match(summary, /native_api=unavailable/u);
    assert.doesNotMatch(summary, /"api":|must-not-leak/u);
  }
});
