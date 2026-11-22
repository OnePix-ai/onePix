import { useEffect, useRef, useState } from "react";

import type { UpdateStatusV1 } from "@onepix/contracts";

type UpdateApi = Window["onePix"]["updates"];
export type UpdateAction = "check" | "download" | "install" | "retry";

export function useUpdateStatus(api: UpdateApi | undefined) {
  const activeLifecycle = useRef<{ revision: number; pending: boolean } | undefined>(undefined);
  const [dismissedVersions, setDismissedVersions] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [loadFailed, setLoadFailed] = useState(false);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<UpdateStatusV1>();

  useEffect(() => {
    if (api === undefined) return;
    const lifecycle = { pending: false, revision: 0 };
    activeLifecycle.current = lifecycle;
    let unsubscribe: (() => void) | undefined;
    const receive = (next: UpdateStatusV1): void => {
      if (activeLifecycle.current !== lifecycle) return;
      lifecycle.revision += 1;
      setLoadFailed(false);
      setStatus(next);
    };
    const load = async (): Promise<void> => {
      try {
        const dispose = api.subscribe(receive);
        if (typeof dispose !== "function") throw new TypeError("Update subscription failed");
        unsubscribe = dispose;
        const initial = await api.get();
        if (lifecycle.revision === 0) receive(initial);
      } catch {
        if (activeLifecycle.current === lifecycle && lifecycle.revision === 0) {
          setLoadFailed(true);
          setStatus(undefined);
        }
      }
    };
    void load();
    return () => {
      activeLifecycle.current = undefined;
      try {
        unsubscribe?.();
      } catch {
        // Renderer ownership is already cleared; native cleanup is best effort.
      }
    };
  }, [api]);

  const dismissCurrentVersion = (): void => {
    if (status === undefined || !("version" in status)) return;
    setDismissedVersions((versions) => versions.has(status.version)
      ? versions
      : new Set([...versions, status.version]));
  };

  const dismissReminder = async (): Promise<void> => {
    dismissCurrentVersion();
    try {
      await api?.dismissReminder();
    } catch {
      // The reminder stays dismissed locally without changing the update state.
    }
  };

  const runAction = async (action: UpdateAction): Promise<void> => {
    const lifecycle = activeLifecycle.current;
    if (api === undefined || lifecycle === undefined || lifecycle.pending) return;
    if (action === "download" || action === "install") dismissCurrentVersion();
    const revision = lifecycle.revision;
    lifecycle.pending = true;
    setPending(true);
    const actionIsCurrent = (): boolean => activeLifecycle.current === lifecycle &&
      lifecycle.revision === revision;
    try {
      const next = action === "download"
        ? await api.download()
        : action === "install"
        ? await api.restartAndInstall()
        : await api.check();
      if (actionIsCurrent()) {
        setLoadFailed(false);
        setStatus(next);
      }
    } catch {
      if (actionIsCurrent()) {
        setStatus(undefined);
        setLoadFailed(true);
      }
    } finally {
      lifecycle.pending = false;
      if (activeLifecycle.current === lifecycle) setPending(false);
    }
  };

  const reminder = status !== undefined && "reminder" in status &&
      status.reminder === true && !dismissedVersions.has(status.version) &&
      (status.state !== "available" || status.release?.automatic_download !== true)
    ? status
    : undefined;

  return { dismissReminder, loadFailed, pending, reminder, runAction, status };
}
