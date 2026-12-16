#!/usr/bin/env node

import readline from "node:readline";

if (process.argv[2] === "verify-self") {
  process.stdout.write(
    '{"acl_safe":true,"executable_type":true,"reparse_point":false,"schema_version":1}\n',
  );
  process.exit(0);
}

const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let inputSequence = 0;
let outputSequence = 0;
let projectId = "";
let attemptId = "";
let manifestSha256 = "";
let artifactIndex = 0;
const wrongReadyVersion = process.argv.includes("wrong-ready-version");
const leaseIdleTimeout = process.argv.includes("lease-idle-timeout");
const delayedKeepalive = process.argv.includes("delayed-keepalive");
let keepaliveCount = 0;
let keepaliveInFlight = false;
let leaseIdleTimer;

function clearLeaseIdleTimer() {
  if (leaseIdleTimer !== undefined) clearTimeout(leaseIdleTimer);
  leaseIdleTimer = undefined;
}

function closeInput() {
  lines.close();
  process.stdin.destroy();
}

function scheduleLeaseIdleTimeout() {
  clearLeaseIdleTimer();
  if (!leaseIdleTimeout) return;
  leaseIdleTimer = setTimeout(() => {
    process.exitCode = 1;
    closeInput();
  }, 700);
}

function wire(frame) {
  return JSON.stringify({ ...frame, frame_sequence: outputSequence++ });
}

function write(frame) {
  process.stdout.write(`${wire(frame)}\n`);
}

function finishPublication(frame) {
  const send = () => {
    write(frame);
    closeInput();
  };
  if (projectId === "slow-publication-terminal") setTimeout(send, 2_250);
  else send();
}

function fail() {
  clearLeaseIdleTimer();
  write({ type: "failed", code: "PROTOCOL" });
  process.exitCode = 1;
}

lines.on("line", (line) => {
  let frame;
  try { frame = JSON.parse(line); } catch { fail(); return; }
  if (frame.frame_sequence !== inputSequence++) { fail(); return; }
  if (frame.type === "hello") {
    write({ type: "ready", protocol_version: wrongReadyVersion ? "1.1" : "2.0" });
    return;
  }
  if (frame.type === "lease") {
    projectId = frame.project_id;
    write({ type: "lease-acquired", root_identity: "nfi1:windows:0000000000000001:00000000000000000000000000000002" });
    scheduleLeaseIdleTimeout();
    return;
  }
  if (frame.type === "keepalive") {
    if (keepaliveInFlight) { fail(); return; }
    if (projectId === "lease-forced-exit") {
      clearLeaseIdleTimer();
      process.exitCode = 1;
      closeInput();
      return;
    }
    if (projectId === "lease-missing-ack") return;
    keepaliveInFlight = true;
    const acknowledge = () => {
      keepaliveInFlight = false;
      keepaliveCount += 1;
      if (projectId === "lease-wrong-ack") write({ type: "released" });
      else if (projectId === "lease-trailing-ack") {
        process.stdout.write(`${wire({ type: "lease-alive" })}\n${wire({ type: "lease-alive" })}\n`);
      }
      else {
        write({ type: "lease-alive" });
        if (projectId === "lease-late-trailing-ack" && keepaliveCount === 1) {
          setTimeout(() => write({ type: "lease-alive" }), 100);
        }
      }
      scheduleLeaseIdleTimeout();
    };
    if (delayedKeepalive) setTimeout(acknowledge, 150);
    else acknowledge();
    return;
  }
  if (frame.type === "release") {
    if (keepaliveInFlight || (leaseIdleTimeout && keepaliveCount === 0)) {
      fail();
      return;
    }
    clearLeaseIdleTimer();
    write({ type: "released" });
    if (projectId === "lease-delayed-exit") setTimeout(closeInput, 150);
    else closeInput();
    return;
  }
  if (frame.type === "publish") {
    if (process.argv.includes("busy-publication")) {
      write({ type: "failed", code: "LEASE_BUSY" });
      process.exitCode = 1;
      closeInput();
      return;
    }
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
    write({ type: "lease-acquired", root_identity: "nfi1:windows:0000000000000001:00000000000000000000000000000002" });
    return;
  }
  if (frame.type === "manifest") {
    artifactIndex = frame.artifacts[0]?.index ?? 0;
    if (projectId === "wrong-artifact-index") artifactIndex += 1;
    const ready = { type: "artifact-ready", index: artifactIndex };
    if (projectId === "slow-artifact-ready") setTimeout(() => write(ready), 2_250);
    else write(ready);
    return;
  }
  if (frame.type === "probe" || frame.type === "reconcile") {
    finishPublication({
      type: frame.type === "reconcile" || projectId === "probe-swapped-terminal" ? "committed" : "exact-publication-proof",
      attempt_id: attemptId,
      manifest_sha256: manifestSha256,
    });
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
      closeInput();
      return;
    }
    if (projectId === "native-retained") {
      write({ type: "retained", code: "TIMEOUT" });
      closeInput();
      return;
    }
    const terminal = {
      type: projectId === "publish-swapped-terminal" ? "exact-publication-proof" : "committed",
      attempt_id: projectId === "wrong-attempt-binding" ? "wrong-attempt" : attemptId,
      manifest_sha256: manifestSha256,
    };
    if (projectId === "slow-publication-terminal") {
      finishPublication(terminal);
      return;
    }
    write(terminal);
    if (projectId === "trailing-frame") write({ type: "ready", protocol_version: "2.0" });
    if (projectId === "duplicate-terminal") write(terminal);
    if (projectId === "delayed-exit") setTimeout(closeInput, 100);
    else closeInput();
    return;
  }
  if (frame.type === "abort") {
    if (projectId !== "idle-timeout" && projectId !== "total-timeout") {
      write({ type: "failed", code: "ABORTED" });
      closeInput();
    }
    return;
  }
  fail();
});

process.once("exit", clearLeaseIdleTimer);
