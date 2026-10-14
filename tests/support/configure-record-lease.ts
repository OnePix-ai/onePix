import { resolve } from "node:path";
import { configureAgentRecordLeasePort } from "../../packages/persistence/src/agent-record-lease.js";
import { NativeAgentRecordLeasePort } from "../../apps/desktop/src/native-fs-guard/record-client.js";
import { NativeFsGuardResolver } from "../../apps/desktop/src/native-fs-guard/resolver.js";
import { nativeFsGuardTarget } from "../../apps/desktop/src/native-fs-guard/startup.js";

// Explicit test assembly uses the same verified native implementation as Main,
// Utility and a future CLI; persistence never falls back to a process-only lock.
const target = nativeFsGuardTarget(process.platform, process.arch);
export const testRecordLeaseResolver = new NativeFsGuardResolver({
  executionMode: "development",
  platform: process.platform,
  resourcesRoot: resolve(".cache/native-fs-guard", target),
  target,
});
export const testRecordLeasePort = new NativeAgentRecordLeasePort(testRecordLeaseResolver);
configureAgentRecordLeasePort(testRecordLeasePort);
