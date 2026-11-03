import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { runWindowsNativeFsGuardSelfVerification } from "../native-fs-guard/verify.mjs";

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
