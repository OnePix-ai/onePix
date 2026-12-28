import type { RendererProjectSummaryV1, TaskSessionSummaryViewV1 } from "@onepix/contracts";
import { ManagementAction } from "@onepix/dsh-integration/client";
import type { ProjectId, TaskSessionId } from "@onepix/domain";
import { Folder, FolderArchive, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import type { TaskSessionApi } from "../../../../preload/task-session-api.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import { CatalogRefresh, CatalogSearch } from "../libraries/CatalogControls.js";
import { newTaskSessionOperationId } from "../tasks/task-session-identities.js";
import "./archive-management.css";

interface ArchiveProps {
  readonly api: Pick<TaskSessionApi, "list" | "update">;
  readonly projects: readonly RendererProjectSummaryV1[];
  readonly active: boolean;
  readonly onRestored?: (() => void) | undefined;
  readonly onOpen?: ((id: TaskSessionId) => void) | undefined;
}

export function ArchiveManagement({ api, projects, active, onRestored, onOpen }: ArchiveProps) {
  const { locale, t } = useI18n();
  const container = useRef<HTMLDivElement>(null);
  const [visited, setVisited] = useState(active);
  const [search, setSearch] = useState("");
  const [project, setProject] = useState<ProjectId | null>();
  const [items, setItems] = useState<TaskSessionSummaryViewV1[]>([]);
  const [next, setNext] = useState<TaskSessionId>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [restoring, setRestoring] = useState<TaskSessionId>();
  const [restored, setRestored] = useState<TaskSessionSummaryViewV1>();
  const [restoreFailed, setRestoreFailed] = useState(false);
  const generation = useRef(0);
  const query = search.trim();

  // The DSH settings page mounts every group. Fetch only when the user opens
  // the archive section or scrolls down to it.
  useEffect(() => {
    if (visited) return;
    if (active || !container.current || typeof IntersectionObserver === "undefined") {
      setVisited(true);
      return;
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setVisited(true);
    });
    observer.observe(container.current);
    return () => observer.disconnect();
  }, [active, visited]);

  const load = useCallback(async (cursor?: TaskSessionId) => {
    const token = ++generation.current;
    setLoading(true);
    setFailed(false);
    try {
      const page = await api.list({
        schema_version: 1, archived: true, page_size: 100,
        ...(project === undefined ? {} : { project_id: project }),
        ...(query ? { search: query } : {}),
        ...(cursor ? { cursor } : {}),
      });
      if (token !== generation.current) return;
      if (cursor && page.next_cursor === cursor) throw Error("task_session_cursor_cycle");
      setItems(current => cursor ? [...current, ...page.items] : page.items);
      setNext(page.next_cursor);
    } catch {
      if (token === generation.current) setFailed(true);
    } finally {
      if (token === generation.current) setLoading(false);
    }
  }, [api, project, query]);

  useEffect(() => {
    if (!visited) return;
    setItems([]);
    setNext(undefined);
    setFailed(false);
    setRestoreFailed(false);
    setRestored(undefined);
    setLoading(true);
    const timer = setTimeout(() => void load(), query ? 220 : 0);
    return () => { clearTimeout(timer); generation.current++; };
  }, [visited, load, query]);

  async function restore(task: TaskSessionSummaryViewV1) {
    if (restoring || loading) return;
    setRestoring(task.task_session_id);
    setRestored(undefined);
    setRestoreFailed(false);
    try {
      const result = await api.update({
        schema_version: 1, task_session_id: task.task_session_id, expected_revision: task.revision,
        idempotency_key: newTaskSessionOperationId(), archived: false,
      });
      if (result.task_session_id !== task.task_session_id || result.archived_at) throw Error("restore_unconfirmed");
      const remaining = items.filter(row => row.task_session_id !== task.task_session_id);
      setItems(remaining);
      // The cursor is the last item on a page. Once restored that ID is no
      // longer in the filtered store, so resume after the preceding row.
      if (next === task.task_session_id) {
        setNext(remaining.at(-1)?.task_session_id);
        if (!remaining.length) void load();
      }
      setRestored(task);
      onRestored?.();
    } catch {
      setRestoreFailed(true);
    } finally {
      setRestoring(undefined);
    }
  }

  const names = new Map(projects.map(entry => [entry.project_id, entry.display_name]));
  if (project && !names.has(project)) names.set(project, project);
  const groups = new Map<ProjectId | undefined, TaskSessionSummaryViewV1[]>();
  for (const task of items) {
    if (task.project_id && !names.has(task.project_id)) names.set(task.project_id, task.project_id);
    const rows = groups.get(task.project_id);
    if (rows) rows.push(task);
    else groups.set(task.project_id, [task]);
  }
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const busy = loading || restoring !== undefined;
  return <div className="task-archive" ref={container}>
    <p className="quiet-text">{t("settings.archive.description")}</p>
    <div className="task-archive__filters">
      <CatalogSearch label={t("settings.archive.search")} value={search} maxLength={256}
        onChange={value => { if (!restoring) setSearch(value); }} />
      <select aria-label={t("settings.archive.filter")} disabled={!!restoring}
        value={project === null ? "none" : project ?? ""}
        onChange={event => {
          const value = event.currentTarget.value;
          setProject(value === "none" ? null : [...names.keys()].find(id => id === value));
        }}>
        <option value="">{t("settings.archive.allProjects")}</option>
        {[...names].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        <option value="none">{t("workspace.project.other")}</option>
      </select>
      <CatalogRefresh label={t("common.refresh")} disabled={busy} onClick={() => {
        setRestoreFailed(false);
        setRestored(undefined);
        void load();
      }} />
    </div>
    {restored && <div role="status" className="task-archive__notice">
      <span>{t("settings.archive.restored", { title: restored.display_title })}</span>
      {onOpen && <ManagementAction type="button" onClick={() => onOpen(restored.task_session_id)}>
        {t("settings.archive.open")}
      </ManagementAction>}
    </div>}
    {restoreFailed && <p className="error-text" role="alert">{t("settings.archive.restoreFailed")}</p>}
    <div className="task-archive__list" aria-busy={loading}>
      {[...groups].map(([id, rows]) => {
        const name = id ? names.get(id) : t("workspace.project.other");
        const Icon = id ? Folder : FolderArchive;
        return <div key={id ?? "none"} role="group" aria-label={name}>
          <h4><Icon size={15} aria-hidden="true" />{name}</h4>
          <ul>{rows.map(task => <li key={task.task_session_id}>
            <div className="task-archive__info">
              <strong>{task.display_title}</strong>
              <div>
                <span>{t(`taskSession.kind.${task.kind}`)}</span>
                {task.archived_at && <time dateTime={task.archived_at}>{date.format(new Date(task.archived_at))}</time>}
                <code title={task.task_session_id}>{task.task_session_id}</code>
              </div>
            </div>
            <ManagementAction type="button" disabled={busy}
              aria-label={t("settings.archive.restoreNamed", { title: task.display_title })}
              onClick={() => void restore(task)}>
              <RotateCcw size={14} aria-hidden="true" />
              {t(restoring === task.task_session_id ? "settings.archive.restoring" : "settings.archive.restore")}
            </ManagementAction>
          </li>)}</ul>
        </div>;
      })}
    </div>
    {failed ? <div className="task-archive__notice" role="alert">
      <span>{t("settings.archive.loadFailed")}</span>
      <ManagementAction type="button" disabled={busy} onClick={() => void load()}>{t("common.retry")}</ManagementAction>
    </div> : loading
      ? <p role="status" className="quiet-text">{t("common.loading")}</p>
      : next
      ? <ManagementAction type="button" disabled={busy} onClick={() => void load(next)}>{t("workspace.task.loadMore")}</ManagementAction>
      : !items.length && !restored
      ? <p className="quiet-text">{t(query || project !== undefined ? "workspace.task.searchEmpty" : "settings.archive.empty")}</p>
      : null}
  </div>;
}
