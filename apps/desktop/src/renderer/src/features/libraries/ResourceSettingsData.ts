import { knowledgeResourceBodySchema, memoryResourceBodySchema, skillResourceBodySchema, type KnowledgeResourceBody, type MemoryResourceBody, type SkillResourceBody } from "@onepix/library-management";
import { styleSourceBodySchema, type StyleSourceBody } from "@onepix/domain";
import { sameResourceScope, type ResourceCatalogCursor, type ResourceCatalogPage, type ResourceDescriptor, type ResourceIdentity, type ResourceRevisionRef, type ResourceScope } from "@onepix/domain";
import type { SettingsResourceAction, SettingsResourceRequest, SettingsResourceValue } from "@onepix/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { OnePixApi } from "../../../../preload/api.js";
import type { LibrarySurfaceProps } from "./LibraryWorkbench.js";
export interface ResourceSettingsProps extends LibrarySurfaceProps {
  readonly api: OnePixApi["taskResources"];
  readonly initialReference?: ResourceRevisionRef | undefined;
}
export type SettingsScopeFilter = "all" | "global" | `project:${string}`;
export type SettingsRow = {
  descriptor: ResourceDescriptor;
  subtype: "memory" | "collection" | "document" | "skill" | "style";
  collection?: ResourceRevisionRef | undefined;
};
export type SettingsRecord = {
  descriptor: ResourceDescriptor;
  skill_trials?:Extract<SettingsResourceValue,{kind:"get"}>["skill_trials"];
  skill_trial_issues?:readonly string[];
  body: MemoryResourceBody | KnowledgeResourceBody | SkillResourceBody | StyleSourceBody;
};
type SettingsCatalogPage = { scopeIndex: number; cursor?: ResourceCatalogCursor };
type SettingsCatalogFilters = Pick<Extract<SettingsResourceAction, {kind:"list"}>, "origin" | "updated_after" | "knowledge_subtype" | "knowledge_collection">;
type SettingsCatalogView = {
  api: OnePixApi["taskResources"];
  identity: string;
  records: SettingsRow[];
  next: SettingsCatalogPage | undefined;
  scopeIndex: number;
};
export const resourceIdentityKey = (ref: ResourceIdentity) => JSON.stringify([ref.kind, ref.scope, ref.id]);
export const settingsTarget = (scope: ResourceScope): SettingsResourceRequest["target"] => scope.kind === "project" ? {
  kind: "workspace",
  project_id: scope.project_id
} : {
  kind: "workspace"
};
export async function settingsCall(api: OnePixApi["taskResources"], scope: ResourceScope, action: SettingsResourceAction): Promise<SettingsResourceValue> {
  const response = await api.settings({
    target: settingsTarget(scope),
    action
  });
  if (response.kind === "error") throw Error(response.code);
  if (response.kind !== "settings") throw Error("recovery_required");
  return response.value;
}
export async function readSettingsBody(api: OnePixApi["taskResources"], ref: ResourceRevisionRef, check: () => void = () => {}) {
  const readRef = {
    ...ref,
    kind: ref.kind
  };
  let text = "",
    offset = 0;
  for (let count = 0; count < 64; count++) {
    const result = await settingsCall(api, ref.scope, {
      kind: "read",
      page: {
        ref: readRef,
        offset,
        limit: 65536
      }
    });
    check();
    if (result.kind !== "read" || result.page.offset !== offset || JSON.stringify(result.page.ref) !== JSON.stringify(ref)) throw Error("recovery_required");
    text += result.page.text;
    if (result.page.next_offset === undefined) {
      const body: unknown = JSON.parse(text);
      return ref.kind === "memory" ? memoryResourceBodySchema.parse(body) : ref.kind === "knowledge" ? knowledgeResourceBodySchema.parse(body) : ref.kind === "skill" ? skillResourceBodySchema.parse(body) : styleSourceBodySchema.parse(body);
    }
    if (result.page.next_offset <= offset) throw Error("cursor_invalid");
    offset = result.page.next_offset;
  }
  throw Error("recovery_required");
}
export function useSettingsResources(props: ResourceSettingsProps, kind: "knowledge" | "memory" | "skill" | "style", scopeFilter: SettingsScopeFilter, query: string, lifecycle: "live" | "trashed" | "all", filters: SettingsCatalogFilters = {}, styleType?: "layout" | "brand" | "art" | "camera" | "preset", catalogOnly = false) {
  const {
    api,
    utilityReady,
    projects
  } = props;
  const collectionScope = filters.knowledge_collection?.scope;
  const scopesKey = JSON.stringify(scopeFilter === "all" && collectionScope?.kind === "project" ? [collectionScope] : scopeFilter === "all" ? [{
    kind: "global"
  }, ...projects.map(project => ({
    kind: "project",
    project_id: project.project_id
  }))] : [scopeFilter === "global" ? {
    kind: "global"
  } : {
    kind: "project",
    project_id: scopeFilter.slice(8)
  }]);
  const scopes = useMemo<ResourceScope[]>(() => JSON.parse(scopesKey), [scopesKey]);
  const currentIdentity = `${scopesKey}:${kind}:${query}:${lifecycle}:${JSON.stringify(filters)}:${styleType ?? "all"}`;
  const [catalog, setCatalog] = useState<SettingsCatalogView>();
  const catalogRef = useRef(catalog);
  const currentCatalog = catalog?.api === api && catalog.identity === currentIdentity ? catalog : undefined;
  const records = currentCatalog?.records ?? [];
  const [loadingMore, setLoadingMore] = useState(false);
  const [continuationError, setContinuationError] = useState<{ message: string; source: "append" | "refresh" | "poll" }>();
  const appendRef = useRef<((next: SettingsCatalogPage) => void) | undefined>(undefined);
  const [detail, setDetail] = useState<SettingsRecord>();
  const [recoveredEffect, setRecoveredEffect] = useState<Extract<SettingsResourceValue, {kind:"effect_status"}>>();
  const [recoveryUnsafe, setRecoveryUnsafe] = useState<Record<string,string>>({});
  const recoveryUnsafeRef = useRef<Record<string,string>>({});
  const [selected, setSelected] = useState<string | undefined>(() => !catalogOnly && props.initialReference?.kind === kind ? resourceIdentityKey(props.initialReference) : undefined);
  const selectedRef=useRef(selected);selectedRef.current=selected;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [catalogError, setCatalogError] = useState<string>();
  const [refreshCount, setRefreshCount] = useState(0);
  const [pending, setPending] = useState<{
    scope: ResourceScope;
    action: SettingsResourceAction;
    running: boolean;
    effectOperationId?: string;
  }[]>([]);
  const [awaitingReceipt, setAwaitingReceipt] = useState<{
    ref: ResourceRevisionRef;
    stateRevision: number;
  }>();
  const [imports, setImports] = useState<ResourceScope[]>([]);
  const pendingScopes = useRef(new Map<string, ResourceScope>());
  const [submitting, setSubmitting] = useState(false);
  const readGeneration = useRef(0),
    contextEpoch = useRef(0),
    activeRequest = useRef<symbol | undefined>(undefined);
  const identityRef = useRef({
    api,
    currentIdentity
  });
  if (identityRef.current.api !== api || identityRef.current.currentIdentity !== currentIdentity) {
    contextEpoch.current++;
    identityRef.current = {
      api,
      currentIdentity
    };
  }
  const refresh = useCallback(() => {
    readGeneration.current++;
    setRefreshCount(value => value + 1);
  }, []);
  const updatePending = useCallback((scope: ResourceScope, operation: Extract<SettingsResourceValue, { kind: "pending" }>) => {
    const scopeKey = JSON.stringify(scope);
    if (operation.action || operation.import_pending) pendingScopes.current.set(scopeKey, scope);
    else pendingScopes.current.delete(scopeKey);
    setImports(previous => [...previous.filter(item => !sameResourceScope(item, scope)), ...(operation.import_pending ? [scope] : [])]);
    setPending(previous => [
      ...previous.filter(item => !sameResourceScope(item.scope, scope)),
      ...(operation.action ? [{
        scope,
        action: operation.action,
        running: operation.running,
        ...(operation.effect_operation_id ? { effectOperationId: operation.effect_operation_id } : {})
      }] : [])
    ]);
  }, []);
  const editorIdentity = useRef(identityRef.current);
  useEffect(() => {
    if (editorIdentity.current === identityRef.current) return;
    editorIdentity.current = identityRef.current;
    catalogRef.current = undefined;
    setCatalog(undefined);
    setDetail(undefined);
    setRecoveredEffect(undefined);
    setSelected(undefined);
    setPending([]);
    setImports([]);
    pendingScopes.current.clear();
    setAwaitingReceipt(undefined);
    setError(undefined);
    setCatalogError(undefined);
    activeRequest.current = undefined;
    setSubmitting(false);
  }, [api, currentIdentity]);
  useEffect(() => {
    const generation = ++readGeneration.current;
    const epoch = contextEpoch.current;
    let stopped = false;
    let polling = false;
    let busy = false;
    const current = () => !stopped && generation === readGeneration.current && epoch === contextEpoch.current;
    const check = () => {
      if (!current()) throw Error("stale_settings_request");
    };
    setContinuationError(undefined);
    setLoadingMore(false);
    if (!utilityReady) {
      setLoading(false);
      return;
    }
    const firstPage: SettingsCatalogPage = { scopeIndex: 0 };
    const existing = catalogRef.current?.api === api && catalogRef.current.identity === currentIdentity ? catalogRef.current : undefined;
    let view = existing;
    let revision: number | undefined;
    let systemDigest: string | undefined;
    let scopeIndex = existing?.scopeIndex ?? 0;
    let cursorRejected = false;
    const action = {
      kind: "list",
      resource_kind: kind,
      query,
      lifecycle,
      ...filters,
      ...(styleType ? { style_type: styleType } : {})
    } as const;

    const readBatch = async (start: SettingsCatalogPage) => {
      let location: SettingsCatalogPage | undefined = start;
      while (location) {
        const requestedScope: ResourceScope = scopes[location.scopeIndex]!;
        const cursor: ResourceCatalogCursor | undefined = location.cursor;
        const value: SettingsResourceValue = await settingsCall(api, requestedScope, { ...action, ...(cursor ? { cursor } : {}) }).catch(failure => {
          cursorRejected = Boolean(cursor) && /cursor_(invalid|expired)/u.test(String(failure));
          throw failure;
        });
        check();
        if (value.kind !== "list" || value.page.items.length > 32) throw Error("recovery_required");
        const page: ResourceCatalogPage = value.page;
        const continuation: ResourceCatalogCursor | undefined = page.next_cursor;
        if (!sameResourceScope(page.scope, requestedScope) || page.offset !== (cursor?.offset ?? 0)) throw Error("cursor_invalid");
        if (continuation && (
          !sameResourceScope(continuation.scope, requestedScope) ||
          continuation.offset !== page.offset + page.items.length ||
          page.items.length === 0 ||
          continuation.query_digest !== page.query_digest ||
          continuation.system_inventory_digest !== page.system_inventory_digest ||
          continuation.catalog_revision !== page.catalog_revision
        )) throw Error("cursor_invalid");
        revision ??= page.catalog_revision;
        systemDigest ??= page.system_inventory_digest;
        const next: SettingsCatalogPage | undefined = continuation ? { scopeIndex: location.scopeIndex, cursor: continuation } :
          location.scopeIndex + 1 < scopes.length ? { scopeIndex: location.scopeIndex + 1 } : undefined;
        const visible = page.items.filter(item => sameResourceScope(item.ref.scope, requestedScope));
        if (kind === "style") {
          visible.sort((a, b) => Number(b.applicability.tags.includes("recommended")) - Number(a.applicability.tags.includes("recommended")));
        }
        if (visible.length) {
          const rows: SettingsRow[] = [];
          for (const descriptor of visible) {
            if (kind !== "knowledge" || filters.knowledge_subtype) {
              rows.push({ descriptor, subtype: kind === "knowledge" ? filters.knowledge_subtype! : kind });
              continue;
            }
            const header = await settingsCall(api, requestedScope, {
              kind: "get",
              identity: { kind: "knowledge", id: descriptor.ref.id, scope: descriptor.ref.scope }
            });
            check();
            if (header.kind !== "get" || !header.body_summary || !header.descriptor) throw Error("recovery_required");
            if (header.descriptor.ref.digest !== descriptor.ref.digest) throw Error("revision_conflict");
            rows.push({ descriptor, ...header.body_summary });
          }
          return { rows, next, scopeIndex: location.scopeIndex };
        }
        location = next;
      }
      return { rows: [], next: undefined, scopeIndex: undefined };
    };
    const readSnapshot = async (minimum: number) => {
      const rows = new Map<string, SettingsRow>();
      let next: SettingsCatalogPage | undefined = firstPage;
      let lastScopeIndex = 0;
      revision = undefined;
      systemDigest = undefined;
      do {
        const batch = await readBatch(next);
        for (const row of batch.rows) rows.set(resourceIdentityKey(row.descriptor.ref), row);
        lastScopeIndex = batch.scopeIndex ?? lastScopeIndex;
        next = batch.next;
      } while (next && rows.size < minimum);
      return { api, identity: currentIdentity, records: [...rows.values()], next, scopeIndex: lastScopeIndex };
    };
    const readPending = async (scope: ResourceScope) => {
      if (catalogOnly) return;
      const operation = await settingsCall(api, scope, { kind: "pending" });
      check();
      if (operation.kind !== "pending") throw Error("recovery_required");
      updatePending(scope, operation);
    };
    const publish = (nextView: SettingsCatalogView) => {
      check();
      view = nextView;
      scopeIndex = nextView.scopeIndex;
      catalogRef.current = nextView;
      setCatalog(nextView);
      setCatalogError(undefined);
      setContinuationError(undefined);
      const first = nextView.records[0];
      if (!catalogOnly && first) setSelected(previous => previous ?? resourceIdentityKey(first.descriptor.ref));
    };
    const load = async (append: boolean) => {
      if (busy || !current()) return;
      busy = true;
      const retained = view?.records.length ?? 0;
      const initial = !append && retained === 0;
      setLoading(initial);
      setLoadingMore(!initial);
      setContinuationError(undefined);
      try {
        let nextView: SettingsCatalogView;
        if (append && view?.next) {
          cursorRejected = false;
          try {
            const batch = await readBatch(view.next);
            const records = new Map(view.records.map(row => [resourceIdentityKey(row.descriptor.ref), row]));
            for (const row of batch.rows) {
              const id = resourceIdentityKey(row.descriptor.ref);
              if (!records.has(id)) records.set(id, row);
            }
            nextView = {
              ...view,
              records: [...records.values()],
              next: batch.next,
              scopeIndex: batch.scopeIndex ?? view.scopeIndex
            };
          } catch (failure) {
            check();
            if (!cursorRejected) throw failure;
            // A cursor binds to the whole catalog snapshot. Replay from the start to
            // keep the visible extent without skipping shifted or newly inserted rows.
            nextView = await readSnapshot(retained + 1);
          }
        } else {
          nextView = await readSnapshot(retained);
        }
        if (!append || nextView.scopeIndex !== scopeIndex) await readPending(scopes[nextView.scopeIndex]!);
        publish(nextView);
      } catch (failure) {
        if (!current()) return;
        if (initial) setCatalogError(String(failure));
        else setContinuationError({ message: String(failure), source: append ? "append" : "refresh" });
      } finally {
        if (current()) {
          busy = false;
          setLoading(false);
          setLoadingMore(false);
        }
      }
    };
    appendRef.current = next => {
      if (view?.next === next && !activeRequest.current) void load(true);
    };
    void load(false);
    const timer = setInterval(() => {
      if (polling || busy || revision === undefined || !current()) return;
      polling = true;
      const scope = scopes[scopeIndex]!;
      void settingsCall(api, scope, { kind: "changes", after_revision: revision }).then(async value => {
        check();
        if (value.kind !== "changes") throw Error("recovery_required");
        if (value.page.catalog_revision > revision! || value.page.system_inventory_digest !== systemDigest) {
          refresh();
          return;
        }
        const pending = new Map(pendingScopes.current);
        pending.set(JSON.stringify(scope), scope);
        await Promise.all([...pending.values()].map(readPending));
        if (current()) setContinuationError(previous => previous?.source === "poll" ? undefined : previous);
      }).catch(failure => {
        if (!current()) return;
        setContinuationError(previous => previous ?? { message: String(failure), source: "poll" });
      }).finally(() => {
        polling = false;
      });
    }, 2000);
    return () => {
      stopped = true;
      appendRef.current = undefined;
      clearInterval(timer);
    };
  }, [api, currentIdentity, utilityReady, refreshCount, scopes, kind, query, lifecycle, catalogOnly, refresh, updatePending]);
  const [detailRefresh, setDetailRefresh] = useState(0);
  const catalogScope = scopes[currentCatalog?.scopeIndex ?? 0];
  useEffect(() => {
    if (!selected || !utilityReady) return;
    const [, selectedScope] = JSON.parse(selected) as [string, ResourceScope];
    if (catalogScope && sameResourceScope(selectedScope, catalogScope)) return;
    let stopped = false,
      busy = false,
      after = 0,
      observed = 0;
    let observedSystemDigest: string | undefined;
    let cursor: Extract<SettingsResourceAction, {
      kind: "changes";
    }>["cursor"];
    const epoch = contextEpoch.current;
    const poll = async () => {
      if (stopped || busy) return;
      busy = true;
      try {
        const result = await settingsCall(api, selectedScope, {
          kind: "changes",
          after_revision: after,
          ...(cursor ? {
            cursor
          } : {})
        });
        if (stopped || epoch !== contextEpoch.current) return;
        if (result.kind !== "changes") throw Error("recovery_required");
        if (result.page.catalog_revision > observed || (observedSystemDigest !== undefined && result.page.system_inventory_digest !== observedSystemDigest)) {
          observed = result.page.catalog_revision;
          setDetailRefresh(value => value + 1);
        }
        observedSystemDigest = result.page.system_inventory_digest;
        after = result.page.through_revision;
        cursor = result.page.next_cursor;
      } catch (failure) {
        if (stopped || epoch !== contextEpoch.current) return;
        setError(String(failure));
        if (/cursor_(invalid|expired)/u.test(String(failure))) {
          after = 0;
          cursor = undefined;
          observed = 0;
          setDetailRefresh(value => value + 1);
        }
      } finally {
        busy = false;
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 2000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [api, selected, utilityReady, catalogScope]);
  const chosen = records.find(row => resourceIdentityKey(row.descriptor.ref) === selected);
  const updateRecoveryUnsafe=(identity:string,reason?:string)=>{
    const next={...recoveryUnsafeRef.current};
    if(reason)next[identity]=reason;else delete next[identity];
    recoveryUnsafeRef.current=next;
    setRecoveryUnsafe(next);
  };
  useEffect(() => {
    let cancelled = false;
    const epoch = contextEpoch.current;
    if (!selected) {
      setDetail(undefined);
      setRecoveredEffect(undefined);
      return;
    }
    setDetail(previous => previous && resourceIdentityKey(previous.descriptor.ref) === selected ? previous : undefined);
    const check = () => {
      if (cancelled || epoch !== contextEpoch.current || selectedRef.current!==selected) throw Error("stale_settings_request");
    };
    let readableCandidate: SettingsRecord | undefined;
    void (async () => {
      // Selection is independent of the current catalog page; refresh its actual head even after cursor recovery.
      const [resourceKind, scope, id] = JSON.parse(selected) as ["memory" | "knowledge" | "skill" | "style", ResourceScope, string];
      const header = await settingsCall(api, scope, {
        kind: "get",
        identity: {
          kind: resourceKind,
          scope,
          id
        }
      });
      check();
      if (header.kind !== "get") throw Error("recovery_required");
      if (!header.descriptor) {
        setDetail(undefined);
        setSelected(undefined);
        return;
      }
      const descriptor = header.descriptor,
        body = await readSettingsBody(api, descriptor.ref, check);
      check();
      readableCandidate={descriptor,body,...(header.skill_trials?{skill_trials:header.skill_trials}:{}),...(header.skill_trial_issues?{skill_trial_issues:header.skill_trial_issues}:{})};
      if (resourceKind === "skill" || resourceKind === "style") {
        const effect = await settingsCall(api,scope,{kind:"effect_for_resource",identity:{kind:resourceKind,scope,id}});
        check();
        if (effect.kind !== "effect_status" && effect.kind !== "effect_absent") throw Error("recovery_required");
        setRecoveredEffect(effect.kind === "effect_status" ? effect : undefined);
        updateRecoveryUnsafe(selected);
        setError(undefined);
      }
      setDetail(readableCandidate);
      setAwaitingReceipt(previous => previous && resourceIdentityKey(previous.ref) === resourceIdentityKey(descriptor.ref) && (descriptor.ref.revision > previous.ref.revision || descriptor.ref.digest === previous.ref.digest && descriptor.state_revision >= previous.stateRevision) ? undefined : previous);
    })().catch(failure => {
      if (!cancelled && epoch === contextEpoch.current && selectedRef.current===selected) {
        if(readableCandidate){
          setDetail(readableCandidate);
          setRecoveredEffect(undefined);
          updateRecoveryUnsafe(selected,String(failure));
        }else setError(String(failure));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [api, selected, chosen, refreshCount, detailRefresh]);
  const mutate = async (scope: ResourceScope, action: SettingsResourceAction): Promise<boolean> => {
    const unsafe=recoveryUnsafeRef.current;
    const target="identity" in action?action.identity:"source" in action?action.source:"id" in action?{kind,scope,id:action.id}:undefined;
    if(selected&&unsafe[selected]||target&&unsafe[resourceIdentityKey(target)])return false;
    if (activeRequest.current) return false;
    const token = Symbol("settings-mutation"),
      epoch = contextEpoch.current;
    activeRequest.current = token;
    setSubmitting(true);
    setError(undefined);
    try {
      const value = await settingsCall(api, scope, action);
      if (epoch !== contextEpoch.current) return false;
      if(value.kind === "system_preparation"||value.kind==="style_preview_preparation"){if(value.state!=="ready")throw Error(value.issues.join("; ")||"recovery_required");refresh();return true;}
      if (value.kind !== "mutation" || value.outcome.settlement === "pending") throw Error("recovery_required");
      const receipt = value.outcome.completion_receipt ?? value.outcome.receipt;
      if (receipt.resource_ref) {
        setSelected(resourceIdentityKey(receipt.resource_ref));
        setAwaitingReceipt({
          ref: receipt.resource_ref,
          stateRevision: receipt.state_revision!
        });
      }
      refresh();
      return true;
    } catch (failure) {
      if (epoch !== contextEpoch.current) return false;
      setError(String(failure));
      try {
        const value = await settingsCall(api, scope, {
          kind: "pending"
        });
        if (epoch === contextEpoch.current && value.kind === "pending") updatePending(scope, value);
      } catch {/* Draft and original failure remain visible. */}
      return false;
    } finally {
      if (activeRequest.current === token) {
        activeRequest.current = undefined;
        setSubmitting(false);
      }
    }
  };
  const next = currentCatalog?.next;
  const append = useCallback(() => {
    if (next) appendRef.current?.(next);
  }, [next]);
  const retryRefresh = continuationError !== undefined && continuationError.source !== "append";
  return {
    records,
    detail,
    recoveredEffect,
    recoveryUnsafe: selected ? recoveryUnsafe[selected] : undefined,
    selected,
    select: setSelected,
    loading,
    error: selected && recoveryUnsafe[selected] ? recoveryUnsafe[selected] : error ?? catalogError,
    setError,
    refresh,
    pending,
    imports,
    submitting,
    settling: awaitingReceipt !== undefined,
    mutate,
    identity: currentIdentity,
    loadMore: utilityReady ? retryRefresh ? refresh : next ? append : undefined : undefined,
    loadingMore,
    loadMoreError: continuationError?.message,
    restart: refresh
  };
}
