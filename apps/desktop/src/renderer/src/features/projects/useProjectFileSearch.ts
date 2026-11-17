import type {ProjectFileNodeV1, WorkspaceFileScopeV1} from "@onepix/contracts";
import {useEffect, useRef, useState} from "react";
import type {OnePixApi} from "../../../../preload/api.js";

export const FILE_TREE_ROOT = "__root__";
export interface FileBranchState {
  readonly cursor: string | null;
  readonly error?: "load" | "stale";
  readonly items: readonly ProjectFileNodeV1[];
  readonly loading: boolean;
}
interface SearchSnapshot {
  readonly api: Pick<OnePixApi["project"], "listFiles">;
  readonly key: string;
  readonly branches: ReadonlyMap<string, FileBranchState>;
  readonly loading: boolean;
  readonly error?: "load" | "stale";
}

/** Metadata discovery uses the same confined, opaque-node port as manual expansion. */
export function useProjectFileSearch(options: {
  readonly api: Pick<OnePixApi["project"], "listFiles">;
  readonly scope: WorkspaceFileScopeV1;
  readonly revision: number | undefined;
  readonly cacheKey: string;
  readonly active: boolean;
  readonly initialBranches: ReadonlyMap<string, FileBranchState>;
}) {
  const {api, scope, revision, cacheKey, active} = options;
  const latest = useRef(options); latest.current = options;
  const cache = useRef<SearchSnapshot | undefined>(undefined);
  const [snapshot, setSnapshot] = useState<SearchSnapshot>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!active) return;
    const retained = cache.current?.key === cacheKey && cache.current.api === api ? cache.current : undefined;
    if (retained && !retained.loading && !retained.error) {setSnapshot(retained); return;}
    let cancelled = false;
    const branches = new Map<string, FileBranchState>();
    for (const [key, branch] of retained?.branches ?? latest.current.initialBranches) {
      if (!branch.loading && !branch.error && branch.cursor === null) branches.set(key, branch);
    }
    const publish = (loading: boolean, error?: "load" | "stale") => {
      if (cancelled) return;
      const value: SearchSnapshot = {api,key: cacheKey, branches: new Map(branches), loading, ...(error ? {error} : {})};
      cache.current = value; setSnapshot(value);
    };
    publish(true);
    void (async () => {
      let expectedRevision = revision;
      try {
        const pending: (string | null)[] = [null], visited = new Set<string>();
        for (let index = 0; index < pending.length && !cancelled; index += 1) {
          const parent = pending[index] ?? null, key = parent ?? FILE_TREE_ROOT;
          if (visited.has(key)) continue;
          visited.add(key);
          let branch = branches.get(key);
          if (!branch) {
            const items = new Map<string, ProjectFileNodeV1>(), cursors = new Set<string>();
            let cursor: string | null = null;
            do {
              const page = await api.listFiles(scope, cursor === null ? parent : null, cursor);
              if (cancelled) return;
              if (page.scope.kind !== scope.kind || (scope.kind === "project" && (page.scope.kind !== "project" || page.scope.project_id !== scope.project_id)) || (expectedRevision !== undefined && page.scope_revision !== expectedRevision)) throw Error("stale");
              expectedRevision ??= page.scope_revision;
              for (const node of page.items) items.set(node.node_id, node);
              cursor = page.cursor;
              if (cursor !== null) {if (cursors.has(cursor)) throw Error("load"); cursors.add(cursor);}
            } while (cursor !== null);
            branch = {cursor: null, items: [...items.values()], loading: false};
            branches.set(key, branch); publish(true);
          }
          for (const node of branch.items) if (node.kind === "directory" && node.expandable && !visited.has(node.node_id)) pending.push(node.node_id);
        }
        publish(false);
      } catch (error) {publish(false, error instanceof Error && error.message === "stale" ? "stale" : "load");}
    })();
    return () => {cancelled = true;};
  }, [api, cacheKey, active, attempt]);
  const current = snapshot?.key === cacheKey && snapshot.api === api ? snapshot : undefined;
  return {
    branches: current?.branches ?? new Map<string, FileBranchState>(),
    loading: current?.loading ?? active,
    error: current?.error,
    retry: () => {cache.current = undefined; setAttempt(value => value + 1);},
  };
}

export function matchingFileBranches(branches: ReadonlyMap<string, FileBranchState>, query: string) {
  const terms = query.normalize("NFKC").toLowerCase().trim().split(/\s+/u);
  const matches = new Map<string, FileBranchState>(), expanded = new Set<string>(), visited = new Set<string>();
  const visit = (key: string): readonly ProjectFileNodeV1[] => {
    if (visited.has(key)) return [];
    visited.add(key);
    const branch = branches.get(key);
    const items = (branch?.items ?? []).filter(node => {
      const children = node.kind === "directory" ? visit(node.node_id) : [];
      const searchable = `${node.relative_path}\n${node.task_title ?? ""}`.normalize("NFKC").toLowerCase();
      if (children.length) expanded.add(node.node_id);
      return children.length > 0 || terms.every(term => searchable.includes(term));
    });
    matches.set(key, {cursor: null, items, loading: false});
    return items;
  };
  visit(FILE_TREE_ROOT);
  return {branches: matches, expanded};
}
