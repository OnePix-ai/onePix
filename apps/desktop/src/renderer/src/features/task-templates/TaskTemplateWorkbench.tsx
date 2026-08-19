import type { RendererProjectSummaryV1 } from "@onepix/contracts";
import type { ProjectId, TaskTemplateRecordV1 } from "@onepix/domain";
import {
  Copy,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Search,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import { TaskTemplateEditor } from "./TaskTemplateEditor.js";

interface TaskTemplateWorkbenchProps {
  readonly api: OnePixApi["taskTemplates"];
  readonly initialProjectId?: ProjectId;
  readonly onUseTemplate: (record: TaskTemplateRecordV1) => void;
  readonly projects: readonly RendererProjectSummaryV1[];
  readonly useDisabled: boolean;
}

type EditorState =
  | { readonly mode: "create" }
  | { readonly mode: "copy" | "edit"; readonly record: TaskTemplateRecordV1 };

export function TaskTemplateWorkbench({
  api,
  initialProjectId,
  onUseTemplate,
  projects,
  useDisabled,
}: TaskTemplateWorkbenchProps): React.JSX.Element {
  const { t } = useI18n();
  const initialFilter = initialProjectId !== undefined && projects.some(
    ({ project_id }) => project_id === initialProjectId,
  ) ? initialProjectId : "all";
  const [projectFilter, setProjectFilter] = useState<"all" | ProjectId>(initialFilter);
  const [search, setSearch] = useState("");
  const [records, setRecords] = useState<readonly TaskTemplateRecordV1[]>();
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [refreshRevision, setRefreshRevision] = useState(0);
  const [editor, setEditor] = useState<EditorState>();
  const [deleteTarget, setDeleteTarget] = useState<TaskTemplateRecordV1>();
  const [deleting, setDeleting] = useState(false);
  const [mutationError, setMutationError] = useState(false);
  const mounted = useRef(false);
  const listGeneration = useRef(0);
  const localUpserts = useRef(new Map<
    TaskTemplateRecordV1["task_template_id"],
    { readonly afterGeneration: number; readonly record: TaskTemplateRecordV1 }
  >());

  const load = useCallback(() => {
    const generation = ++listGeneration.current;
    setLoading(true);
    setLoadFailed(false);
    void api.list().then(
      (next) => {
        if (mounted.current && generation === listGeneration.current) {
          const merged = [...next];
          for (const [taskTemplateId, upsert] of localUpserts.current) {
            if (generation > upsert.afterGeneration) {
              localUpserts.current.delete(taskTemplateId);
              continue;
            }
            const index = merged.findIndex(({ task_template_id }) =>
              task_template_id === taskTemplateId
            );
            if (index === -1) merged.push(upsert.record);
            else merged[index] = upsert.record;
          }
          setRecords(merged);
          setLoading(false);
        }
      },
      () => {
        if (mounted.current && generation === listGeneration.current) {
          setRecords(undefined);
          setLoading(false);
          setLoadFailed(true);
        }
      },
    );
  }, [api]);

  useEffect(() => {
    mounted.current = true;
    load();
    return () => {
      mounted.current = false;
      listGeneration.current += 1;
    };
  }, [load, refreshRevision]);

  const visible = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return (records ?? []).filter((record) =>
      (projectFilter === "all" || record.project_id === projectFilter) &&
      (query === "" || [
        record.display_name,
        record.description,
        record.task_display_title,
      ].some((value) => value.toLocaleLowerCase().includes(query)))
    );
  }, [projectFilter, records, search]);
  const availableProjects = projects.filter(({ availability }) =>
    availability === "available"
  );

  const replace = (saved: TaskTemplateRecordV1): void => {
    localUpserts.current.set(saved.task_template_id, {
      afterGeneration: listGeneration.current,
      record: saved,
    });
    setRecords((current) => {
      const existing = current?.some(({ task_template_id }) =>
        task_template_id === saved.task_template_id
      );
      return existing
        ? current!.map((record) =>
          record.task_template_id === saved.task_template_id ? saved : record
        )
        : [...(current ?? []), saved];
    });
    setEditor(undefined);
    setMutationError(false);
  };

  const remove = async (): Promise<void> => {
    const target = deleteTarget;
    if (target === undefined || deleting) return;
    setDeleting(true);
    setMutationError(false);
    try {
      await api.remove(target.task_template_id, target.revision);
      localUpserts.current.delete(target.task_template_id);
      setRecords((current) => current?.filter(({ task_template_id }) =>
        task_template_id !== target.task_template_id
      ));
      setDeleteTarget(undefined);
    } catch {
      setMutationError(true);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <section
      aria-labelledby="task-templates-heading"
      className="task-template-workbench workbench-band"
      data-testid="task-template-workbench"
    >
      <div className="band-content task-template-content">
        <header className="task-template-heading">
          <div>
            <p className="section-kicker">{t("taskTemplates.kicker")}</p>
            <h2 id="task-templates-heading">{t("taskTemplates.heading")}</h2>
            <p>{t("taskTemplates.descriptionCopy")}</p>
          </div>
          <button
            className="action-button"
            disabled={availableProjects.length === 0}
            onClick={() => setEditor({ mode: "create" })}
            type="button"
          >
            <Plus aria-hidden="true" size={16} />
            {t("taskTemplates.manualCreate")}
          </button>
        </header>
        <div className="task-template-controls">
          <label className="task-template-search">
            <Search aria-hidden="true" size={15} />
            <span className="visually-hidden">{t("taskTemplates.search")}</span>
            <input
              aria-label={t("taskTemplates.search")}
              onChange={(event) => setSearch(event.currentTarget.value)}
              placeholder={t("taskTemplates.search")}
              type="search"
              value={search}
            />
          </label>
          <label>
            <span className="visually-hidden">{t("taskTemplates.projectFilter")}</span>
            <select
              aria-label={t("taskTemplates.projectFilter")}
              onChange={(event) => setProjectFilter(
                event.currentTarget.value as "all" | ProjectId,
              )}
              value={projectFilter}
            >
              <option value="all">{t("taskTemplates.allProjects")}</option>
              {projects.map((project) => (
                <option key={project.project_id} value={project.project_id}>
                  {project.display_name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="task-template-list-region">
          {loadFailed ? (
            <div className="task-template-state" role="alert">
              <span>{t("taskTemplates.loadFailed")}</span>
              <button
                className="secondary-button"
                onClick={() => setRefreshRevision((value) => value + 1)}
                type="button"
              >
                <RotateCcw aria-hidden="true" size={15} />
                {t("common.retry")}
              </button>
            </div>
          ) : loading ? (
            <p className="task-template-state" role="status">{t("common.loading")}</p>
          ) : records?.length === 0 && search.trim() === "" ? (
            <p className="task-template-state">{t("taskTemplates.empty")}</p>
          ) : visible.length === 0 ? (
            <p className="task-template-state">{t("taskTemplates.searchEmpty")}</p>
          ) : (
            <div
              aria-label={t("taskTemplates.list")}
              className="task-template-list"
              role="list"
            >
              {visible.map((record) => {
                const owner = projects.find(({ project_id }) =>
                  project_id === record.project_id
                );
                const unavailable = owner?.availability !== "available";
                return (
                  <article
                    className="task-template-row"
                    data-task-template-id={record.task_template_id}
                    key={record.task_template_id}
                    role="listitem"
                  >
                    <div className="task-template-row-copy">
                      <div className="task-template-row-title">
                        <strong>{record.display_name}</strong>
                        <span>{t(`taskTemplates.kind.${record.draft.kind}`)}</span>
                      </div>
                      <p>{record.description || t("taskTemplates.noDescription")}</p>
                      <div className="task-template-row-meta">
                        <span>{owner?.display_name ?? t("taskTemplates.unknownProject")}</span>
                        <time dateTime={record.updated_at}>
                          {new Date(record.updated_at).toLocaleString()}
                        </time>
                      </div>
                    </div>
                    <div className="task-template-row-actions">
                      <button
                        aria-label={t("taskTemplates.useNamed", { name: record.display_name })}
                        className="primary-icon-button"
                        disabled={useDisabled || unavailable}
                        onClick={() => onUseTemplate(record)}
                        title={t("taskTemplates.useNamed", { name: record.display_name })}
                        type="button"
                      >
                        <Play aria-hidden="true" size={15} />
                      </button>
                      <button aria-label={t("taskTemplates.copyNamed", { name: record.display_name })} className="icon-button" disabled={availableProjects.length === 0} onClick={() => setEditor({ mode: "copy", record })} title={t("taskTemplates.copyNamed", { name: record.display_name })} type="button"><Copy aria-hidden="true" size={15} /></button>
                      <button aria-label={t("taskTemplates.editNamed", { name: record.display_name })} className="icon-button" onClick={() => setEditor({ mode: "edit", record })} title={t("taskTemplates.editNamed", { name: record.display_name })} type="button"><Pencil aria-hidden="true" size={15} /></button>
                      <button aria-label={t("taskTemplates.deleteNamed", { name: record.display_name })} className="icon-button danger-icon-button" onClick={() => setDeleteTarget(record)} title={t("taskTemplates.deleteNamed", { name: record.display_name })} type="button"><Trash2 aria-hidden="true" size={15} /></button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
      {editor === undefined ? null : (
        <TaskTemplateEditor
          api={api}
          mode={editor.mode}
          onCancel={() => setEditor(undefined)}
          onSaved={replace}
          projects={projects}
          {...(editor.mode === "create" ? {} : { record: editor.record })}
        />
      )}
      {deleteTarget === undefined ? null : (
        <div
          aria-label={t("taskTemplates.deleteDialog", {
            name: deleteTarget.display_name,
          })}
          aria-modal="true"
          className="compact-dialog task-template-delete-dialog"
          role="dialog"
        >
          <h2>{t("taskTemplates.deleteTitle")}</h2>
          <p>{t("taskTemplates.deleteCopy")}</p>
          {mutationError ? (
            <p className="inline-error" role="alert">{t("taskTemplates.error.delete")}</p>
          ) : null}
          <div className="compact-dialog-actions">
            <button className="secondary-button" disabled={deleting} onClick={() => setDeleteTarget(undefined)} type="button">{t("common.cancel")}</button>
            <button className="danger-button" disabled={deleting} onClick={() => void remove()} type="button">{t("taskTemplates.deleteConfirm")}</button>
          </div>
        </div>
      )}
    </section>
  );
}
