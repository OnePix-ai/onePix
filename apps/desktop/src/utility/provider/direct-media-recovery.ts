import {
  directMediaTaskIdentityKey,
  directMediaTaskIdentitySchema,
  verifyDirectMediaTaskRecovery,
  type DirectMediaTaskBindingStore,
  type DirectMediaTaskIdentity,
  type DirectMediaTaskRecovery,
} from "@onepix/provider-adapters";

export interface UtilityDirectMediaRecoveryDependencies {
  readonly bindings: Pick<DirectMediaTaskBindingStore, "require">;
}

export class UtilityDirectMediaRecoveryError extends Error {
  readonly code = "CONFIG_INVALID" as const;

  constructor() {
    super("Direct media recovery failed");
    this.name = "UtilityDirectMediaRecoveryError";
  }
}

export class UtilityDirectMediaRecoveryService {
  readonly #bindings: Pick<DirectMediaTaskBindingStore, "require">;

  constructor(dependencies: UtilityDirectMediaRecoveryDependencies) {
    if (typeof dependencies.bindings.require !== "function") {
      throw new TypeError("Invalid direct media recovery dependencies");
    }
    this.#bindings = dependencies.bindings;
  }

  async recover(identityValue: DirectMediaTaskIdentity): Promise<DirectMediaTaskRecovery> {
    try {
      const identity = directMediaTaskIdentitySchema.parse(identityValue);
      const recovery = verifyDirectMediaTaskRecovery(
        await this.#bindings.require(identity),
      );
      if (
        directMediaTaskIdentityKey(recovery) !==
          directMediaTaskIdentityKey(identity) ||
        recovery.profile.value.credential_ref === undefined ||
        recovery.profile.value.credential_ref !== recovery.credential_ref ||
        recovery.profile.value.credential_kind === "none"
      ) {
        throw new TypeError("Direct media recovery is invalid");
      }
      return recovery;
    } catch {
      throw new UtilityDirectMediaRecoveryError();
    }
  }
}
