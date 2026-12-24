import type { ReactNode } from "react";
import { getClient } from "./modules.js";

type ProjectControls = {
  children: ReactNode;
  newLabel: string;
  searchLabel: string;
  disabled: boolean;
  search: string;
  onNew(): void;
  onSearch(value: string): void;
};

export function WorkspaceNavigation(props: ProjectControls) {
  const { Input, Button, IconSearchOutlineRegular } = getClient().primitives;
  return <div className="studio-projects">
    <Button variant="primary" className="new-task-button" disabled={props.disabled} onClick={props.onNew}>
      <span aria-hidden="true">＋</span><span>{props.newLabel}</span>
    </Button>
    <Input className="task-search-field" icon={<IconSearchOutlineRegular size={16} />}
      type="search" aria-label={props.searchLabel} placeholder={props.searchLabel}
      value={props.search} onChange={event => props.onSearch(event.currentTarget.value)} />
    {props.children}
  </div>;
}

/** Use DSH's visual file classifier only. Paths, grants and previews stay with the host. */
export function WorkspaceFileIcon({ path, expanded }: { path: string; expanded?: boolean }) {
  const { FileTypeIcon, IconFolderCloseRegular, IconFolderOpenRegular } = getClient().primitives;
  const Folder = expanded ? IconFolderOpenRegular : IconFolderCloseRegular;
  return <span className="project-file-icon" aria-hidden="true">
    {expanded === undefined ? <FileTypeIcon size={17} path={path} /> : <Folder size={17} />}
  </span>;
}
