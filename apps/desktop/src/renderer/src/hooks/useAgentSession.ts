import type {
  AgentActivitySnapshotViewV1,
  AgentActivityStatusEventV1,
  AgentAvailabilityV1,
  AgentDocumentViewV1,
  AgentPlanRequestIpcV1,
  AgentSessionViewV1,
  AgentStatusEventV1,
} from "@onepix/contracts/agent";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { AgentApi } from "../../../preload/agent-api.js";
import { mergeAgentActivitySnapshot } from
  "../features/tasks/agent-conversation.js";

export type AgentOperation =
  | "approving"
  | "cancelling"
  | "importing"
  | "loading"
  | "planning"
  | "rejecting"
  | "removing";

export interface AgentSessionController {
  readonly active: boolean;
  readonly activity: AgentActivitySnapshotViewV1 | undefined;
  readonly availability: AgentAvailabilityV1 | undefined;
  readonly documents: readonly AgentDocumentViewV1[];
  readonly errorCode: string | undefined;
  readonly operation: AgentOperation | undefined;
  readonly session: AgentSessionViewV1 | undefined;
  addDocument(document: AgentDocumentViewV1): void;
  approveAndStart(): Promise<AgentSessionViewV1 | undefined>;
  cancel(): Promise<AgentSessionViewV1 | undefined>;
  importDocument(): Promise<AgentDocumentViewV1 | undefined>;
  plan(request: AgentPlanRequestIpcV1): Promise<AgentSessionViewV1 | undefined>;
  reject(reason: string): Promise<AgentSessionViewV1 | undefined>;
  removeDocument(documentId: string): Promise<boolean>;
}

export interface AgentSessionRecoveryScope {
  baselineInitialized: boolean;
  ignoredSessionId: string | undefined;
  ownedSessionId: string | undefined;
}

interface UseAgentSessionOptions {
  readonly recoverExistingSession?: boolean;
  readonly recoveryScope?: AgentSessionRecoveryScope;
}

export function createAgentSessionRecoveryScope(): AgentSessionRecoveryScope {
  return {
    baselineInitialized: false,
    ignoredSessionId: undefined,
    ownedSessionId: undefined,
  };
}

const activeStatuses = new Set<AgentSessionViewV1["status"]>([
  "assembling",
  "awaiting_approval",
  "planning",
  "starting",
]);

