import type {
  ProjectFileNodeV1,
  WorkspaceFileScopeV1,
  WorkspaceGrantViewV1,
} from "@onepix/contracts";
import { updateWorkspacePathPermission, workspaceGrantPathPolicy, workspacePathAllows } from "@onepix/agent-contracts";
import type { WorkspacePathPermissionV1 } from "@onepix/agent-contracts";
import { Eye, FileInput, FolderOpen, LoaderCircle, PanelRightClose } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { ProjectFilePreview } from "../projects/ProjectFilePreview.js";
import { useProjectFileActions,workspaceRootFileSelection } from "../projects/useProjectFileActions.js";
import { ProjectFileTree, type ProjectFileTreeProps } from "../projects/ProjectFileTree.js";
import type { TaskFileReferenceTarget } from
  "../tasks/task-file-reference.js";
import { useI18n } from "../../localization/LocaleProvider.js";

export interface WorkspaceFileContextPanelProps {
  readonly variant?: "files";
  readonly api: Pick<OnePixApi["project"],
    "listFiles" | "openFolder" | "previewFile" | "referenceFile" |
    "referenceFileForAgent" | "captureFileForCreation" | "getWorkspaceGrant" | "updateWorkspaceGrant" | "onFilesChanged">;
  readonly available: boolean;
  readonly taskSessionId?: string;
  readonly rootLabel?: string | undefined;
  readonly draftPermissions?: {
    readonly rules: readonly WorkspacePathPermissionV1[];
    readonly disabled?: boolean;
    readonly onChange: (rules: WorkspacePathPermissionV1[]) => void;
  } | undefined;
  readonly initialSelection?: ProjectFileNodeV1;
  readonly onCollapse: () => void;
  readonly refreshKey?: string | number | undefined;
  readonly referenceTarget?: TaskFileReferenceTarget | undefined;
  readonly reveal?: ProjectFileTreeProps["reveal"];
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
  reveal,
  refreshKey,
  scope,
  scopeRevision,
  taskSessionId,
  rootLabel,
  draftPermissions,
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
  const actions = useProjectFileActions({
    api, available, node: selected, referenceTarget, scope,
    revision: JSON.stringify([refreshKey, scopeRevision]),
    referenceAllowed:referenceTarget?.kind!=="creation"||!selected?true:grant
      ? !grant.revoked&&workspacePathAllows(workspaceGrantPathPolicy(grant),selected.relative_path,"read")
      : taskSessionId?false:workspacePathAllows(workspaceGrantPathPolicy({output_prefix:"onepix-output",writable_prefixes:[],path_permissions:draftPermissions?.rules??[]}),selected.relative_path,"read"),
  });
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
  const updateGrant = async (path: string, dimension: "read" | "write", allowed: boolean): Promise<void> => {
    if (!grant || !taskSessionId || !api.updateWorkspaceGrant) return;
    const epoch = grantEpoch.current;
    const current = (): boolean => grantEpoch.current === epoch;
    setGrantBusy(true);
    setGrantFailed(false);
    try {
      const rules = updateWorkspacePathPermission(grant.path_permissions ?? [], path, dimension, allowed);
      const updated = await api.updateWorkspaceGrant(taskSessionId, grant.revision, grant.writable_prefixes, grant.revoked, grant.source_read_revoked, rules);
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
            aria-label={t("workspace.files.preview")}
            className="icon-button"
            disabled={!actions.canPreview}
            onClick={actions.openPreview}
            title={t("workspace.files.preview")}
            type="button"
          >
            <Eye aria-hidden="true" size={16} />
          </button>
          <button
            aria-label={t(referenceTarget?.kind === "agent" ? "workspace.files.referenceAgent" : "workspace.files.referenceTask")}
            aria-busy={actions.referenceBusy}
            className="icon-button"
            disabled={!actions.canReference || actions.referenceBusy}
            onClick={actions.reference}
            title={t(referenceTarget?.kind === "agent" ? "workspace.files.referenceAgent" : "workspace.files.referenceTask")}
            type="button"
          >
            {actions.referenceBusy ? <LoaderCircle aria-hidden="true" className="spin" size={16} /> : <FileInput aria-hidden="true" size={16} />}
          </button>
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
          {grantFailed ? <p role="alert" className="inline-error">{t("workspace.files.grantFailed")}</p> : null}
          <ProjectFileTree
            api={api}
            onSelect={setSelected}
            onSelectRoot={referenceTarget?.kind==="creation"?()=>setSelected(workspaceRootFileSelection(rootLabel??t(scope.kind==="project"?"workspace.files.projectRoot":"workspace.files.globalRoot"))):undefined}
            onInvalidate={() => setSelected(undefined)}
            refreshKey={refreshKey}
            reveal={reveal}
            scope={scope}
            scopeRevision={scopeRevision}
            selectedNodeId={selected?.node_id}
            rootLabel={rootLabel}
            permissions={grant && api.updateWorkspaceGrant ? {
              policy: workspaceGrantPathPolicy(grant),
              busy: grantBusy, onChange: (path, dimension, allowed) => { void updateGrant(path, dimension, allowed); },
            } : !taskSessionId && draftPermissions ? {
              policy: workspaceGrantPathPolicy({output_prefix:"onepix-output",writable_prefixes:[],path_permissions:draftPermissions.rules}),
              busy: draftPermissions.disabled === true,
              onChange: (path,dimension,allowed) => draftPermissions.onChange(updateWorkspacePathPermission(draftPermissions.rules,path,dimension,allowed)),
            } : undefined}
          />
          {actions.referenceFailed ? <p className="inline-error" role="alert">{t("workspace.files.referenceFailed")}</p> : null}
        </>
      )}
      {actions.modal && selected ? (
        <ProjectFilePreview
          label={selected.label}
          request={actions.modal}
          onClose={actions.closePreview}
          onRetry={actions.openPreview}
        />
      ) : null}
    </section>
  );
}
