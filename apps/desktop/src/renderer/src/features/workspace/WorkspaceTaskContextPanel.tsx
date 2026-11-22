import type { DraftMessageImage } from "../tasks/MessageImages.js";
import type { TaskSessionDetailViewV1 } from "@onepix/contracts";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { useEffect, useRef, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import { BatchSessionRunPanel } from "../tasks/BatchSessionRunPanel.js";
import { TaskRunPanel } from "../tasks/TaskRunPanel.js";
import {
  WorkspaceContextPanel,
  type WorkspaceFileContextPanelProps,
} from "./WorkspaceContextPanel.js";

const DEFAULT_FILES_RATIO = 50;
const MIN_FILES_RATIO = 25;
const MAX_FILES_RATIO = 75;
const KEYBOARD_STEP = 5;

interface DragState {
  readonly ratio: number;
  readonly y: number;
}

export interface WorkspaceTaskContextPanelProps extends
  Omit<WorkspaceFileContextPanelProps, "api" | "refreshKey" | "variant"> {
  readonly api: OnePixApi;
  readonly detail: TaskSessionDetailViewV1;
  readonly onVideoFeedback?: ((image:DraftMessageImage)=>void) | undefined;
}

function clampRatio(value: number): number {
  return Math.min(MAX_FILES_RATIO, Math.max(MIN_FILES_RATIO, Math.round(value)));
}

export function WorkspaceTaskContextPanel({
  api,
  available,
  detail,
  onVideoFeedback,
  initialSelection,
  onCollapse,
  referenceTarget,
  reveal,
  scope,
  scopeRevision,
  rootLabel,
}: WorkspaceTaskContextPanelProps): React.JSX.Element {
  const { t } = useI18n();
  const sharesTaskWorkspace = scope.kind === "project"
    ? scope.project_id === detail.project_id
    : detail.project_id === undefined;
  const [filesRatio, setFilesRatio] = useState(DEFAULT_FILES_RATIO);
  const panelRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | undefined>(undefined);

  useEffect(() => {
    const move = (event: PointerEvent): void => {
      const drag = dragRef.current;
      const height = panelRef.current?.getBoundingClientRect().height ?? 0;
      if (drag === undefined || height <= 0) return;
      setFilesRatio(clampRatio(drag.ratio + ((event.clientY - drag.y) / height) * 100));
    };
    const finish = (): void => {
      dragRef.current = undefined;
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
    };
  }, []);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    event.preventDefault();
    dragRef.current = { ratio: filesRatio, y: event.clientY };
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    let next: number | undefined;
    if (event.key === "ArrowUp") next = filesRatio - KEYBOARD_STEP;
    else if (event.key === "ArrowDown") next = filesRatio + KEYBOARD_STEP;
    else if (event.key === "Home") next = MIN_FILES_RATIO;
    else if (event.key === "End") next = MAX_FILES_RATIO;
    if (next === undefined) return;
    event.preventDefault();
    setFilesRatio(clampRatio(next));
  };
  const style: CSSProperties = {
    gridTemplateRows: `${filesRatio}fr 9px ${100 - filesRatio}fr`,
  };

  return (
    <div className="workspace-task-context" ref={panelRef} style={style}>
      <div className="workspace-task-context__pane workspace-task-context__files">
        <WorkspaceContextPanel
          api={api.project}
          available={available}
          {...(initialSelection === undefined ? {} : { initialSelection })}
          onCollapse={onCollapse}
          refreshKey={detail.revision}
          reveal={reveal}
          {...(sharesTaskWorkspace ? { taskSessionId: detail.task_session_id, referenceTarget } : {})}
          scope={scope}
          rootLabel={rootLabel}
          {...(scopeRevision === undefined ? {} : { scopeRevision })}
        />
      </div>
      <div
        aria-label={t("workspace.resize.taskOutput")}
        aria-orientation="horizontal"
        aria-valuemax={MAX_FILES_RATIO}
        aria-valuemin={MIN_FILES_RATIO}
        aria-valuenow={filesRatio}
        className="workspace-task-context__resize-handle"
        onDoubleClick={() => setFilesRatio(DEFAULT_FILES_RATIO)}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        role="separator"
        tabIndex={0}
      >
        <span aria-hidden="true" />
      </div>
      <section
        aria-label={t("workspace.taskOutput")}
        className="workspace-task-context__pane workspace-task-context__output"
      >
        {detail.manual_draft?.kind === "batch" ? (
          <BatchSessionRunPanel
            api={api}
            runs={detail.runs}
            topics={detail.manual_draft.topics}
          />
        ) : (
          <TaskRunPanel api={api} runs={detail.runs} creation={detail} onVideoFeedback={onVideoFeedback} />
        )}
      </section>
    </div>
  );
}
