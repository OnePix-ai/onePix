import { knowledgeResourceBodySchema, memoryResourceBodySchema, skillResourceBodySchema, type KnowledgeResourceBody, type MemoryResourceBody, type SkillResourceBody } from "@onepix/library-management";
import { styleSourceBodySchema, type StyleSourceBody } from "@onepix/domain";
import type { ResourceCatalogCursor, ResourceDescriptor, ResourceIdentity, ResourceRevisionRef, ResourceScope } from "@onepix/domain";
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
type SettingsPagination = { api: OnePixApi["taskResources"]; identity: string; pages: SettingsCatalogPage[]; index: number };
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
  const firstPage = useMemo<SettingsCatalogPage>(() => ({ scopeIndex: 0 }), [currentIdentity]);
  const [records, setRecords] = useState<SettingsRow[]>([]);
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
  const [pagination, setPagination] = useState<SettingsPagination>(() => ({ api, identity: currentIdentity, pages: [firstPage], index: 0 }));
  // Resolve changed filters to page one during render, before any request can reuse an old cursor.
  const currentPagination = pagination.api === api && pagination.identity === currentIdentity ? pagination : { api, identity: currentIdentity, pages: [firstPage], index: 0 };
  const page = currentPagination.pages[currentPagination.index]!;
  const [nextPage, setNextPage] = useState<{ api: OnePixApi["taskResources"]; identity: string; from: SettingsCatalogPage; page: SettingsCatalogPage }>();
  const catalogBusy = useRef(false);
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
  const resetScopePage = useCallback(() => {
    setNextPage(undefined);
    setPagination(current => {
      if (current.api !== api || current.identity !== currentIdentity) return { api, identity: currentIdentity, pages: [firstPage], index: 0 };
      const scopeIndex = current.pages[current.index]!.scopeIndex;
      const earlierScopes = current.pages.slice(0, current.index + 1).filter(location => location.scopeIndex < scopeIndex);
      return { api, identity: currentIdentity, pages: [...earlierScopes, { scopeIndex }], index: earlierScopes.length };
    });
  }, [api, currentIdentity, firstPage]);
  const refresh = useCallback(() => {
    if (filters.knowledge_subtype !== "collection") resetScopePage();
    setRefreshCount(value => value + 1);
  }, [resetScopePage, filters.knowledge_subtype]);
  const initialMount = useRef(true);
  useEffect(() => {
    if (initialMount.current) {
      initialMount.current = false;
      return;
    }
    setRecords([]);
    setDetail(undefined);
    setRecoveredEffect(undefined);
    setSelected(undefined);
    setPagination({ api, identity: currentIdentity, pages: [firstPage], index: 0 });
    setNextPage(undefined);
    setPending([]);
    setImports([]);
    setAwaitingReceipt(undefined);
    setError(undefined);
    setCatalogError(undefined);
    activeRequest.current = undefined;
    setSubmitting(false);
  }, [api, currentIdentity, firstPage]);
  useEffect(() => {
    const generation = ++readGeneration.current,
      epoch = contextEpoch.current;
    let stopped = false,
      polling = false;
    const check = () => {
      if (stopped || generation !== readGeneration.current || epoch !== contextEpoch.current) throw Error("stale_settings_request");
    };
    if (!utilityReady) {
      catalogBusy.current = false;
      setLoading(false);
      return;
    }
    catalogBusy.current = true;
    setNextPage(undefined);
    setLoading(true);
    const scope = scopes[page.scopeIndex];
    if (!scope) {
      catalogBusy.current = false;
      setLoading(false);
      return;
    }
    let revision: number | undefined;
    let systemDigest: string | undefined;
    let readingPage = page;
    const readPage = async (location: SettingsCatalogPage) => {
      readingPage = location;
      const requestedScope = scopes[location.scopeIndex]!;
      const action = {
        kind: "list",
        resource_kind: kind,
        query,
        lifecycle,
        ...filters,
        ...(styleType ? { style_type: styleType } : {})
      } as const;
      let value: SettingsResourceValue;
      try {
        value = await settingsCall(api, requestedScope, { ...action, ...(location.cursor ? { cursor: location.cursor } : {}) });
      } catch (failure) {
        if (filters.knowledge_subtype !== "collection" || !location.cursor || !/cursor_invalid/u.test(String(failure))) throw failure;
        // A document mutation also advances the shared catalog revision. Rebase the
        // collection offset onto the new snapshot instead of discarding navigation.
        const first = await settingsCall(api, requestedScope, action);
        check();
        if (first.kind !== "list" || location.cursor.offset >= first.page.total_count) throw failure;
        value = await settingsCall(api, requestedScope, { ...action, cursor: { ...location.cursor, query_digest: first.page.query_digest, system_inventory_digest: first.page.system_inventory_digest, catalog_revision: first.page.catalog_revision } });
      }
      check();
      if (value.kind !== "list") throw Error("recovery_required");
      const continuation = value.page.next_cursor;
      if (continuation && (
        JSON.stringify(continuation.scope) !== JSON.stringify(requestedScope) ||
        continuation.offset <= value.page.offset ||
        continuation.query_digest !== value.page.query_digest ||
        continuation.system_inventory_digest !== value.page.system_inventory_digest ||
        continuation.catalog_revision !== value.page.catalog_revision
      )) throw Error("cursor_invalid");
      if (value.page.items.length > 32) throw Error("recovery_required");
      if (location === page) {
        revision = value.page.catalog_revision;
        systemDigest = value.page.system_inventory_digest;
      }
      return { location, catalog: value.page, visible: value.page.items.filter(item => JSON.stringify(item.ref.scope) === JSON.stringify(requestedScope)) };
    };
    const findVisiblePage = async (start: SettingsCatalogPage): Promise<Awaited<ReturnType<typeof readPage>> | undefined> => {
      let location: SettingsCatalogPage | undefined = start;
      while (location && location.scopeIndex < scopes.length) {
        const result = await readPage(location);
        if (result.visible.length) return result;
        location = result.catalog.next_cursor ? { scopeIndex: location.scopeIndex, cursor: result.catalog.next_cursor } : { scopeIndex: location.scopeIndex + 1 };
      }
      return undefined;
    };
    const load = async () => {
      const resolved = await findVisiblePage(page);
      if (!resolved && currentPagination.index > 0) {
        // A scope found by the previous probe may have been emptied before navigation.
        setCatalogError(undefined);
        setPagination(current => current.api === api && current.identity === currentIdentity && current.pages[current.index] === page ? {
          ...current, pages: current.pages.slice(0, current.index), index: current.index - 1
        } : current);
        return;
      }
      if (resolved && resolved.location !== page) {
        setPagination(current => {
          if (current.api !== api || current.identity !== currentIdentity) return { api, identity: currentIdentity, pages: [resolved.location], index: 0 };
          if (current.pages[current.index] !== page) return current;
          return { ...current, pages: [...current.pages.slice(0, current.index), resolved.location], index: current.index };
        });
        return;
      }
      const continuation = resolved?.catalog.next_cursor;
      const visible = resolved?.visible ?? [];
      const rows: SettingsRow[] = [];
      for (const descriptor of visible) {
        if (kind !== "knowledge" || filters.knowledge_subtype) {
          rows.push({
            descriptor,
            subtype: kind === "knowledge" ? filters.knowledge_subtype! : kind
          });
          continue;
        }
        const header = await settingsCall(api, scope, {
          kind: "get",
          identity: {
            kind: "knowledge",
            id: descriptor.ref.id,
            scope: descriptor.ref.scope
          }
        });
        check();
        if (header.kind !== "get" || !header.body_summary || !header.descriptor) throw Error("recovery_required");
        if (header.descriptor.ref.digest !== descriptor.ref.digest) throw Error("revision_conflict");
        rows.push({
          descriptor,
          ...header.body_summary
        });
      }
      // Global pages contain only their own resources, so their continuation stays lazy.
      // Project catalogs may contain inherited globals; probe those pages before offering Next.
      const candidate = continuation ? { scopeIndex: page.scopeIndex, cursor: continuation } : { scopeIndex: page.scopeIndex + 1 };
      const followingPage = resolved ? continuation && scope.kind === "global" ? candidate : (await findVisiblePage(candidate))?.location : undefined;
      const operation = await settingsCall(api, scope, {
        kind: "pending"
      });
      check();
      setImports(operation.kind === "pending" && operation.import_pending ? [scope] : []);
      setPending(operation.kind === "pending" && operation.action ? [{
        scope,
        action: operation.action,
        running: operation.running,
        ...(operation.effect_operation_id ? { effectOperationId: operation.effect_operation_id } : {})
      }] : []);
      setCatalogError(undefined);
      setRecords(rows);
      setNextPage(followingPage ? { api, identity: currentIdentity, from: page, page: followingPage } : undefined);
      if (!catalogOnly) setSelected(previous => previous ?? (rows[0] ? resourceIdentityKey(rows[0].descriptor.ref) : undefined));
    };
    void load().catch(failure => {
      if (!stopped && generation === readGeneration.current && epoch === contextEpoch.current) {
        setCatalogError(String(failure));
        if (page.cursor && readingPage === page && /cursor_(invalid|expired)/u.test(String(failure))) resetScopePage();
      }
    }).finally(() => {
      if (!stopped && generation === readGeneration.current && epoch === contextEpoch.current) {
        catalogBusy.current = false;
        setLoading(false);
      }
    });
    const timer = setInterval(() => {
      if (polling || revision === undefined || stopped) return;
      polling = true;
      void settingsCall(api, scope, {
        kind: "changes",
        after_revision: revision
      }).then(value => {
        check();
        if (value.kind !== "changes") throw Error("recovery_required");
        if (value.page.catalog_revision > revision! || value.page.system_inventory_digest !== systemDigest) {
          refresh();
        }
      }).then(async () => {
        const value = await settingsCall(api, scope, {
          kind: "pending"
        });
        check();
        setImports(value.kind === "pending" && value.import_pending ? [scope] : []);
        setPending(value.kind === "pending" && value.action ? [{
          scope,
          action: value.action,
          running: value.running,
          ...(value.effect_operation_id ? { effectOperationId: value.effect_operation_id } : {})
        }] : []);
      }).catch(failure => {
        if (!stopped && epoch === contextEpoch.current) {
          setCatalogError(String(failure));
          if (/cursor_(invalid|expired)/u.test(String(failure))) resetScopePage();
        }
      }).finally(() => {
        polling = false;
      });
    }, 2000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [api, currentIdentity, utilityReady, refreshCount, scopes, kind, query, lifecycle, page, refresh, resetScopePage]);
  const [detailRefresh, setDetailRefresh] = useState(0);
  useEffect(() => {
    if (!selected || !utilityReady) return;
    const [, selectedScope] = JSON.parse(selected) as [string, ResourceScope];
    if (JSON.stringify(selectedScope) === JSON.stringify(scopes[page.scopeIndex])) return;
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
  }, [api, selected, utilityReady, scopes, page.scopeIndex]);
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
        if (epoch === contextEpoch.current && value.kind === "pending" && value.action) setPending([{
          scope,
          action: value.action,
          running: value.running,
          ...(value.effect_operation_id ? { effectOperationId: value.effect_operation_id } : {})
        }]);
      } catch {/* Draft and original failure remain visible. */}
      return false;
    } finally {
      if (activeRequest.current === token) {
        activeRequest.current = undefined;
        setSubmitting(false);
      }
    }
  };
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
    pageNumber: currentPagination.index + 1,
    previous: currentPagination.index > 0 ? () => {
      if (catalogBusy.current || submitting || awaitingReceipt) return;
      catalogBusy.current = true;
      setLoading(true);
      setNextPage(undefined);
      setPagination(current => ({ ...current, index: current.index - 1 }));
    } : undefined,
    next: nextPage?.api === api && nextPage.identity === currentIdentity && nextPage.from === page ? () => {
      if (catalogBusy.current || submitting || awaitingReceipt) return;
      catalogBusy.current = true;
      setLoading(true);
      setNextPage(undefined);
      setPagination({ api, identity: currentIdentity, pages: [...currentPagination.pages.slice(0, currentPagination.index + 1), nextPage.page], index: currentPagination.index + 1 });
    } : undefined,
    restart: () => {
      setPagination({ api, identity: currentIdentity, pages: [firstPage], index: 0 });
      setNextPage(undefined);
      setRefreshCount(value => value + 1);
    }
  };
}
