import type { UpdateStatusV1 } from "@onepix/contracts";

export const MAX_UPDATE_REMINDERS_PER_VERSION = 2;
const RETRY_MS = 750;

interface UpdateReminderDependencies {
  readonly getStatus: () => UpdateStatusV1;
  readonly isForeground: () => boolean;
  readonly isBusy: () => boolean;
  readonly getReminderCount: (version: string) => number | Promise<number>;
  readonly incrementReminderCount: (version: string) => Promise<boolean>;
  readonly releaseReminderCount: (version: string) => Promise<void>;
  readonly offerReminder: (version: string) => boolean | Promise<boolean>;
}

export interface UpdateReminderScheduler {
  refresh(): void;
  suppressForLaunch(): void;
  dispose(): Promise<void>;
}

function reminderVersion(status: UpdateStatusV1): string | undefined {
  if (status.state === "ready" || status.state === "deferred" ||
      (status.state === "available" && status.release?.automatic_download !== true)) {
    return status.version;
  }
  return undefined;
}

export function createUpdateReminderScheduler(dependencies: UpdateReminderDependencies): UpdateReminderScheduler {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cappedVersion: string | undefined;
  let pending: Promise<void> | undefined;
  let offered = false;
  let suppressed = false;
  let disposed = false;

  function candidateVersion(): string | undefined {
    if (disposed || offered || suppressed) return undefined;
    const version = reminderVersion(dependencies.getStatus());
    return version === cappedVersion ? undefined : version;
  }

  function canOffer(version: string): boolean {
    return candidateVersion() === version && dependencies.isForeground() && !dependencies.isBusy();
  }

  function cancelRetry(): void {
    clearTimeout(timer);
    timer = undefined;
  }

  function scheduleRetry(): void {
    if (timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      refresh();
    }, RETRY_MS);
    timer.unref();
  }

  async function attempt(version: string): Promise<void> {
    try {
      if (!canOffer(version)) return;
      const count = await dependencies.getReminderCount(version);
      if (count >= MAX_UPDATE_REMINDERS_PER_VERSION) {
        cappedVersion = version;
        return;
      }
      if (!canOffer(version) || !(await dependencies.incrementReminderCount(version))) return;

      if (canOffer(version)) {
        offered = true;
        if (await dependencies.offerReminder(version)) return;
        offered = false;
      }
      await dependencies.releaseReminderCount(version);
    } catch {
      // Retry storage failures. An uncertain dialog dispatch keeps the reserved count.
    }
  }

  function refresh(): void {
    if (pending !== undefined) return;
    const version = candidateVersion();
    if (version === undefined) {
      cancelRetry();
      return;
    }
    if (!dependencies.isForeground() || dependencies.isBusy()) {
      scheduleRetry();
      return;
    }
    cancelRetry();
    pending = Promise.resolve().then(() => attempt(version)).finally(() => {
      pending = undefined;
      if (candidateVersion() !== undefined) scheduleRetry();
    });
  }

  return {
    refresh,
    suppressForLaunch() {
      suppressed = true;
      cancelRetry();
    },
    async dispose() {
      disposed = true;
      cancelRetry();
      if (!offered) await pending;
    },
  };
}
