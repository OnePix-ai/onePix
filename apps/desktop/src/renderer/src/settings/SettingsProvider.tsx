import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

export interface SettingsPort {
  get(): Promise<Record<string, unknown>>;
  update(
    settings: Readonly<Record<string, unknown>>,
  ): Promise<Record<string, unknown>>;
}

export interface SettingsContextValue {
  readonly error: "load" | "save" | undefined;
  readonly saving: boolean;
  readonly snapshot: Readonly<Record<string, unknown>>;
  readonly state: "error" | "loading" | "ready";
  patch(values: Readonly<Record<string, unknown>>): Promise<void>;
  retry(): void;
}

interface SettingsProviderProps {
  readonly children: React.ReactNode;
  readonly settings: SettingsPort;
}

interface PendingPatch {
  readonly generation: number;
  readonly id: number;
  readonly port: SettingsPort;
  readonly values: Readonly<Record<string, unknown>>;
}

interface LoadRequest {
  readonly port: SettingsPort;
  readonly promise: Promise<Record<string, unknown>>;
}

const SettingsContext = createContext<SettingsContextValue | undefined>(undefined);

function immutableSnapshot(
  value: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  return Object.freeze({ ...value });
}

export function SettingsProvider({
  children,
  settings,
}: SettingsProviderProps): React.JSX.Element {
  const [error, setError] = useState<"load" | "save" | undefined>();
  const [saving, setSaving] = useState(false);
  const [snapshot, setSnapshot] = useState<Readonly<Record<string, unknown>>>(() =>
    immutableSnapshot({})
  );
  const [state, setState] = useState<"error" | "loading" | "ready">("loading");
  const activePort = useRef(settings);
  const loadedPort = useRef<SettingsPort | undefined>(undefined);
  const loadGeneration = useRef(0);
  const loadRequest = useRef<LoadRequest | undefined>(undefined);
  const mounted = useRef(false);
  const nextPatchId = useRef(0);
  const pending = useRef<PendingPatch[]>([]);
  const persisted = useRef<Readonly<Record<string, unknown>>>(immutableSnapshot({}));
  const portGeneration = useRef(0);
  const writes = useRef<Promise<void>>(Promise.resolve());

  const optimisticSnapshot = useCallback((): Readonly<Record<string, unknown>> => {
    let next: Readonly<Record<string, unknown>> = persisted.current;
    for (const patch of pending.current) {
      next = { ...next, ...patch.values };
    }
    return immutableSnapshot(next);
  }, []);

  const publishPendingState = useCallback(() => {
    if (!mounted.current) return;
    setSnapshot(optimisticSnapshot());
    setSaving(pending.current.length > 0);
  }, [optimisticSnapshot]);

  const load = useCallback((force = false) => {
    const port = settings;
    const generation = portGeneration.current;
    const subscription = ++loadGeneration.current;
    setState("loading");
    setError(undefined);
    if (force || loadRequest.current?.port !== port) {
      loadRequest.current = { port, promise: port.get() };
    }
    const request = loadRequest.current;
    if (request === undefined) return;
    void request.promise.then(
      (loaded) => {
        if (
          !mounted.current ||
          subscription !== loadGeneration.current ||
          generation !== portGeneration.current ||
          activePort.current !== port
        ) return;
        persisted.current = immutableSnapshot(loaded);
        loadedPort.current = port;
        setSnapshot(optimisticSnapshot());
        setState("ready");
      },
      () => {
        if (
          !mounted.current ||
          subscription !== loadGeneration.current ||
          generation !== portGeneration.current ||
          activePort.current !== port
        ) return;
        setError("load");
        setState("error");
      },
    );
  }, [optimisticSnapshot, settings]);

  useEffect(() => {
    mounted.current = true;
    if (activePort.current !== settings) {
      activePort.current = settings;
      portGeneration.current += 1;
      loadedPort.current = undefined;
      pending.current = [];
      persisted.current = immutableSnapshot({});
      writes.current = Promise.resolve();
      setError(undefined);
      setSaving(false);
      setSnapshot(immutableSnapshot({}));
      setState("loading");
    }
    load();
    return () => {
      mounted.current = false;
      loadGeneration.current += 1;
    };
  }, [load]);

  const patch = useCallback((values: Readonly<Record<string, unknown>>): Promise<void> => {
    if (
      state !== "ready" ||
      activePort.current !== settings ||
      loadedPort.current !== settings
    ) return Promise.resolve();
    const generation = portGeneration.current;
    const queued: PendingPatch = {
      generation,
      id: ++nextPatchId.current,
      port: settings,
      values: immutableSnapshot(values),
    };
    pending.current.push(queued);
    if (mounted.current) {
      setError(undefined);
      setState("ready");
    }
    publishPendingState();

    const operation = writes.current.then(async () => {
      if (
        queued.generation !== portGeneration.current ||
        activePort.current !== queued.port
      ) return;
      const candidate = immutableSnapshot({
        ...persisted.current,
        ...queued.values,
      });
      try {
        const saved = await queued.port.update(candidate);
        if (
          queued.generation !== portGeneration.current ||
          activePort.current !== queued.port
        ) return;
        persisted.current = immutableSnapshot(saved);
      } catch {
        if (
          mounted.current &&
          queued.generation === portGeneration.current &&
          activePort.current === queued.port
        ) setError("save");
      } finally {
        if (
          queued.generation !== portGeneration.current ||
          activePort.current !== queued.port
        ) return;
        pending.current = pending.current.filter(({ id }) => id !== queued.id);
        publishPendingState();
      }
    });
    writes.current = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }, [publishPendingState, settings, state]);

  const value = useMemo<SettingsContextValue>(() => ({
    error,
    patch,
    retry: () => load(true),
    saving,
    snapshot,
    state,
  }), [error, load, patch, saving, snapshot, state]);

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings(): SettingsContextValue {
  const value = useContext(SettingsContext);
  if (value === undefined) {
    throw new Error("useSettings must be used within SettingsProvider");
  }
  return value;
}
