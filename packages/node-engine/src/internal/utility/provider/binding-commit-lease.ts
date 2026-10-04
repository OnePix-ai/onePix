import { lstat, mkdir, realpath } from "node:fs/promises";
import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { ProviderBindingCommitGuard, ProviderBindingCommitLeasePort, ProviderBindingDocument } from "@onepix/persistence";
import type { NativeExecutionOwnership } from "../../../execution-ownership.js";
import { NativeFsGuardClient, type ProjectMutationLease } from "../../native-fs-guard/client.js";
import { nativeFsGuardTarget } from "../../native-fs-guard/startup.js";

const keys: Readonly<Record<ProviderBindingDocument, string>> = Object.freeze({
  "direct-media-task-bindings": "provider_binding_direct_media",
  "workflow-task-bindings": "provider_binding_workflow",
});
/** One native lock per shared document, retained only through its actual atomic commit. */
export class NativeProviderBindingCommitLease implements ProviderBindingCommitLeasePort {
  readonly #tasksRoot: string;
  readonly #leaseRoot: string;
  readonly #owner: Pick<NativeExecutionOwnership, "admission">;
  readonly #client: NativeFsGuardClient;
  readonly #captured = new WeakSet<ProviderBindingCommitGuard>();
  constructor(options: {
    tasksRoot: string;
    ownership: Pick<NativeExecutionOwnership, "admission">;
    nativeFsGuardResourcesRoot: string;
    executionMode: "development" | "packaged";
  }) {
    this.#tasksRoot = options.tasksRoot;
    this.#leaseRoot = join(options.tasksRoot, ".provider-binding-commit-leases-v1");
    this.#owner = options.ownership;
    this.#client = new NativeFsGuardClient({
      executionMode: options.executionMode,
      leaseRoot: this.#leaseRoot,
      resourcesRoot: options.nativeFsGuardResourcesRoot,
      target: nativeFsGuardTarget(process.platform, process.arch),
    });
  }
  capture(): ProviderBindingCommitGuard {
    const admission = this.#owner.admission();
    if (!admission.assertActive) throw Error("binding_original_owner_unavailable");
    const guard = Object.freeze({ signal: admission.signal, verify: admission.verify, assertActive: admission.assertActive });
    guard.assertActive();
    this.#captured.add(guard);
    return guard;
  }
  async withLease<T>(tasksRoot: string, document: ProviderBindingDocument, original: ProviderBindingCommitGuard, operation: (guard: ProviderBindingCommitGuard) => Promise<T>): Promise<T> {
    if (tasksRoot !== this.#tasksRoot || !Object.hasOwn(keys, document) || !this.#captured.has(original)) throw Error("binding_commit_authority_invalid");
    await original.verify();
    const root = await lstat(tasksRoot);
    if (!root.isDirectory() || root.isSymbolicLink() || await realpath(tasksRoot) !== tasksRoot) throw Error("binding_tasks_root_changed");
    original.assertActive();
    await mkdir(this.#leaseRoot, { mode: 0o700 }).catch(error => { if (error?.code !== "EEXIST") throw error; });
    const directory = await lstat(this.#leaseRoot);
    if (!directory.isDirectory() || directory.isSymbolicLink() || await realpath(this.#leaseRoot) !== this.#leaseRoot) throw Error("binding_lease_root_changed");
    let lease: ProjectMutationLease;
    const deadline = Date.now() + 30_000;
    for (;;) {
      await original.verify();
      try { lease = await this.#client.acquireLease({ projectId: keys[document] }); break; }
      catch (error) {
        if (!(error instanceof Error) || !("code" in error) || error.code !== "NATIVE_FS_GUARD_BUSY" || Date.now() >= deadline) throw error;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    }
    let active = true;
    const signal = AbortSignal.any([original.signal, lease.signal]);
    const assertActive = () => {
      if (!active) throw Error("binding_commit_lease_expired");
      original.assertActive();
      signal.throwIfAborted();
      for (const [path, expected] of [[tasksRoot, root], [this.#leaseRoot, directory]] as const) {
        const current = lstatSync(path);
        if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== expected.dev || current.ino !== expected.ino || realpathSync(path) !== path) throw Error("binding_commit_root_changed");
      }
    };
    const guard = Object.freeze({ signal, assertActive, verify: async () => { assertActive(); await original.verify(); await lease.verifyActive(); assertActive(); } });
    let failed = false;
    try { await guard.verify(); return await operation(guard); }
    catch (error) { failed = true; throw error; }
    finally {
      active = false;
      try { await lease.release(); } catch (error) { if (!failed) throw error; }
    }
  }
}
