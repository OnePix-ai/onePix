import type {
  ProjectFileNodeV1,
  WorkspaceFileScopeV1,
} from "@onepix/contracts";
import { ChevronDown, ChevronRight, File, Folder, RotateCcw, Search, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { isWorkspaceManagedMediaPath, workspacePathAllows, type WorkspacePathPolicy } from "@onepix/agent-contracts";
import { useI18n } from "../../localization/LocaleProvider.js";
import { FILE_TREE_ROOT as ROOT, matchingFileBranches, useProjectFileSearch, type FileBranchState as BranchState } from "./useProjectFileSearch.js";

export interface ProjectFileRevealRequest {
  readonly path: string;
  readonly requestId: number;
}

export interface ProjectFileTreeProps {
  readonly api: Pick<OnePixApi["project"], "listFiles" | "onFilesChanged">;
  readonly onInvalidate?: () => void;
  readonly onSelect: (node: ProjectFileNodeV1) => void;
  readonly onSelectRoot?:(()=>void)|undefined;
  readonly refreshKey?: string | number | undefined;
  readonly reveal?: ProjectFileRevealRequest | undefined;
  readonly scope: WorkspaceFileScopeV1;
  readonly scopeRevision?: number | undefined;
  readonly selectedNodeId?: string | undefined;
  readonly rootLabel?: string | undefined;
  readonly permissions?: {
    readonly policy: WorkspacePathPolicy;
    readonly busy: boolean;
    readonly onChange: (path: string, dimension: "read" | "write", allowed: boolean) => void;
  } | undefined;
}

export function ProjectFileTree({
  api,
  onSelect,
  onSelectRoot,
  onInvalidate,
  refreshKey,
  reveal,
  scope,
  scopeRevision,
  selectedNodeId,
  rootLabel,
  permissions,
}: ProjectFileTreeProps): React.JSX.Element {
  const { t } = useI18n();
  const [branches, setBranches] = useState<ReadonlyMap<string, BranchState>>(
    () => new Map(),
  );
  const currentBranches = useRef(branches);
  const storeBranches = useCallback((next: ReadonlyMap<string, BranchState>) => {
    currentBranches.current = next;
    setBranches(next);
  }, []);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [rootExpanded, setRootExpanded] = useState(true);
  const mounted = useRef(false);
  const scopeGeneration = useRef(0);
  const pendingLoads = useRef(new Map<string, Promise<BranchState | undefined>>());
  const revision = useRef<number | undefined>(scopeRevision);
  const scopeIdentity = scopeKey(scope);
  const treeKey = JSON.stringify([scopeIdentity,scopeRevision,refreshKey]);
  const branchIdentity = useRef({api,key:treeKey});
  const currentTree = branchIdentity.current.api === api && branchIdentity.current.key === treeKey;
  const [query,setQuery] = useState("");
  const [searchQuery,setSearchQuery] = useState("");
  const [searchVersion,setSearchVersion] = useState(0);
  const [searchCollapsed,setSearchCollapsed] = useState<ReadonlySet<string>>(()=>new Set());
  const [searchRootExpanded,setSearchRootExpanded] = useState(true);
  const [locateStatus, setLocateStatus] = useState<"locating" | "locateMissing" | "locateFailed">();
  const [scrollTarget, setScrollTarget] = useState<{ nodeId: string }>();
  const treeElement = useRef<HTMLDivElement>(null);
  const activeReveal = useRef<{ readonly generation: number } | undefined>(undefined);
  const lastReveal = useRef<number | undefined>(undefined);
  const selectNode = useRef(onSelect);
  selectNode.current = onSelect;
  const cancelReveal = useCallback(() => {
    activeReveal.current = undefined;
    setLocateStatus(undefined);
    setScrollTarget(undefined);
  }, []);
  useEffect(()=>{setQuery("");setSearchQuery("");},[api,scopeIdentity]);
  useEffect(()=>{const timer=setTimeout(()=>setSearchQuery(query.trim()),180);return()=>clearTimeout(timer);},[query]);
  useEffect(()=>{setSearchCollapsed(new Set());setSearchRootExpanded(true);},[searchQuery]);
  const searching = searchQuery !== "";
  const search = useProjectFileSearch({api,scope,revision:currentTree?revision.current:scopeRevision,cacheKey:JSON.stringify([treeKey,searchVersion]),active:searching,initialBranches:currentTree?branches:new Map()});
  const matches = useMemo(()=>searching?matchingFileBranches(search.branches,searchQuery):{branches:new Map<string,BranchState>(),expanded:new Set<string>()},[search.branches,searchQuery]);
  const visibleBranches = searching ? matches.branches : branches;
  const visibleExpanded = searching ? new Set([...matches.expanded].filter(id=>!searchCollapsed.has(id))) : expanded;
  const visibleRootExpanded = searching ? searchRootExpanded : rootExpanded;

  const load = useCallback((parentNodeId: string | null, cursor: string | null) => {
    const parentKey = parentNodeId ?? ROOT;
    const currentScopeGeneration = scopeGeneration.current;
    const previous = currentBranches.current.get(parentKey);
    // A cursor is single-use; a concurrent click must share the page Locate is loading.
    if (cursor !== null) {
      const pending = pendingLoads.current.get(parentKey);
      if (pending) return pending;
      if (previous?.cursor !== cursor) return Promise.resolve(previous);
    }
    const publish = (branch: BranchState): BranchState => {
      const next = new Map(currentBranches.current);
      next.set(parentKey, branch);
      storeBranches(next);
      return branch;
    };
    publish({
      cursor: previous?.cursor ?? null,
      items: previous?.items ?? [],
      loading: true,
    });
    const isCurrent = (): boolean =>
      mounted.current && currentScopeGeneration === scopeGeneration.current && pendingLoads.current.get(parentKey) === request;
    const request = api.listFiles(scope, cursor === null ? parentNodeId : null, cursor).then(
      (page) => {
        if (!isCurrent()) return;
        if (!sameScope(page.scope, scope) || (revision.current !== undefined && page.scope_revision !== revision.current)) {
          scopeGeneration.current += 1;
          pendingLoads.current.clear();
          return publish({
            cursor: null,
            error: "stale",
            items: previous?.items ?? [],
            loading: false,
          });
        }
        revision.current ??= page.scope_revision;
        return publish({
          cursor: page.cursor,
          items: cursor === null
            ? page.items
            : appendUnique(previous?.items ?? [], page.items),
          loading: false,
        });
      },
      () => {
        if (isCurrent()) {
          return publish({
            cursor: previous?.cursor ?? null,
            error: "load",
            items: previous?.items ?? [],
            loading: false,
          });
        }
      },
    ).finally(() => {
      if (pendingLoads.current.get(parentKey) === request) pendingLoads.current.delete(parentKey);
    });
    pendingLoads.current.set(parentKey, request);
    return request;
  }, [api, scopeIdentity, storeBranches]);

  useEffect(() => {
    branchIdentity.current = {api,key:treeKey};
    mounted.current = true;
    scopeGeneration.current += 1;
    pendingLoads.current.clear();
    revision.current = refreshKey === undefined ? scopeRevision : undefined;
    storeBranches(new Map());
    setExpanded(new Set());
    setRootExpanded(true);
    void load(null, null);
    return () => {
      mounted.current = false;
      scopeGeneration.current += 1;
      pendingLoads.current.clear();
    };
  }, [load, refreshKey, scopeIdentity, scopeRevision, storeBranches]);

  const revealId = reveal?.requestId;
  const revealPath = reveal?.path;
  useEffect(() => {
    cancelReveal();
    if (revealId === undefined || revealPath === undefined || lastReveal.current === revealId) return;
    const request = { generation: scopeGeneration.current };
    activeReveal.current = request;
    setLocateStatus("locating");
    setQuery("");
    setSearchQuery("");

    const isCurrent = () => mounted.current && activeReveal.current === request && request.generation === scopeGeneration.current;
    void (async () => {
      // Let effect cleanup run before consuming a request during Strict Mode's initial mount.
      await Promise.resolve();
      if (!isCurrent()) return;
      lastReveal.current = revealId;
      const result = await findDirectoryPath(revealPath, async (parent, cursor) => {
        if (!isCurrent()) return;
        const key = parent ?? ROOT;
        const pending = pendingLoads.current.get(key);
        const cached = currentBranches.current.get(key);
        if (pending) return pending;
        if (cursor === null && cached && !cached.loading && !cached.error) return cached;
        return load(parent, cursor);
      });
      if (activeReveal.current !== request) return;
      if (!isCurrent() || result === "failed") {
        setLocateStatus("locateFailed");
        return;
      }
      if (result === "missing") {
        setLocateStatus("locateMissing");
        return;
      }
      setRootExpanded(true);
      setExpanded((current) => new Set([...current, ...result.ancestors, result.node.node_id]));
      setLocateStatus(undefined);
      selectNode.current(result.node);
      setScrollTarget({ nodeId: result.node.node_id });
      if (!currentBranches.current.has(result.node.node_id)) void load(result.node.node_id, null);
    })();
    return () => {
      if (activeReveal.current === request) activeReveal.current = undefined;
    };
  }, [cancelReveal, load, revealId, revealPath, treeKey]);

  useEffect(() => {
    if (scrollTarget) {
      // The node ID is constrained to ASCII letters and digits plus the project_node_ prefix.
      treeElement.current?.querySelector(`[data-node-id="${scrollTarget.nodeId}"]`)?.scrollIntoView?.({ block: "nearest" });
    }
  }, [scrollTarget]);

  const invalidateSelection = useRef(onInvalidate);
  invalidateSelection.current = onInvalidate;
  useEffect(() => api.onFilesChanged?.(scope, paths => {
    cancelReveal();
    setSearchVersion(value=>value+1);
    invalidateSelection.current?.();
    if (!paths) {
      scopeGeneration.current += 1; pendingLoads.current.clear(); revision.current = undefined;
      storeBranches(new Map()); setExpanded(new Set()); void load(null, null); return;
    }
    const parents = new Set(paths.map(path => path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ""));
    if (parents.has("")) void load(null, null);
    const candidates = new Map<string, ProjectFileNodeV1>();
    for (const branch of currentBranches.current.values()) for (const node of branch.items) {
      if (node.kind === "directory" && parents.has(node.relative_path) && currentBranches.current.has(node.node_id)) candidates.set(node.node_id, node);
    }
    for (const node of candidates.values()) void load(node.node_id, null);
    // New paths can have an as-yet undiscovered parent; one bounded root page converges discovery.
    if (!parents.has("") && candidates.size === 0) void load(null, null);
  }), [api, cancelReveal, load, scopeIdentity, storeBranches]);

  const select = (node: ProjectFileNodeV1): void => {
    cancelReveal();
    onSelect(node);
  };

  const toggle = (node: ProjectFileNodeV1): void => {
    select(node);
    if(searching){
      setSearchCollapsed(current=>{const next=new Set(current);if(visibleExpanded.has(node.node_id))next.add(node.node_id);else next.delete(node.node_id);return next;});
      return;
    }
    const opening = !expanded.has(node.node_id);
    setExpanded((current) => {
      const next = new Set(current);
      if (opening) next.add(node.node_id);
      else next.delete(node.node_id);
      return next;
    });
    if (opening && !currentBranches.current.has(node.node_id)) void load(node.node_id, null);
  };

  const root = visibleBranches.get(ROOT);
  const label = rootLabel ?? t(scope.kind === "project" ? "workspace.files.projectRoot" : "workspace.files.globalRoot");
  return (
    <>
    <label className="project-file-search">
      <Search aria-hidden="true" size={14}/>
      <input type="search" aria-label={t("workspace.files.search")} placeholder={t("workspace.files.search")} maxLength={256} value={query}
        onChange={event=>{cancelReveal();setQuery(event.target.value);if(!event.target.value.trim())setSearchQuery("");onInvalidate?.();}}/>
      {query?<button type="button" className="icon-button" aria-label={t("workspace.files.clearSearch")} title={t("workspace.files.clearSearch")}
        onClick={()=>{cancelReveal();setQuery("");setSearchQuery("");onInvalidate?.();}}><X aria-hidden="true" size={14}/></button>:null}
    </label>
    {locateStatus ? <p className="file-panel-state" role="status">{t(`workspace.files.${locateStatus}`)}</p> : null}
    <div className="project-file-tree" ref={treeElement} aria-busy={searching ? search.loading : root?.loading === true}>
      <div className="workspace-file-permission-row">
        <button className="project-file-row" type="button" aria-expanded={visibleRootExpanded} title={label}
          onClick={() => { cancelReveal();if(searching)setSearchRootExpanded(value=>!value);else setRootExpanded(value => !value); if(onSelectRoot)onSelectRoot();else onInvalidate?.(); }}>
          {visibleRootExpanded ? <ChevronDown aria-hidden="true" size={14}/> : <ChevronRight aria-hidden="true" size={14}/>}
          <Folder aria-hidden="true" size={15}/><span>{label}</span>
        </button>
        <PathPermissions path="" label={label} permissions={permissions}/>
      </div>
      {visibleRootExpanded ? <div className="project-file-root-children">
      {root === undefined || (root.loading && root.items.length === 0) ? (
        <p className="file-panel-state" role="status">{t("workspace.files.loading")}</p>
      ) : (
        <FileBranch
          branch={root}
          branches={visibleBranches}
          expanded={visibleExpanded}
          load={load}
          onSelect={select}
          parentNodeId={null}
          selectedNodeId={selectedNodeId}
          toggle={toggle}
          permissions={permissions}
        />
      )}
      {root?.error === undefined ? null : (
        <BranchError
          error={root.error}
          onRetry={() => load(null, null)}
        />
      )}
      {searching&&search.loading?<p className="file-panel-state" role="status">{t("workspace.files.searching")}</p>:null}
      {searching&&search.error?<BranchError error={search.error} onRetry={search.retry}/>:null}
      {root !== undefined && !root.loading && root.items.length === 0 && root.error === undefined && (!searching||(!search.loading&&!search.error)) ? (
        <p className="file-panel-state">{t(searching?"workspace.files.noMatches":"workspace.files.empty")}</p>
      ) : null}
      </div> : null}
    </div>
    </>
  );
}

function FileBranch({
  branch,
  branches,
  expanded,
  load,
  onSelect,
  parentNodeId,
  selectedNodeId,
  toggle,
  permissions,
}: {
  readonly branch: BranchState;
  readonly branches: ReadonlyMap<string, BranchState>;
  readonly expanded: ReadonlySet<string>;
  readonly load: (parent: string | null, cursor: string | null) => void;
  readonly onInvalidate?: () => void;
  readonly onSelect: (node: ProjectFileNodeV1) => void;
  readonly parentNodeId: string | null;
  readonly selectedNodeId?: string | undefined;
  readonly toggle: (node: ProjectFileNodeV1) => void;
  readonly permissions?: ProjectFileTreeProps["permissions"];
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <ul className="project-file-branch">
      {branch.items.map((node) => {
        const open = expanded.has(node.node_id);
        const child = branches.get(node.node_id);
        return (
          <li key={node.node_id}>
            <div className="workspace-file-permission-row">
            <button
              {...(node.kind === "directory" ? { "aria-expanded": open } : {})}
              aria-current={node.node_id === selectedNodeId ? "true" : undefined}
              className="project-file-row"
              data-node-id={node.node_id}
              onClick={() => node.kind === "directory" ? toggle(node) : onSelect(node)}
              title={node.task_title === undefined ? node.relative_path : `${node.relative_path}\n${node.task_title}`}
              type="button"
            >
              {node.kind === "directory" ? (
                <>
                  {open
                    ? <ChevronDown aria-hidden="true" size={14} />
                    : <ChevronRight aria-hidden="true" size={14} />}
                  <Folder aria-hidden="true" size={15} />
                </>
              ) : <File aria-hidden="true" size={15} />}
              <span>{node.label}</span>
              {node.task_title === undefined ? null : (
                <small className="muted project-file-row__task-title">{node.task_title}</small>
              )}
              {node.label==="asset-manifest.v1.json"||node.label==="asset-transfer.v1.json"?<small className="muted">{t("assets.file.manifest")}</small>:null}
            </button>
            <PathPermissions path={node.relative_path} label={node.relative_path} permissions={permissions}/>
            </div>
            {open && child !== undefined ? (
              <>
                <FileBranch
                  branch={child}
                  branches={branches}
                  expanded={expanded}
                  load={load}
                  onSelect={onSelect}
                  parentNodeId={node.node_id}
                  selectedNodeId={selectedNodeId}
                  toggle={toggle}
                  permissions={permissions}
                />
                {child.error === undefined ? null : (
                  <BranchError
                    error={child.error}
                    onRetry={() => load(node.node_id, null)}
                  />
                )}
              </>
            ) : null}
            {open && child?.loading === true && child.items.length === 0 ? (
              <p className="file-panel-state" role="status">{t("workspace.files.loading")}</p>
            ) : null}
          </li>
        );
      })}
      {branch.cursor !== null ? (
        <li>
          <button
            className="compact-link-button project-file-more"
            disabled={branch.loading}
            onClick={() => load(parentNodeId, branch.cursor)}
            type="button"
          >
            {t("workspace.files.loadMore")}
          </button>
        </li>
      ) : null}
    </ul>
  );
}

function PathPermissions({ path, label, permissions }: {
  readonly path: string;
  readonly label: string;
  readonly permissions: ProjectFileTreeProps["permissions"];
}): React.JSX.Element | null {
  const { t } = useI18n();
  if (!permissions) return null;
  return <div className="workspace-file-permission-checks">
    {(["read", "write"] as const).map(dimension => {
      const accessibleLabel = t(dimension === "read" ? "workspace.files.readPath" : "workspace.files.writePath", { path: label });
      const managedWrite = dimension === "write" && isWorkspaceManagedMediaPath(path);
      return <label key={dimension} title={managedWrite ? t("workspace.files.managedWrite") : accessibleLabel}>
        <input type="checkbox" aria-label={accessibleLabel}
          checked={workspacePathAllows(permissions.policy, path, dimension)} disabled={permissions.busy || managedWrite}
          onChange={event => permissions.onChange(path, dimension, event.target.checked)} />
        <span>{t(dimension === "read" ? "workspace.files.read" : "workspace.files.write")}</span>
      </label>;
    })}
  </div>;
}

function BranchError({
  error,
  onRetry,
}: {
  readonly error: "load" | "stale";
  readonly onRetry: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div className="file-panel-error" role="alert">
      <span>{t(error === "stale" ? "workspace.files.stale" : "workspace.files.loadFailed")}</span>
      <button
        aria-label={t("common.retry")}
        className="icon-button"
        onClick={onRetry}
        title={t("common.retry")}
        type="button"
      >
        <RotateCcw aria-hidden="true" size={14} />
      </button>
    </div>
  );
}

async function findDirectoryPath(
  path: string,
  read: (parent: string | null, cursor: string | null) => Promise<BranchState | undefined>,
): Promise<{ node: ProjectFileNodeV1; ancestors: readonly string[] } | "missing" | "failed"> {
  const segments = path.split("/");
  if (segments.some((segment) => segment === "")) return "missing";
  const ancestors: string[] = [];
  let prefix = "";
  for (const segment of segments) {
    prefix = prefix ? `${prefix}/${segment}` : segment;
    const parent = ancestors.at(-1) ?? null;
    const seen = new Set<string>();
    let cursor: string | null = null;
    do {
      const branch = await read(parent, cursor);
      if (!branch || branch.error) return "failed";
      const node = branch.items.find((item) => item.relative_path === prefix);
      if (node) {
        if (node.kind !== "directory") return "missing";
        if (prefix === path) return { node, ancestors };
        ancestors.push(node.node_id);
        break;
      }
      cursor = branch.cursor;
      if (cursor === null) return "missing";
      if (seen.has(cursor)) return "failed";
      seen.add(cursor);
    } while (cursor !== null);
  }
  return "missing";
}

function appendUnique(
  current: readonly ProjectFileNodeV1[],
  incoming: readonly ProjectFileNodeV1[],
): readonly ProjectFileNodeV1[] {
  const seen = new Set(current.map(({ node_id }) => node_id));
  return [...current, ...incoming.filter(({ node_id }) => !seen.has(node_id))];
}

function sameScope(left: WorkspaceFileScopeV1, right: WorkspaceFileScopeV1): boolean {
  return left.kind === right.kind && (
    left.kind === "global" || (
      right.kind === "project" && left.project_id === right.project_id
    )
  );
}

function scopeKey(scope: WorkspaceFileScopeV1): string {
  return scope.kind === "global" ? "global" : `project:${scope.project_id}`;
}
