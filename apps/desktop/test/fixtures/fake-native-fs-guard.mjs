#!/usr/bin/env node

import readline from "node:readline";

const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let inputSequence = 0;
let outputSequence = 0;
let projectId = "";
let attemptId = "";
let manifestSha256 = "";
let artifactIndex = 0;
const wrongReadyVersion = process.argv.includes("wrong-ready-version");

function write(frame) {
  process.stdout.write(`${JSON.stringify({ ...frame, frame_sequence: outputSequence++ })}\n`);
}

function fail() {
  write({ type: "failed", code: "PROTOCOL" });
  process.exitCode = 1;
}

lines.on("line", (line) => {
  let frame;
  try { frame = JSON.parse(line); } catch { fail(); return; }
  if (frame.frame_sequence !== inputSequence++) { fail(); return; }
  if (frame.type === "hello") {
    write({ type: "ready", protocol_version: wrongReadyVersion ? "2.0" : "1.0" });
    return;
  }
  if (frame.type === "lease") {
    projectId = frame.project_id;
    write({ type: "lease-acquired", root_identity: "opaque-lease-identity" });
    return;
  }
  if (frame.type === "release") {
    write({ type: "released" });
    lines.close();
    return;
  }
  if (frame.type === "publish") {
    projectId = frame.project_id;
    attemptId = frame.attempt_id;
    manifestSha256 = frame.manifest_sha256;
    if (projectId === "assert-clean-env" && (
      process.env.NODE_OPTIONS || process.env.NODE_PATH || process.env.OPENAI_API_KEY ||
      process.env.HOME || process.env.PATH || process.env.SHELL
    )) {
      fail();
      return;
    }
    if (projectId === "bad-sequence") outputSequence += 1;
    if (projectId === "idle-timeout") return;
    write({ type: "lease-acquired", root_identity: "opaque-project-identity" });
    return;
  }
  if (frame.type === "manifest") {
    artifactIndex = frame.artifacts[0]?.index ?? 0;
    if (projectId === "wrong-artifact-index") artifactIndex += 1;
    write({ type: "artifact-ready", index: artifactIndex });
    return;
  }
  if (frame.type === "probe") {
    write({
      type: projectId === "probe-swapped-terminal" ? "committed" : "already-committed-exact",
      attempt_id: attemptId,
      manifest_sha256: manifestSha256,
    });
    lines.close();
    return;
  }
  if (frame.type === "chunk") {
    write({ type: "artifact-verified", index: artifactIndex });
    return;
  }
  if (frame.type === "commit") {
    if (projectId === "total-timeout") return;
    if (projectId === "oversized-line") {
      process.stdout.write(`${"x".repeat(1024)}\n`);
      return;
    }
    if (projectId === "oversized-stdout") {
      process.stdout.write(Buffer.alloc(4 * 1024 * 1024 + 1, 0x78));
      return;
    }
    if (projectId === "oversized-stderr") {
      process.stderr.write(`secret-native-detail${"x".repeat(64 * 1024)}`);
      return;
    }
    if (projectId === "malformed") {
      process.stdout.write("{not-json}\n");
      return;
    }
    if (projectId === "missing-terminal") {
      lines.close();
      return;
    }
    if (projectId === "native-retained") {
      write({ type: "retained", code: "TIMEOUT" });
      lines.close();
      return;
    }
    const terminal = {
      type: projectId === "publish-swapped-terminal" ? "already-committed-exact" : "committed",
      attempt_id: projectId === "wrong-attempt-binding" ? "wrong-attempt" : attemptId,
      manifest_sha256: manifestSha256,
    };
    write(terminal);
    if (projectId === "trailing-frame") write({ type: "ready", protocol_version: "1.0" });
    if (projectId === "duplicate-terminal") write(terminal);
    if (projectId === "delayed-exit") setTimeout(() => lines.close(), 100);
    else lines.close();
    return;
  }
  if (frame.type === "abort") {
    if (projectId !== "idle-timeout" && projectId !== "total-timeout") {
      write({ type: "failed", code: "ABORTED" });
      lines.close();
    }
    return;
  }
  fail();
});
