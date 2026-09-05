import type {
  ProjectFileNodeV1,
  WorkspaceFileScopeV1,
} from "@onepix/contracts";
import { FolderOpen, PanelRightClose } from "lucide-react";
import { useEffect, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { ProjectFilePreview } from "../projects/ProjectFilePreview.js";
import { ProjectFileTree } from "../projects/ProjectFileTree.js";
import type { TaskFileReferenceTarget } from
  "../tasks/task-file-reference.js";
import { useI18n } from "../../localization/LocaleProvider.js";

export interface WorkspaceFileContextPanelProps {
  readonly variant?: "files";
  readonly api: Pick<OnePixApi["project"],
    "listFiles" | "openFolder" | "previewFile" | "referenceFile" |
    "referenceFileForAgent">;
  readonly available: boolean;
  readonly initialSelection?: ProjectFileNodeV1;
  readonly onCollapse: () => void;
  readonly refreshKey?: string | number | undefined;
  readonly referenceTarget?: TaskFileReferenceTarget | undefined;
  readonly scope: WorkspaceFileScopeV1;
  readonly scopeRevision?: number | undefined;
}

export interface WorkspaceLibraryContextPanelProps {
  readonly detail: React.ReactNode;
  readonly onCollapse: () => void;
  readonly title: string;
  readonly variant: "library";
}

export type WorkspaceContextPanelProps =
  | WorkspaceFileContextPanelProps
  | WorkspaceLibraryContextPanelProps;

export function WorkspaceContextPanel(props: WorkspaceContextPanelProps): React.JSX.Element {
  if (props.variant === "library") {
    return <LibraryContextPanel {...props} />;
  }
  return <FileContextPanel {...props} />;
}

function LibraryContextPanel({ detail, onCollapse, title }: WorkspaceLibraryContextPanelProps): React.JSX.Element {
  const { t } = useI18n();
  return (
    <section aria-label={title} className="workspace-file-panel library-context-panel" role="region">
      <header className="context-panel-heading">
        <h2>{title}</h2>
        <div className="context-panel-actions">
          <button
            aria-label={t("library.detail.collapse")}
            className="icon-button"
            onClick={onCollapse}
            title={t("library.detail.collapse")}
            type="button"
          >
            <PanelRightClose aria-hidden="true" size={16} />
          </button>
        </div>
      </header>
      <div className="library-context-content">{detail}</div>
    </section>
  );
}

function FileContextPanel({
  api,
  available,
  initialSelection,
  onCollapse,
  referenceTarget,
  refreshKey,
  scope,
  scopeRevision,
}: WorkspaceFileContextPanelProps): React.JSX.Element {
  const { t } = useI18n();
  const [selected, setSelected] = useState<ProjectFileNodeV1 | undefined>(
    initialSelection,
  );
  const [openFailed, setOpenFailed] = useState(false);
  const scopeIdentity = scope.kind === "global" ? "global" : `project:${scope.project_id}`;
  useEffect(() => {
    setSelected(initialSelection);
    setOpenFailed(false);
  }, [initialSelection?.node_id, refreshKey, scopeIdentity, scopeRevision]);
  const project = scope.kind === "project";
  const title = t(project ? "workspace.files.projectTitle" : "workspace.files.globalTitle");
  const openLabel = t(project ? "workspace.files.openProject" : "workspace.files.openGlobal");

  return (
    <section aria-labelledby="workspace-file-panel-title" className="workspace-file-panel">
      <header className="context-panel-heading">
        <h2 id="workspace-file-panel-title">{title}</h2>
        <div className="context-panel-actions">
          <button
            aria-label={openLabel}
            className="icon-button"
            disabled={!available}
            onClick={() => {
              setOpenFailed(false);
              void api.openFolder(scope).catch(() => setOpenFailed(true));
            }}
            title={openLabel}
            type="button"
          >
            <FolderOpen aria-hidden="true" size={16} />
          </button>
          <button
            aria-label={t("workspace.files.collapse")}
            className="icon-button"
            onClick={onCollapse}
            title={t("workspace.files.collapse")}
            type="button"
          >
            <PanelRightClose aria-hidden="true" size={16} />
          </button>
        </div>
      </header>
      {openFailed ? (
        <p className="inline-error" role="alert">{t("workspace.files.openFailed")}</p>
      ) : null}
      {!available ? (
        <p className="file-panel-state">{t("workspace.project.unavailable")}</p>
      ) : (
        <>
          <ProjectFileTree
            api={api}
            onSelect={setSelected}
            refreshKey={refreshKey}
            scope={scope}
            scopeRevision={scopeRevision}
            selectedNodeId={selected?.node_id}
          />
          <ProjectFilePreview
            api={api}
            node={selected}
            referenceTarget={referenceTarget}
            scope={scope}
          />
        </>
      )}
    </section>
  );
}
