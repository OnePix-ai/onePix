import type {
  AgentActivitySnapshotViewV1,
  AgentActivityStatusEventV1,
  AgentAvailabilityV1,
  AgentCurrentSessionValueV1,
  AgentCurrentSessionRequestV1,
  AgentDocumentViewV1,
  AgentPlanRequestIpcV1,
  AgentSessionViewV1,
  AgentStatusEventV1,
} from "@onepix/contracts/agent";
import { canonicalCreationValue } from "@onepix/application/canonical-creation-value";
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
  readonly availableDocuments: readonly AgentDocumentViewV1[];
  readonly errorCode: string | undefined;
  readonly operation: AgentOperation | undefined;
  readonly session: AgentSessionViewV1 | undefined;
  refreshAvailability(): Promise<void>;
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
  readonly availabilityRevision?: number;
  readonly planning?: NonNullable<AgentCurrentSessionRequestV1["planning"]>;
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
  const availabilityRevision = options.availabilityRevision ?? 0;
  const planningKey = canonicalCreationValue(options.planning ?? null);
  const planning = useMemo(() => options.planning, [planningKey]);
  const planningKeyRef = useRef(planningKey);
  planningKeyRef.current = planningKey;
  const scopeKey = canonicalCreationValue(planning ? {
    ...planning,
    workspace: (({ display_title: _title, ...scope }) => scope)(planning.workspace),
  } : null);
  const previousScopeKey = useRef(scopeKey);
  const hostRecovery = useRef<AgentCurrentSessionValueV1["planning_recovery"]>(undefined);
  const [hostOwnerIdentity, setHostOwnerIdentity] = useState<string>();
  const restoredSelection = useRef<string | undefined>(undefined);
  const pendingImport = useRef<string | undefined>(undefined);
  const pendingPlan = useRef<{ operation_id: string; input: string } | undefined>(undefined);
  const [availableDocuments, setAvailableDocuments] = useState<readonly AgentDocumentViewV1[]>([]);
  const readCurrent = useCallback(async (stillCurrent?: () => boolean) => {
    const current = await api.current(planning ? { planning } : undefined);
    if (!mounted.current || planningKeyRef.current !== planningKey || stillCurrent?.() === false) {
      throw Error("planning_scope_changed");
    }
    hostRecovery.current = current.planning_recovery;
    setHostOwnerIdentity(current.planning_recovery?.owner.owner_id);
    const originalImport = current.planning_recovery?.imports.find(item => item.operation_id === pendingImport.current);
    if (originalImport?.status === "cancelled" || originalImport?.status === "committed" || originalImport?.status === "failed") {
      pendingImport.current = undefined;
    }
    const originalPlan = current.planning_states?.find(item => item.plan_operation_id === pendingPlan.current?.operation_id);
    if (originalPlan?.status === "available" && !["idle", "assembling", "planning", "interrupted"].includes(originalPlan.session.status)) pendingPlan.current = undefined;
    const available = current.planning_recovery?.imports.flatMap(item => item.status === "committed" && item.document ? [item.document] : []) ?? [];
    if (mounted.current) {
      setAvailableDocuments(available);
      const latest = current.planning_recovery?.plans.at(-1);
      if (latest?.status === "admitted") {
        const key = `${latest.selection.owner_id}:${latest.selection.selection_digest}`;
        if (restoredSelection.current !== key) {
          restoredSelection.current = key;
          setDocuments(available.filter(document => latest.selection.receipts.some(receipt =>
            receipt.operation_id === document.attachment?.operation_id && receipt.receipt_digest === document.attachment.receipt_digest)));
        }
      }
    }
    return current;
  }, [api, planning, planningKey]);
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
    if (previousScopeKey.current === scopeKey) return;
    previousScopeKey.current = scopeKey;
    hostRecovery.current = undefined;
    restoredSelection.current = undefined;
    pendingImport.current = undefined;
    pendingPlan.current = undefined;
    sessionRef.current = undefined;
    sequence.current = undefined;
    claimSessionGeneration.current = undefined;
    recoveryScope.baselineInitialized = false;
    recoveryScope.ignoredSessionId = undefined;
    recoveryScope.ownedSessionId = undefined;
    setHostOwnerIdentity(undefined);
    setDocuments([]);
    setAvailableDocuments([]);
    setActivity(undefined);
    setSession(undefined);
  }, [scopeKey, recoveryScope]);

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
        if (planning) {
          const generation = operationGeneration.current;
          void readCurrent(() => generation === operationGeneration.current).then(current => {
            if (!mounted.current || generation !== operationGeneration.current) return;
            setAvailability(current.availability);
            commitSession(current.session ?? undefined);
            acceptActivitySnapshot(current.activity);
          }).catch(() => undefined);
          return;
        }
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
    void readCurrent(() => generation === operationGeneration.current).then(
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
    availabilityRevision,
    readCurrent,
    commitSession,
    recoverExistingSession,
    recoveryScope,
    utilityReady,
  ]);

  const awaitingApproval = operation === undefined && session?.status === "awaiting_approval";
  useEffect(() => {
    const planningNow = operation === "planning";
    if (!utilityReady || (!planningNow && !awaitingApproval)) return;
    // Status events arrive immediately. Poll only as a fallback. The server
    // reads attachment leases on current(), so each wait starts *after* the
    // previous read settles, even across planning -> awaiting approval.
    const generation = operationGeneration.current;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = 300;
    const stillCurrent = () => !disposed && generation === operationGeneration.current;
    async function poll() {
      if (!stillCurrent()) return;
      try {
        const current = await readCurrent(stillCurrent);
        if (!stillCurrent()) return;
        if (awaitingApproval) setAvailability(current.availability);
        if (planningNow || current.session !== null) {
          commitSession(current.session ?? undefined);
          acceptActivitySnapshot(current.activity);
        }
      } catch {
        // A transient read error leaves the last published state intact.
      } finally {
        if (stillCurrent()) {
          if (planningNow) delay = Math.min(3000, delay * 2);
          timer = setTimeout(() => void poll(), delay);
        }
      }
    }
    if (planningNow) timer = setTimeout(() => void poll(), delay);
    else void poll();
    return () => {
      disposed = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [acceptActivitySnapshot, readCurrent, commitSession, operation, awaitingApproval, utilityReady]);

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
          const current = await readCurrent();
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
  }, [acceptActivitySnapshot, readCurrent, commitSession, operation, recoveryScope]);

  const plan = useCallback(async (request: AgentPlanRequestIpcV1) => {
    if (!planning || operation !== undefined) return undefined;
    const current = await readCurrent();
    const owner = current.planning_recovery?.owner;
    if (!owner) { setErrorCode("operation_unknown"); return undefined; }
    const receipts = documents.flatMap(document => document.attachment ? [{
      operation_id: document.attachment.operation_id, receipt_digest: document.attachment.receipt_digest,
    }] : []);
    if (receipts.length !== documents.length) { setErrorCode("document_invalid"); return undefined; }
    const submitted = { request: request.request, workspace: request.workspace,
      ...(request.task_session_id ? { task_session_id: request.task_session_id } : {}) };
    const input = canonicalCreationValue({ ...submitted, receipts });
    const originalUnknown = current.planning_recovery?.plans.some(item => {
      if (item.status !== "admitted" || item.selection.host_request.kind !== "agent_plan") return false;
      const original = item.selection.host_request;
      const state = current.planning_states?.find(candidate => candidate.plan_operation_id === item.plan_operation_id);
      const unfinished = !state || state.status === "unknown" || ["idle", "assembling", "planning", "interrupted"].includes(state.session.status);
      return unfinished && canonicalCreationValue({ request: original.request, workspace: original.workspace,
        ...(original.task_session_id ? { task_session_id: original.task_session_id } : {}), receipts: item.selection.receipts }) === input;
    });
    if (originalUnknown || pendingPlan.current?.input === input) {
      setErrorCode("operation_unknown");
      return undefined;
    }
    const operationId = `planning_plan_${crypto.randomUUID().replaceAll("-", "")}`;
    pendingPlan.current = { operation_id: operationId, input };
    return runSession("planning", () => api.plan({ ...submitted, planning: { owner, plan_operation_id: operationId, receipts } }));
  }, [api, documents, operation, planning, readCurrent, runSession]);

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
      const current = await readCurrent();
      const owner = current.planning_recovery?.owner;
      if (!planning || !owner || pendingImport.current || current.planning_recovery?.imports.some(item => item.status === "pending" || item.status === "unknown")) {
        setErrorCode("operation_unknown");
        return undefined;
      }
      const operationId = `planning_import_${crypto.randomUUID().replaceAll("-", "")}`;
      pendingImport.current = operationId;
      const document = await api.importDocument({ ...planning, owner, operation_id: operationId });
      pendingImport.current = undefined;
      if (!mounted.current || generation !== operationGeneration.current) return undefined;
      setDocuments((current) => Object.freeze([
        ...current.filter(({ document_id: id }) => id !== document.document_id),
        document,
      ]));
      return document;
    } catch (error) {
      if (mounted.current && generation === operationGeneration.current) {
        const code = errorCodeOf(error);
        if (code === "cancelled") pendingImport.current = undefined;
        else setErrorCode(code);
      }
      return undefined;
    } finally {
      if (mounted.current && generation === operationGeneration.current) {
        setOperation(undefined);
      }
    }
  }, [api, operation, planning, readCurrent]);

  const addDocument = useCallback((document: AgentDocumentViewV1): void => {
    if (!mounted.current) return;
    const owner = hostRecovery.current?.owner;
    if (!owner || !document.attachment || canonicalCreationValue(owner) !== canonicalCreationValue(document.attachment.owner)) {
      setErrorCode("document_invalid");
      return;
    }
    setDocuments((current) => Object.freeze([
      ...current.filter(({ document_id: id }) => id !== document.document_id),
      document,
    ]));
  }, [hostOwnerIdentity]);

  const removeDocument = useCallback(async (documentId: string): Promise<boolean> => {
    if (operation !== undefined || !mounted.current) return false;
    setDocuments(current => Object.freeze(current.filter(document => document.document_id !== documentId)));
    return true;
  }, [operation]);

  const refreshAvailability = useCallback(async () => {
    const current = await readCurrent();
    if (mounted.current) setAvailability(current.availability);
  }, [readCurrent]);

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
    availableDocuments,
    operation,
    plan,
    reject,
    removeDocument,
    refreshAvailability,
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