export function useAgentSession(
  api: AgentApi,
  utilityReady = true,
  options: UseAgentSessionOptions = {},
): AgentSessionController {
  const recoverExistingSession = options.recoverExistingSession ?? true;
  const [activity, setActivity] = useState<AgentActivitySnapshotViewV1>();
  const [availability, setAvailability] = useState<AgentAvailabilityV1>();
  const [documents, setDocuments] = useState<readonly AgentDocumentViewV1[]>([]);
  const [errorCode, setErrorCode] = useState<string>();
  const [operation, setOperation] = useState<AgentOperation>();
  const [session, setSession] = useState<AgentSessionViewV1>();
  const mounted = useRef(false);
  const operationGeneration = useRef(0);
  const sequence = useRef<{
    readonly sessionId: string;
    readonly value: number;
  } | undefined>(undefined);
  const localRecoveryScope = useRef(createAgentSessionRecoveryScope());
  const recoveryScope = options.recoveryScope ?? localRecoveryScope.current;
  const claimSessionGeneration = useRef<number | undefined>(undefined);
  const sessionRef = useRef<AgentSessionViewV1 | undefined>(undefined);

  const commitSession = useCallback((
    candidate: AgentSessionViewV1 | undefined,
    owned = false,
  ) => {
    if (!mounted.current) return;
    if (owned && candidate !== undefined) {
      recoveryScope.ownedSessionId = candidate.agent_session_id;
      claimSessionGeneration.current = undefined;
    }
    if (
      candidate !== undefined &&
      !recoverExistingSession &&
      recoveryScope.ownedSessionId !== candidate.agent_session_id
    ) {
      if (
        claimSessionGeneration.current === undefined ||
        recoveryScope.ignoredSessionId === candidate.agent_session_id
      ) {
        return;
      }
      recoveryScope.ownedSessionId = candidate.agent_session_id;
      claimSessionGeneration.current = undefined;
    }
    const current = sessionRef.current;
    if (
      current !== undefined &&
      candidate !== undefined &&
      current.agent_session_id === candidate.agent_session_id &&
      current.revision > candidate.revision
    ) {
      return;
    }
    if (candidate?.agent_session_id !== current?.agent_session_id) {
      setActivity((existing) => {
        if (candidate === undefined || existing === undefined) return undefined;
        return activitySessionId(existing) === candidate.agent_session_id
          ? existing
          : undefined;
      });
    }
    sessionRef.current = candidate;
    setSession(candidate);
  }, [recoverExistingSession, recoveryScope]);

  const acceptStatus = useCallback((event: AgentStatusEventV1) => {
    const previous = sequence.current;
    if (
      previous?.sessionId === event.session.agent_session_id &&
      event.sequence <= previous.value
    ) {
      return;
    }
    sequence.current = {
      sessionId: event.session.agent_session_id,
      value: event.sequence,
    };
    commitSession(event.session);
  }, [commitSession]);

  const acceptActivity = useCallback((event: AgentActivityStatusEventV1) => {
    if (!mounted.current) return;
    if (
      !recoverExistingSession &&
      (
        recoveryScope.ignoredSessionId === event.event.agent_session_id ||
        (
          recoveryScope.ownedSessionId !== event.event.agent_session_id &&
          claimSessionGeneration.current === undefined
        )
      )
    ) {
      return;
    }
    setActivity((current) => mergeAgentActivitySnapshot(current, event));
  }, [recoverExistingSession, recoveryScope]);

  const acceptActivitySnapshot = useCallback((
    candidate: AgentActivitySnapshotViewV1 | undefined,
  ) => {
    if (candidate === undefined) return;
    const candidateSessionId = activitySessionId(candidate);
    if (
      !recoverExistingSession &&
      (
        recoveryScope.ignoredSessionId === candidateSessionId ||
        (
          recoveryScope.ownedSessionId !== candidateSessionId &&
          claimSessionGeneration.current === undefined
        )
      )
    ) {
      return;
    }
    setActivity((current) => mergeAgentActivitySnapshot(current, candidate));
  }, [recoverExistingSession, recoveryScope]);

  useEffect(() => {
    mounted.current = true;
    if (!utilityReady) {
      operationGeneration.current += 1;
      setAvailability({ available: false, reason: "utility_unavailable" });
      setOperation(undefined);
      return () => {
        mounted.current = false;
        operationGeneration.current += 1;
      };
    }
    let dispose: () => void = () => undefined;
    try {
      dispose = api.subscribe((event) => {
        if ("current" in event) {
          setAvailability(event.current.availability);
          commitSession(event.current.session ?? undefined);
          acceptActivitySnapshot(event.current.activity);
        } else if ("session" in event) acceptStatus(event);
        else if ("event" in event) acceptActivity(event);
        else acceptActivitySnapshot(event.activity);
      });
    } catch (error) {
      setErrorCode(errorCodeOf(error));
    }
    const generation = ++operationGeneration.current;
    setOperation("loading");
    void api.current().then(
      (current) => {
        if (!mounted.current || generation !== operationGeneration.current) return;
        setAvailability(current.availability);
        if (!recoverExistingSession && !recoveryScope.baselineInitialized) {
          recoveryScope.baselineInitialized = true;
          recoveryScope.ignoredSessionId = current.session?.agent_session_id;
        }
        commitSession(current.session ?? undefined);
        acceptActivitySnapshot(current.activity);
        setErrorCode(undefined);
      },
      (error) => {
        if (!mounted.current || generation !== operationGeneration.current) return;
        setAvailability({ available: false, reason: "utility_unavailable" });
        setErrorCode(errorCodeOf(error));
      },
    ).finally(() => {
      if (mounted.current && generation === operationGeneration.current) {
        setOperation(undefined);
      }
    });
    return () => {
      mounted.current = false;
      operationGeneration.current += 1;
      dispose();
    };
  }, [
    acceptStatus,
    acceptActivity,
    acceptActivitySnapshot,
    api,
    commitSession,
    recoverExistingSession,
    recoveryScope,
    utilityReady,
  ]);

  useEffect(() => {
    if (operation !== "planning") return;
    const timer = setInterval(() => {
      void api.current().then((current) => {
        if (mounted.current) {
          commitSession(current.session ?? undefined);
          acceptActivitySnapshot(current.activity);
        }
      }).catch(() => undefined);
    }, 300);
    return () => clearInterval(timer);
  }, [operation, acceptActivitySnapshot, api, commitSession]);

  useEffect(() => {
    if (!utilityReady || session?.status !== "awaiting_approval") return;
    const refresh = (): void => {
      void api.current().then((current) => {
        if (!mounted.current) return;
        setAvailability(current.availability);
        if (current.session !== null) {
          commitSession(current.session);
          acceptActivitySnapshot(current.activity);
        }
      }).catch(() => undefined);
    };
    refresh();
    const timer = setInterval(refresh, 300);
    return () => clearInterval(timer);
  }, [acceptActivitySnapshot, api, commitSession, session?.status, utilityReady]);

  const runSession = useCallback(async (
    nextOperation: Exclude<AgentOperation, "importing" | "loading" | "removing">,
    operationCall: () => Promise<AgentSessionViewV1>,
    supersede = false,
  ): Promise<AgentSessionViewV1 | undefined> => {
    if (operation !== undefined && !supersede) return undefined;
    const generation = ++operationGeneration.current;
    if (nextOperation === "planning") {
      claimSessionGeneration.current = generation;
      setActivity(undefined);
    }
    setOperation(nextOperation);
    setErrorCode(undefined);
    try {
      const next = await operationCall();
      if (!mounted.current || generation !== operationGeneration.current) return undefined;
      commitSession(next, nextOperation === "planning");
      return next;
    } catch (error) {
      if (mounted.current && generation === operationGeneration.current) {
        setErrorCode(errorCodeOf(error));
      }
      return undefined;
    } finally {
      if (
        nextOperation === "planning" &&
        mounted.current &&
        generation === operationGeneration.current
      ) {
        try {
          const current = await api.current();
          if (mounted.current && generation === operationGeneration.current) {
            setAvailability(current.availability);
            if (
              current.session !== null &&
              current.session.agent_session_id !== recoveryScope.ignoredSessionId
            ) {
              commitSession(current.session, true);
              acceptActivitySnapshot(current.activity);
            }
          }
        } catch {
          // The operation result remains authoritative when reconciliation is unavailable.
        }
      }
      if (
        nextOperation === "planning" &&
        claimSessionGeneration.current === generation
      ) {
        claimSessionGeneration.current = undefined;
      }
      if (mounted.current && generation === operationGeneration.current) {
        setOperation(undefined);
      }
    }
  }, [acceptActivitySnapshot, api, commitSession, operation, recoveryScope]);

  const plan = useCallback((request: AgentPlanRequestIpcV1) =>
    runSession("planning", () => api.plan(request)), [api, runSession]);

  const approveAndStart = useCallback(() => {
    const current = sessionRef.current;
    const summary = current?.plan;
    if (current === undefined || summary === undefined || current.status !== "awaiting_approval") {
      return Promise.resolve(undefined);
    }
    return runSession("approving", () => api.approveAndStart({
      agent_session_id: current.agent_session_id,
      approval_id: `approval-${summary.plan_id}-${String(current.revision)}`,
      budget: summary.budget,
      bundle_digest: summary.bundle_digest,
      context_digest: summary.context_digest,
      decision: "approved",
      owner_token: current.owner_token,
      plan_id: summary.plan_id,
      schema_version: 1,
    }));
  }, [api, runSession]);

  const cancel = useCallback(() => {
    const current = sessionRef.current;
    return current === undefined
      ? Promise.resolve(undefined)
      : runSession("cancelling", () => api.cancel({
        agent_session_id: current.agent_session_id,
        owner_token: current.owner_token,
      }), true);
  }, [api, runSession]);

  const reject = useCallback((reason: string) => {
    const current = sessionRef.current;
    return current === undefined
      ? Promise.resolve(undefined)
      : runSession("rejecting", () => api.reject({
        agent_session_id: current.agent_session_id,
        owner_token: current.owner_token,
        reason,
      }));
  }, [api, runSession]);

  const importDocument = useCallback(async (): Promise<AgentDocumentViewV1 | undefined> => {
    if (operation !== undefined) return undefined;
    const generation = ++operationGeneration.current;
    setOperation("importing");
    setErrorCode(undefined);
    try {
      const document = await api.importDocument();
      if (!mounted.current || generation !== operationGeneration.current) return undefined;
      setDocuments((current) => Object.freeze([
        ...current.filter(({ document_id: id }) => id !== document.document_id),
        document,
      ]));
      return document;
    } catch (error) {
      if (mounted.current && generation === operationGeneration.current) {
        const code = errorCodeOf(error);
        if (code !== "cancelled") setErrorCode(code);
      }
      return undefined;
    } finally {
      if (mounted.current && generation === operationGeneration.current) {
        setOperation(undefined);
      }
    }
  }, [api, operation]);

  const addDocument = useCallback((document: AgentDocumentViewV1): void => {
    if (!mounted.current) return;
    setDocuments((current) => Object.freeze([
      ...current.filter(({ document_id: id }) => id !== document.document_id),
      document,
    ]));
  }, []);

  const removeDocument = useCallback(async (documentId: string): Promise<boolean> => {
    if (operation !== undefined) return false;
    const generation = ++operationGeneration.current;
    setOperation("removing");
    setErrorCode(undefined);
    try {
      await api.removeDocument({ document_id: documentId });
      if (!mounted.current || generation !== operationGeneration.current) return false;
      setDocuments((current) => Object.freeze(
        current.filter(({ document_id: id }) => id !== documentId),
      ));
      return true;
    } catch (error) {
      if (mounted.current && generation === operationGeneration.current) {
        setErrorCode(errorCodeOf(error));
      }
      return false;
    } finally {
      if (mounted.current && generation === operationGeneration.current) {
        setOperation(undefined);
      }
    }
  }, [api, operation]);

  const active = useMemo(
    () => operation !== undefined || (session !== undefined && activeStatuses.has(session.status)),
    [operation, session],
  );

  return {
    active,
    activity,
    addDocument,
    availability,
    approveAndStart,
    cancel,
    documents,
    errorCode,
    importDocument,
    operation,
    plan,
    reject,
    removeDocument,
    session,
  };
}

function activitySessionId(activity: AgentActivitySnapshotViewV1): string {
  return activity.record_status === "available"
    ? activity.snapshot.agent_session_id
    : activity.agent_session_id;
}

function errorCodeOf(error: unknown): string {
  if (error !== null && typeof error === "object" && "code" in error) {
    const code = Reflect.get(error, "code");
    if (typeof code === "string" && code.length > 0 && code.length <= 64) return code;
  }
  return "unavailable";
}
