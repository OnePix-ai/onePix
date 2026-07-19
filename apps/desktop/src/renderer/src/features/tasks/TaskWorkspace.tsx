import { Ban, FileVideo, FolderOpen, RotateCcw, Square, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import type { TaskEvent } from "../../../../preload/api.js";
import { TemplatePreview } from "../templates/TemplatePreview.js";

type Api = Window["onePix"];
type TaskPhase =
  | "cancelling"
  | "cancelled"
  | "completed"
  | "failed"
  | "interrupted"
  | "resuming"
  | "running"
  | "starting";

interface ActiveTask {
  action: string;
  id: string;
  phase: TaskPhase;
  progress: number;
}

interface SubscriptionOwner {
  dispose: (() => void) | undefined;
  disposeRequested: boolean;
  disposed: boolean;
  readonly id: string;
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

function isFinalPhase(phase: TaskPhase): boolean {
  return phase === "cancelled" || phase === "completed";
}

function acceptsEvent(current: TaskPhase, incoming: TaskPhase): boolean {
  if (isFinalPhase(current)) {
    return false;
  }
  if (incoming === "completed" || incoming === "cancelled") {
    return true;
  }
  if (current === "cancelling" && incoming === "running") {
    return false;
  }
  if ((current === "failed" || current === "interrupted") && incoming === "running") {
    return false;
  }
  return true;
}

export function TaskWorkspace({ api, utilityReady }: TaskWorkspaceProps): React.JSX.Element {
  const [files, setFiles] = useState<string[]>([]);
  const [fileError, setFileError] = useState<string | undefined>();
  const [selectingFiles, setSelectingFiles] = useState(false);
  const [task, setTask] = useState<ActiveTask | undefined>();
  const controlGeneration = useRef(0);
  const controlInFlight = useRef(false);
  const filesRef = useRef<string[]>([]);
  const mounted = useRef(false);
  const selectionGeneration = useRef(0);
  const startGeneration = useRef(0);
  const startInFlight = useRef(false);
  const taskOwner = useRef<SubscriptionOwner | undefined>(undefined);
  const taskRef = useRef<ActiveTask | undefined>(undefined);

  const replaceTask = useCallback((next: ActiveTask | undefined) => {
    taskRef.current = next;
    setTask(next);
  }, []);

  const tryDisposeOwner = useCallback((owner: SubscriptionOwner) => {
    if (!owner.disposeRequested || owner.disposed || owner.dispose === undefined) {
      return;
    }
    owner.disposed = true;
    const dispose = owner.dispose;
    owner.dispose = undefined;
    try {
      dispose();
    } catch {
      // Ownership is already detached, so a hostile disposer cannot reactivate it.
    }
  }, []);

  const releaseOwner = useCallback((owner: SubscriptionOwner | undefined = taskOwner.current) => {
    if (owner === undefined) {
      return;
    }
    if (taskOwner.current === owner) {
      taskOwner.current = undefined;
    }
    owner.disposeRequested = true;
    tryDisposeOwner(owner);
  }, [tryDisposeOwner]);

  const invalidateControl = useCallback(() => {
    controlGeneration.current += 1;
    controlInFlight.current = false;
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      selectionGeneration.current += 1;
      startGeneration.current += 1;
      startInFlight.current = false;
      invalidateControl();
      releaseOwner();
    };
  }, [invalidateControl, releaseOwner]);

  const selectFiles = async (): Promise<void> => {
    const generation = ++selectionGeneration.current;
    setFileError(undefined);
    setSelectingFiles(true);
    try {
      const selected = await api.dialog.selectFiles();
      if (
        mounted.current &&
        generation === selectionGeneration.current &&
        !startInFlight.current &&
        taskOwner.current === undefined
      ) {
        filesRef.current = selected;
        setFiles(selected);
      }
    } catch {
      if (mounted.current && generation === selectionGeneration.current) {
        setFileError("File selection could not be completed.");
      }
    } finally {
      if (mounted.current && generation === selectionGeneration.current) {
        setSelectingFiles(false);
      }
    }
  };

  const receiveTaskEvent = useCallback((owner: SubscriptionOwner, event: TaskEvent) => {
    const current = taskRef.current;
    if (
      !mounted.current ||
      owner.disposed ||
      owner.disposeRequested ||
      taskOwner.current !== owner ||
      current === undefined ||
      current.id !== owner.id
    ) {
      return;
    }
    const incoming = phaseFor(event.event_type);
    if (!acceptsEvent(current.phase, incoming)) {
      return;
    }
    invalidateControl();
    replaceTask({
      action: taskAction(event),
      id: owner.id,
      phase: incoming,
      progress: Math.round(event.progress * 100),
    });
    if (isFinalPhase(incoming)) {
      releaseOwner(owner);
    }
  }, [invalidateControl, releaseOwner, replaceTask]);

  const cancelAbandonedTask = useCallback((taskId: string) => {
    void api.task.cancel(taskId).catch(() => undefined);
  }, [api]);

  const startTask = async (): Promise<void> => {
    const current = taskRef.current;
    const owner = taskOwner.current;
    const ownedTaskBlocksStart =
      owner !== undefined && current !== undefined && current.id === owner.id && !isFinalPhase(current.phase);
    if (
      !utilityReady ||
      filesRef.current.length === 0 ||
      startInFlight.current ||
      ownedTaskBlocksStart
    ) {
      return;
    }

    startInFlight.current = true;
    const generation = ++startGeneration.current;
    selectionGeneration.current += 1;
    setSelectingFiles(false);
    invalidateControl();
    releaseOwner();
    const capturedFiles = [...filesRef.current];
    replaceTask({ action: "Starting task", id: current?.id ?? "pending", phase: "starting", progress: 0 });

    try {
      const result = await api.task.start({
        input: { files: capturedFiles },
        pipeline_id: "asset-based",
        pipeline_version: "1.0.0",
        schema_version: 1,
      });
      if (!mounted.current || generation !== startGeneration.current) {
        cancelAbandonedTask(result.task_id);
        return;
      }
      startInFlight.current = false;
      const nextOwner: SubscriptionOwner = {
        dispose: undefined,
        disposeRequested: false,
        disposed: false,
        id: result.task_id,
      };
      taskOwner.current = nextOwner;
      replaceTask({ action: "Task started", id: result.task_id, phase: "running", progress: 0 });
      try {
        nextOwner.dispose = api.task.subscribe(result.task_id, (event) => receiveTaskEvent(nextOwner, event));
        tryDisposeOwner(nextOwner);
      } catch {
        releaseOwner(nextOwner);
        cancelAbandonedTask(result.task_id);
        replaceTask({
          action: "Task could not be started",
          id: result.task_id,
          phase: "failed",
          progress: 0,
        });
      }
    } catch {
      if (mounted.current && generation === startGeneration.current) {
        startInFlight.current = false;
        replaceTask({
          action: "Task could not be started",
          id: current?.id ?? "unavailable",
          phase: "failed",
          progress: current?.progress ?? 0,
        });
      }
    }
  };

  const cancelTask = async (): Promise<void> => {
    const owner = taskOwner.current;
    const current = taskRef.current;
    if (
      owner === undefined ||
      current === undefined ||
      current.id !== owner.id ||
      isFinalPhase(current.phase) ||
      controlInFlight.current
    ) {
      return;
    }
    controlInFlight.current = true;
    const generation = ++controlGeneration.current;
    replaceTask({ ...current, action: "Cancelling task", phase: "cancelling" });
    try {
      await api.task.cancel(owner.id);
    } catch {
      if (
        mounted.current &&
        generation === controlGeneration.current &&
        taskOwner.current === owner &&
        taskRef.current?.id === owner.id &&
        !isFinalPhase(taskRef.current.phase)
      ) {
        replaceTask({ ...taskRef.current, action: "Task control failed", phase: "failed" });
      }
    } finally {
      if (generation === controlGeneration.current) {
        controlInFlight.current = false;
      }
    }
  };

  const resumeTask = async (): Promise<void> => {
    const owner = taskOwner.current;
    const current = taskRef.current;
    if (
      owner === undefined ||
      current === undefined ||
      current.id !== owner.id ||
      (current.phase !== "failed" && current.phase !== "interrupted") ||
      controlInFlight.current
    ) {
      return;
    }
    controlInFlight.current = true;
    const generation = ++controlGeneration.current;
    const recoveryPhase = current.phase;
    replaceTask({ ...current, action: "Resuming task", phase: "resuming" });
    try {
      await api.task.resume(owner.id);
      if (
        mounted.current &&
        generation === controlGeneration.current &&
        taskOwner.current === owner &&
        taskRef.current?.id === owner.id &&
        taskRef.current.phase === "resuming"
      ) {
        replaceTask({ ...taskRef.current, action: "Task resumed", phase: "running" });
      }
    } catch {
      if (
        mounted.current &&
        generation === controlGeneration.current &&
        taskOwner.current === owner &&
        taskRef.current?.id === owner.id &&
        !isFinalPhase(taskRef.current.phase)
      ) {
        replaceTask({ ...taskRef.current, action: "Task control failed", phase: recoveryPhase });
      }
    } finally {
      if (generation === controlGeneration.current) {
        controlInFlight.current = false;
      }
    }
  };

  const ownsRenderedTask = task !== undefined && taskOwner.current?.id === task.id;
  const startDisabled =
    !utilityReady ||
    files.length === 0 ||
    startInFlight.current ||
    task?.phase === "starting" ||
    (ownsRenderedTask && !isFinalPhase(task.phase));
  const selectDisabled = startInFlight.current || (ownsRenderedTask && !isFinalPhase(task.phase));
  const showCancel = ownsRenderedTask && (task.phase === "running" || task.phase === "cancelling");
  const showResume = ownsRenderedTask && (task.phase === "failed" || task.phase === "interrupted");
  const resumeLabel = task?.phase === "failed" ? "Retry task" : "Resume task";

  return (
    <>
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
              <p className="control-title" id="selected-files-heading">Selected files</p>
              <button
                aria-busy={selectingFiles}
                className="secondary-button"
                disabled={selectDisabled}
                onClick={() => void selectFiles()}
                type="button"
              >
                <FolderOpen aria-hidden="true" size={17} />
                <span>Select files</span>
              </button>
            </div>
            {files.length > 0 ? (
              <ul aria-labelledby="selected-files-heading" className="file-list">
                {files.map((file) => (
                  <li key={file}>{file}</li>
                ))}
              </ul>
            ) : (
              <p aria-labelledby="selected-files-heading" className="quiet-text">No files selected</p>
            )}
            {fileError !== undefined ? <p className="error-text" role="alert">{fileError}</p> : null}
          </div>

          {task === undefined ? (
            <p className="quiet-text task-empty">No active task</p>
          ) : (
            <article className={`task-card task-card--${task.phase}`} aria-label="Task activity">
              <p aria-atomic="true" aria-live="polite" className="visually-hidden">
                {task.phase}: {task.action}
              </p>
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
              <progress
                aria-label="Task progress"
                className="task-progress"
                max={100}
                value={task.progress}
              />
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
      <TemplatePreview api={api} utilityReady={utilityReady} />
    </>
  );
}
