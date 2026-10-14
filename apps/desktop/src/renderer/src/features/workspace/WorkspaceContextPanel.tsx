import type {
  ProjectFileNodeV1,
  WorkspaceFileScopeV1,
  WorkspaceGrantViewV1,
} from "@onepix/contracts";
import { FolderOpen, PanelRightClose } from "lucide-react";
import { useEffect, useRef, useState } from "react";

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
    "referenceFileForAgent" | "getWorkspaceGrant" | "updateWorkspaceGrant" | "onFilesChanged">;
  readonly available: boolean;
  readonly taskSessionId?: string;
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
  taskSessionId,
}: WorkspaceFileContextPanelProps): React.JSX.Element {
  const { t } = useI18n();
  const [selected, setSelected] = useState<ProjectFileNodeV1 | undefined>(
    initialSelection,
  );
  const [openFailed, setOpenFailed] = useState(false);
  const [grant, setGrant] = useState<WorkspaceGrantViewV1>();
  const [grantBusy, setGrantBusy] = useState(false);
  const [grantFailed, setGrantFailed] = useState(false);
  const scopeIdentity = scope.kind === "global" ? "global" : `project:${scope.project_id}`;
  const grantEpoch = useRef(0);
  useEffect(() => {
    const epoch = ++grantEpoch.current;
    setGrant(undefined);
    setGrantBusy(false);
    setGrantFailed(false);
    if (available && taskSessionId && api.getWorkspaceGrant) {
      void api.getWorkspaceGrant(taskSessionId).then(value => {
        if (grantEpoch.current === epoch) setGrant(value);
      }, () => { if (grantEpoch.current === epoch) setGrantFailed(true); });
    }
    return () => { ++grantEpoch.current; };
  }, [api, available, taskSessionId, scopeIdentity]);
  const updateGrant = async (prefixes: string[], sourceReadRevoked?: boolean): Promise<void> => {
    if (!grant || !taskSessionId || !api.updateWorkspaceGrant) return;
    const epoch = grantEpoch.current;
    const current = (): boolean => grantEpoch.current === epoch;
    setGrantBusy(true);
    setGrantFailed(false);
    try {
      const updated = await (sourceReadRevoked === undefined
        ? api.updateWorkspaceGrant(taskSessionId, grant.revision, prefixes, false)
        : api.updateWorkspaceGrant(taskSessionId, grant.revision, grant.writable_prefixes, grant.revoked, sourceReadRevoked));
      if (current()) setGrant(updated);
    } catch {
      if (!current()) return;
      setGrantFailed(true);
      if (api.getWorkspaceGrant) {
        try {
          const latest = await api.getWorkspaceGrant(taskSessionId);
          if (current()) setGrant(latest);
        } catch { if (current()) setGrant(undefined); }
      }
    } finally { if (current()) setGrantBusy(false); }
  };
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
          {grant && api.updateWorkspaceGrant ? (
            <div className="workspace-file-grants">
              <label><input type="checkbox" disabled={grantBusy} checked={!grant.source_read_revoked} onChange={event => { void updateGrant(grant.writable_prefixes, !event.target.checked); }} />{t("workspace.files.allowSourceRead")}</label>
              <button type="button" disabled={grantBusy || !selected}
                onClick={() => { if (selected) void updateGrant([...new Set([...grant.writable_prefixes, selected.relative_path])]); }}>
                {t("workspace.files.grantSelected")}
              </button>
              <button type="button" disabled={grantBusy || grant.writable_prefixes.length === 0}
                onClick={() => { void updateGrant([]); }}>
                {t("workspace.files.revokeExtra")}
              </button>
            </div>
          ) : null}
          {grantFailed ? <p role="alert" className="inline-error">{t("workspace.files.grantFailed")}</p> : null}
          <ProjectFileTree
            api={api}
            onSelect={setSelected}
            onInvalidate={() => setSelected(undefined)}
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
