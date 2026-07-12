import { Ban, FileVideo, FolderOpen, RotateCcw, Square, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import type { TaskEvent } from "../../../../preload/api.js";

type Api = Window["onePix"];
type TaskPhase = "cancelling" | "cancelled" | "completed" | "failed" | "interrupted" | "running" | "starting";

interface ActiveTask {
  action: string;
  id: string;
  phase: TaskPhase;
  progress: number;
}

interface TaskWorkspaceProps {
  api: Api;
  utilityReady: boolean;
}

function phaseFor(eventType: string): TaskPhase {
  switch (eventType.toLowerCase()) {
    case "cancelled":
    case "canceled":
      return "cancelled";
    case "completed":
    case "complete":
    case "success":
      return "completed";
    case "failed":
    case "error":
      return "failed";
    case "interrupted":
      return "interrupted";
    default:
      return "running";
  }
}

function taskAction(event: TaskEvent): string {
  return event.action?.trim() || event.event_type || "Task update";
}

function isTerminal(phase: TaskPhase): boolean {
  return phase === "cancelled" || phase === "completed" || phase === "failed";
}

export function TaskWorkspace({ api, utilityReady }: TaskWorkspaceProps): React.JSX.Element {
  const [files, setFiles] = useState<string[]>([]);
  const [fileError, setFileError] = useState<string | undefined>();
  const [task, setTask] = useState<ActiveTask | undefined>();
  const activeTaskId = useRef<string | undefined>(undefined);
  const disposed = useRef(false);
  const subscription = useRef<(() => void) | undefined>(undefined);

  const disposeSubscription = useCallback(() => {
    const dispose = subscription.current;
    subscription.current = undefined;
    activeTaskId.current = undefined;
    if (dispose !== undefined) {
      try {
        dispose();
      } catch {
        // Renderer disposal remains best effort after a task has been detached.
      }
    }
  }, []);

  useEffect(() => {
    disposed.current = false;
    return () => {
      disposed.current = true;
      disposeSubscription();
    };
  }, [disposeSubscription]);

  const selectFiles = async (): Promise<void> => {
    setFileError(undefined);
    try {
      const selected = await api.dialog.selectFiles();
      if (!disposed.current) {
        setFiles(selected);
      }
    } catch {
      if (!disposed.current) {
        setFileError("File selection could not be completed.");
      }
    }
  };

  const receiveTaskEvent = useCallback((event: TaskEvent) => {
    const taskId = activeTaskId.current;
    if (disposed.current || taskId === undefined) {
      return;
    }
    setTask((current) => {
      if (current === undefined || current.id !== taskId) {
        return current;
      }
      return {
        action: taskAction(event),
        id: current.id,
        phase: phaseFor(event.event_type),
        progress: Math.round(event.progress * 100),
      };
    });
  }, []);

  const startTask = async (): Promise<void> => {
    if (!utilityReady || files.length === 0 || (task !== undefined && !isTerminal(task.phase))) {
      return;
    }
    disposeSubscription();
    setTask({ action: "Starting task", id: task?.id ?? "pending", phase: "starting", progress: 0 });
    try {
      const result = await api.task.start({ files });
      if (disposed.current) {
        return;
      }
      activeTaskId.current = result.task_id;
      setTask({ action: "Task started", id: result.task_id, phase: "running", progress: 0 });
      subscription.current = api.task.subscribe(result.task_id, receiveTaskEvent);
    } catch {
      if (!disposed.current) {
        setTask((current) => ({
          action: "Task could not be started",
          id: current?.id ?? "unavailable",
          phase: "failed",
          progress: current?.progress ?? 0,
        }));
      }
    }
  };

  const cancelTask = async (): Promise<void> => {
    if (task === undefined || !activeTaskId.current) {
      return;
    }
    setTask({ ...task, action: "Cancelling task", phase: "cancelling" });
    try {
      await api.task.cancel(activeTaskId.current);
    } catch {
      if (!disposed.current) {
        setTask((current) =>
          current === undefined ? current : { ...current, action: "Task control failed", phase: "failed" },
        );
      }
    }
  };

  const resumeTask = async (): Promise<void> => {
    if (task === undefined || !activeTaskId.current) {
      return;
    }
    setTask({ ...task, action: "Resuming task", phase: "running" });
    try {
      await api.task.resume(activeTaskId.current);
    } catch {
      if (!disposed.current) {
        setTask((current) =>
          current === undefined
            ? current
            : {
                ...current,
                action: "Task control failed",
                phase: task.phase === "failed" ? "failed" : "interrupted",
              },
        );
      }
    }
  };

  const startDisabled =
    !utilityReady || files.length === 0 || (task !== undefined && !isTerminal(task.phase));
  const showCancel = task !== undefined && !isTerminal(task.phase) && task.phase !== "interrupted";
  const showResume = task?.phase === "failed" || task?.phase === "interrupted";
  const resumeLabel = task?.phase === "failed" ? "Retry task" : "Resume task";

  return (
    <section className="workbench-band" id="tasks" aria-labelledby="tasks-heading">
      <div className="band-content task-content">
        <div className="section-heading">
          <div>
            <p className="section-kicker">Tasks</p>
            <h2 id="tasks-heading">Workspace</h2>
          </div>
          <button
            className="action-button"
            disabled={startDisabled}
            onClick={() => void startTask()}
            type="button"
          >
            <FileVideo aria-hidden="true" size={17} />
            <span>Start task</span>
          </button>
        </div>

        <div className="task-grid">
          <div className="file-control">
            <div className="control-label-row">
              <label htmlFor="selected-files">Selected files</label>
              <button className="secondary-button" onClick={() => void selectFiles()} type="button">
                <FolderOpen aria-hidden="true" size={17} />
                <span>Select files</span>
              </button>
            </div>
            {files.length > 0 ? (
              <ul aria-label="Selected files" className="file-list" id="selected-files">
                {files.map((file) => (
                  <li key={file}>{file}</li>
                ))}
              </ul>
            ) : (
              <p className="quiet-text" id="selected-files">No files selected</p>
            )}
            {fileError !== undefined ? <p className="error-text" role="alert">{fileError}</p> : null}
          </div>

          {task === undefined ? (
            <p className="quiet-text task-empty">No active task</p>
          ) : (
            <article className={`task-card task-card--${task.phase}`} aria-label="Task activity">
              <div className="task-card-header">
                <div>
                  <p className="task-status">{task.phase}</p>
                  <h3>{task.action}</h3>
                </div>
                {showCancel ? (
                  <button
                    aria-label="Cancel task"
                    className="icon-button icon-button--danger"
                    disabled={task.phase === "cancelling"}
                    onClick={() => void cancelTask()}
                    title="Cancel task"
                    type="button"
                  >
                    <Square aria-hidden="true" size={16} />
                  </button>
                ) : null}
                {showResume ? (
                  <button
                    aria-label={resumeLabel}
                    className="icon-button"
                    onClick={() => void resumeTask()}
                    title={resumeLabel}
                    type="button"
                  >
                    <RotateCcw aria-hidden="true" size={16} />
                  </button>
                ) : null}
              </div>
              <div
                aria-label="Task progress"
                aria-valuemax={100}
                aria-valuemin={0}
                aria-valuenow={task.progress}
                className="progress-track"
                role="progressbar"
              >
                <span style={{ width: `${task.progress}%` }} />
              </div>
              {(task.phase === "failed" || task.phase === "interrupted") ? (
                <p className="task-warning">
                  <TriangleAlert aria-hidden="true" size={15} />
                  <span>{task.phase === "failed" ? "Task needs attention" : "Task can be resumed"}</span>
                </p>
              ) : null}
              {task.phase === "cancelled" ? (
                <p className="task-warning">
                  <Ban aria-hidden="true" size={15} />
                  <span>Task cancelled</span>
                </p>
              ) : null}
            </article>
          )}
        </div>
      </div>
    </section>
  );
}
