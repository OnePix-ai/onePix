import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { mkdir } from "node:fs/promises";
import { registerNativeGlobalWorkspace, readNativeWorkspaceRegistration } from "@onepix/persistence";
import { NativeSourceClient } from "../../packages/node-engine/src/internal/native-fs-guard/source-client.js";
import { testRecordLeaseResolver } from "./configure-record-lease.js";

/** Current native read port plus durable global registration for an owned test root. */
export async function productEntryNativeFixture(globalWorkspaceRoot: string, readonly = false) {
  const nativeSource = new NativeSourceClient(testRecordLeaseResolver);
  const registrationRoot = join(dirname(globalWorkspaceRoot), `native-fixture-registration-${createHash("sha256").update(globalWorkspaceRoot).digest("hex").slice(0, 24)}`);
  if (readonly) {
    const previous = await readNativeWorkspaceRegistration(registrationRoot);
    if (!previous || previous.root_path !== globalWorkspaceRoot) throw Error("readonly_native_fixture_registration_missing");
    await nativeSource.root(globalWorkspaceRoot, previous.root_identity);
    return { nativeSource, globalRootIdentity: previous.root_identity };
  }
  await mkdir(registrationRoot, { recursive: true });
  const globalRootIdentity = await registerNativeGlobalWorkspace(registrationRoot, globalWorkspaceRoot,
    expected => nativeSource.root(globalWorkspaceRoot, expected));
  return { nativeSource, globalRootIdentity };
}
