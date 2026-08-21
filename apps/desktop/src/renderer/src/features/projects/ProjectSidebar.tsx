import type {
  ProjectFolderSelectionV1,
  RendererProjectSummaryV1,
  TaskCreationPresetV1,
} from "@onepix/contracts";
import type { ProjectId } from "@onepix/domain";
import {
  BookOpen,
  Brain,
  FolderPlus,
  Palette,
  Plus,
  RotateCcw,
  Settings,
  Sparkles,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import type {
  ConfigurationDestination,
  WorkspaceDestination,
} from "../workspace/workspace-state.js";
import { CreateProjectDialog } from "./CreateProjectDialog.js";
import { ProjectTree } from "./ProjectTree.js";

interface ProjectSidebarProps {
  readonly api: Pick<OnePixApi, "history" | "project">;
  readonly destination: WorkspaceDestination;
  readonly historyRefreshRevision?: number;
  readonly newTaskDisabled: boolean;
  readonly onNavigate: (destination: WorkspaceDestination) => void;
  readonly onNewTask: () => void;
  readonly onNewTaskForProject: (projectId: ProjectId) => void;
  readonly onCreateSimilar?: (preset: TaskCreationPresetV1) => boolean;
  readonly onProjectRemoved: (projectId: ProjectId) => void;
  readonly onProjectsChanged: (
    projects: readonly RendererProjectSummaryV1[],
  ) => void;
}

export function ProjectSidebar({
  api,
  destination,
  historyRefreshRevision = 0,
  newTaskDisabled,
  onNavigate,
  onCreateSimilar,
  onNewTask,
  onNewTaskForProject,
  onProjectRemoved,
  onProjectsChanged,
}: ProjectSidebarProps): React.JSX.Element {
  const { t } = useI18n();
  const [projects, setProjects] = useState<readonly RendererProjectSummaryV1[]>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [selection, setSelection] = useState<ProjectFolderSelectionV1>();
  const [createOpen, setCreateOpen] = useState(false);
  const [selectionExpired, setSelectionExpired] = useState(false);
  const [picking, setPicking] = useState(false);
  const [projectHistoryRevision, setProjectHistoryRevision] = useState(0);
  const listGeneration = useRef(0);
  const pickGeneration = useRef(0);
  const projectsRef = useRef<readonly RendererProjectSummaryV1[] | undefined>(
    undefined,
  );

  const commitProjects = useCallback((next: readonly RendererProjectSummaryV1[]) => {
    const ordered = Object.freeze([...next].sort((left, right) =>
      left.display_name.localeCompare(right.display_name)
    ));
    projectsRef.current = ordered;
    setProjects(ordered);
    onProjectsChanged(ordered);
  }, [onProjectsChanged]);

  const loadProjects = useCallback(() => {
    const generation = ++listGeneration.current;
    setLoadFailed(false);
    void api.project.list().then(
      (next) => {
        if (generation === listGeneration.current) commitProjects(next);
      },
      () => {
        if (
          generation === listGeneration.current &&
          projectsRef.current === undefined
        ) {
          setLoadFailed(true);
        }
      },
    );
  }, [api.project, commitProjects]);

  useEffect(() => {
    loadProjects();
    return () => {
      listGeneration.current += 1;
      pickGeneration.current += 1;
    };
  }, [loadProjects]);

  const pickFolder = async (): Promise<void> => {
    if (picking) return;
    const generation = ++pickGeneration.current;
    setPicking(true);
    setSelectionExpired(false);
    setCreateOpen(true);
    setSelection(undefined);
    try {
      const selected = await api.project.pickFolder();
      if (generation !== pickGeneration.current) return;
      if (selected === undefined) {
        setCreateOpen(false);
        return;
      }
      setSelection(selected);
    } catch {
      if (generation === pickGeneration.current) {
        setSelectionExpired(true);
      }
    } finally {
      if (generation === pickGeneration.current) setPicking(false);
    }
  };

  const closeCreate = (): void => {
    pickGeneration.current += 1;
    setCreateOpen(false);
    setSelection(undefined);
    setSelectionExpired(false);
    setPicking(false);
  };

  const updateProject = (
    expectedRevision: number,
    nextProject: RendererProjectSummaryV1,
  ): void => {
    const current = projectsRef.current;
    if (current === undefined) return;
    const matching = current.find(({ project_id }) =>
      project_id === nextProject.project_id
    );
    if (matching?.revision !== expectedRevision) return;
    const next = current.map((project) =>
      project.project_id === nextProject.project_id &&
        project.revision === expectedRevision
        ? nextProject
        : project
    );
    commitProjects(next);
  };

  const removeProject = (projectId: ProjectId): void => {
    const current = projectsRef.current;
    if (current !== undefined) {
      commitProjects(current.filter(({ project_id }) => project_id !== projectId));
    }
    setProjectHistoryRevision((revision) => revision + 1);
    onProjectRemoved(projectId);
  };

  return (
    <section className="project-sidebar" data-testid="project-sidebar">
      <button
        className="new-task-button"
        disabled={newTaskDisabled}
        onClick={onNewTask}
        type="button"
      >
        <Plus aria-hidden="true" size={16} />
        {t("workspace.newTask")}
      </button>
      <div className="project-section-heading">
        <span>{t("workspace.projects")}</span>
        <button
          aria-label={t("workspace.project.create")}
          className="icon-button"
          disabled={picking}
          onClick={() => void pickFolder()}
          title={t("workspace.project.create")}
          type="button"
        >
          <FolderPlus aria-hidden="true" size={16} />
        </button>
      </div>
      <div className="project-scroll-region" data-testid="project-scroll-region">
        {loadFailed ? (
          <div className="project-list-state" role="alert">
            <span>{t("workspace.project.loadFailed")}</span>
            <button
              className="secondary-button"
              onClick={loadProjects}
              type="button"
            >
              <RotateCcw aria-hidden="true" size={15} />
              {t("workspace.project.retry")}
            </button>
          </div>
        ) : projects === undefined ? (
          <div className="project-list-state" role="status">
            {t("workspace.project.loading")}
          </div>
        ) : null}
        {projects?.length === 0 ? (
          <p className="project-empty-copy">{t("workspace.project.empty")}</p>
        ) : null}
        <ProjectTree
          api={api}
          destination={destination}
          historyRefreshKey={`${historyRefreshRevision}:${projectHistoryRevision}`}
          newTaskDisabled={newTaskDisabled}
          onNavigate={onNavigate}
          {...(onCreateSimilar === undefined ? {} : { onCreateSimilar })}
          onNewTaskForProject={onNewTaskForProject}
          onProjectRemoved={removeProject}
          onProjectUpdated={updateProject}
          projects={projects ?? []}
        />
      </div>
      <nav
        aria-label={t("workspace.configuration")}
        className="configuration-nav"
        data-testid="configuration-nav"
      >
        {configurationEntries(t).map((entry) => (
          <button
            aria-current={destination.kind === "configuration" &&
              destination.section === entry.section ? "page" : undefined}
            key={entry.section}
            onClick={() => onNavigate({
              kind: "configuration",
              section: entry.section,
            })}
            type="button"
          >
            {entry.icon}
            <span>{entry.label}</span>
          </button>
        ))}
      </nav>
      {createOpen ? (
        <CreateProjectDialog
          api={api.project}
          expired={selectionExpired}
          onCancel={closeCreate}
          onCreated={(created) => {
            listGeneration.current += 1;
            commitProjects([...(projectsRef.current ?? []), created]);
            closeCreate();
            onNavigate({ kind: "project", project_id: created.project_id });
            loadProjects();
          }}
          onPickAgain={() => void pickFolder()}
          selection={selection}
        />
      ) : null}
    </section>
  );
}

function configurationEntries(
  t: ReturnType<typeof useI18n>["t"],
): readonly {
  readonly icon: React.ReactNode;
  readonly label: string;
  readonly section: ConfigurationDestination;
}[] {
  return [
    {
      icon: <Palette aria-hidden="true" size={16} />,
      label: t("workspace.configuration.styles"),
      section: "styles",
    },
    {
      icon: <Brain aria-hidden="true" size={16} />,
      label: t("workspace.configuration.memory"),
      section: "memory",
    },
    {
      icon: <BookOpen aria-hidden="true" size={16} />,
      label: t("workspace.configuration.knowledge"),
      section: "knowledge",
    },
    {
      icon: <Sparkles aria-hidden="true" size={16} />,
      label: t("workspace.configuration.skills"),
      section: "skills",
    },
    {
      icon: <Settings aria-hidden="true" size={16} />,
      label: t("workspace.configuration.settings"),
      section: "settings",
    },
  ];
}
