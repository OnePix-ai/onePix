import type { UtilityCommand, UtilityEvent } from "@onepix/contracts";

/** Existing generation lifecycle shared by Main clients, without resource policy. */
export interface UtilityClientSupervisor {
  onGenerationDisposed(listener: () => void): () => void;
  onGenerationReady(listener: () => void): () => void;
  request(command: UtilityCommand): void;
  subscribe(listener: (event: UtilityEvent) => void): () => void;
}
