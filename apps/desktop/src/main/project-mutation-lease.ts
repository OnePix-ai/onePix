import { projectIdSchema, type ProjectId } from "@onepix/domain";

import type {
  NativeFsGuardClient,
  ProjectMutationLease,
} from "../native-fs-guard/client.js";

export interface ProjectMutationLeasePort {
  withLease<T>(
    projectId: ProjectId,
    operation: (guard: ProjectMutationLeaseGuard) => Promise<T>,
  ): Promise<T>;
}

export interface ProjectMutationLeaseGuard {
  readonly signal: AbortSignal;
  verifyActive(): Promise<void>;
}

type NativeLeaseClient = Pick<NativeFsGuardClient, "acquireLease">;

export class NativeProjectMutationLease implements ProjectMutationLeasePort {
  readonly #client: NativeLeaseClient;

  constructor(client: NativeLeaseClient) {
    this.#client = client;
  }

  async withLease<T>(
    projectIdValue: ProjectId,
    operation: (guard: ProjectMutationLeaseGuard) => Promise<T>,
  ): Promise<T> {
    let lease: ProjectMutationLease;
    try {
      const projectId = projectIdSchema.parse(projectIdValue);
      if (typeof operation !== "function") throw leaseFailure();
      lease = await this.#client.acquireLease({ projectId });
    } catch {
      throw leaseFailure();
    }

    let operationFailed = false;
    try {
      const guard: ProjectMutationLeaseGuard = Object.freeze({
        signal: lease.signal,
        verifyActive: async () => {
          try {
            await lease.verifyActive();
          } catch {
            throw leaseFailure();
          }
        },
      });
      return await operation(guard);
    } catch (error) {
      operationFailed = true;
      throw error;
    } finally {
      try {
        await lease.release();
      } catch {
        if (!operationFailed) throw leaseFailure();
      }
    }
  }
}

class ProjectMutationLeaseError extends Error {
  constructor() {
    super("Project mutation lease failed");
    this.name = "ProjectMutationLeaseError";
  }
}

function leaseFailure(): ProjectMutationLeaseError {
  return new ProjectMutationLeaseError();
}
