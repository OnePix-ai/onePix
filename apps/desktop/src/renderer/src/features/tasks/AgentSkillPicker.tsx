import {
  MAX_AGENT_SKILLS,
  type AgentSkillReferenceV1,
} from "@onepix/agent-contracts";
import type { RendererLibrarySummaryV1 } from "@onepix/contracts";
import { Puzzle, X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";

type AgentSkillLibraryApi = Pick<OnePixApi["library"], "list">;

export interface AgentSkillPickerProps {
  readonly disabled?: boolean;
  readonly libraryApi: AgentSkillLibraryApi;
  readonly onChange: (selected: readonly AgentSkillReferenceV1[]) => void;
  readonly onValidityChange?: (valid: boolean) => void;
  readonly selected: readonly AgentSkillReferenceV1[];
}

type LoadState = "error" | "idle" | "loading" | "ready";
interface PopupLayout {
  readonly left: number;
  readonly maxHeight: number;
  readonly top: number;
  readonly width: number;
}
type SelectableSkillSummary = RendererLibrarySummaryV1 & {
  readonly skill_reference: AgentSkillReferenceV1;
  readonly version: string;
};

export function AgentSkillPicker({
  disabled = false,
  libraryApi,
  onChange,
  onValidityChange,
  selected,
}: AgentSkillPickerProps): React.JSX.Element {
  const { t } = useI18n();
  const popupId = useId();
  const [open, setOpen] = useState(false);
  const [popupLayout, setPopupLayout] = useState<PopupLayout>();
  const [records, setRecords] = useState<readonly SelectableSkillSummary[]>([]);
  const [state, setState] = useState<LoadState>("idle");
  const popupRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const load = useCallback(async (): Promise<void> => {
    setState("loading");
    try {
      const page = await libraryApi.list({
        kind: "skill",
        limit: 100,
        offset: 0,
        status: "active",
      });
      setRecords(selectableSkillSummaries(page.items));
      setState("ready");
    } catch {
      setRecords([]);
      setState("error");
    }
  }, [libraryApi]);

  useEffect(() => {
    if (state === "idle" && (open || selected.length > 0)) void load();
  }, [load, open, selected.length, state]);

  const close = useCallback((restoreFocus: boolean): void => {
    setOpen(false);
    setPopupLayout(undefined);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    const update = (): void => {
      const popup = popupRef.current;
      const trigger = triggerRef.current;
      if (popup === null || trigger === null) return;
      const gap = 8;
      const margin = 16;
      const maximumHeight = 420;
      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;
      const triggerRect = trigger.getBoundingClientRect();
      const width = Math.min(360, Math.max(0, viewportWidth - (margin * 2)));
      const maximumLeft = Math.max(margin, viewportWidth - margin - width);
      const left = Math.min(maximumLeft, Math.max(margin, triggerRect.right - width));
      const availableAbove = Math.max(0, triggerRect.top - gap - margin);
      const availableBelow = Math.max(0, viewportHeight - triggerRect.bottom - gap - margin);
      const naturalHeight = Math.min(maximumHeight, popup.scrollHeight);
      const opensAbove = availableAbove >= Math.min(naturalHeight, 160) ||
        availableAbove >= availableBelow;
      const maxHeight = Math.min(
        maximumHeight,
        opensAbove ? availableAbove : availableBelow,
      );
      const renderedHeight = Math.min(naturalHeight, maxHeight);
      const top = opensAbove
        ? triggerRect.top - gap - renderedHeight
        : triggerRect.bottom + gap;
      setPopupLayout({ left, maxHeight, top, width });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open, records.length, state]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      close(true);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [close, open]);

  useEffect(() => {
    if (disabled && open) close(false);
  }, [close, disabled, open]);

  const available = useMemo(
    () => new Map(records.map((record) => [skillIdentity(record.skill_reference), record])),
    [records],
  );
  const selectionValid = selected.length === 0 || (
    state === "ready" && selected.every((reference) =>
      available.has(skillIdentity(reference))
    )
  );

  useEffect(() => {
    onValidityChange?.(selectionValid);
  }, [onValidityChange, selectionValid]);

  const toggle = useCallback((record: SelectableSkillSummary): void => {
    const reference = record.skill_reference;
    const identity = skillIdentity(reference);
    if (selected.some((candidate) => skillIdentity(candidate) === identity)) {
      onChange(selected.filter((candidate) => skillIdentity(candidate) !== identity));
      return;
    }
    if (selected.length < MAX_AGENT_SKILLS) onChange([...selected, reference]);
  }, [onChange, selected]);

  const remove = useCallback((reference: AgentSkillReferenceV1): void => {
    const identity = skillIdentity(reference);
    onChange(selected.filter((candidate) => skillIdentity(candidate) !== identity));
  }, [onChange, selected]);

  return (
    <div className="agent-skill-picker">
      <button
        aria-controls={popupId}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="agent-attachment-button"
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
        ref={triggerRef}
        title={t("agent.skillPicker.add")}
        type="button"
      >
        <Puzzle aria-hidden="true" size={16} />
        {t("agent.skillPicker.add")}
      </button>

      {selected.length > 0 ? (
        <div aria-label={t("agent.skillPicker.selected")} className="agent-skill-tags">
          {selected.map((reference) => {
            const record = available.get(skillIdentity(reference));
            const unavailable = state === "ready" && record === undefined;
            const label = record?.display_name ?? reference.id;
            return (
              <span className="agent-skill-tag" key={skillIdentity(reference)}>
                <span>
                  {label} · {reference.version}
                  {unavailable ? ` · ${t("agent.skillPicker.unavailable")}` : ""}
                </span>
                <button
                  aria-label={t("agent.skillPicker.remove", { name: label })}
                  className="icon-button"
                  disabled={disabled}
                  onClick={() => remove(reference)}
                  type="button"
                >
                  <X aria-hidden="true" size={14} />
                </button>
              </span>
            );
          })}
        </div>
      ) : null}

      {open ? createPortal(
        <div
          className="agent-skill-picker__backdrop"
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) close(true);
          }}
        >
          <div
            aria-label={t("agent.skillPicker.label")}
            className="agent-skill-picker__popup"
            id={popupId}
            ref={popupRef}
            role="dialog"
            style={popupLayout === undefined
              ? { visibility: "hidden" }
              : popupLayout}
          >
            <div className="agent-skill-picker__heading">
              <strong>{t("agent.skillPicker.label")}</strong>
              <button
                aria-label={t("common.close")}
                className="icon-button"
                onClick={() => close(true)}
                type="button"
              >
                <X aria-hidden="true" size={14} />
              </button>
            </div>
            {state === "loading" || state === "idle" ? (
              <p className="quiet-text" role="status">{t("agent.skillPicker.loading")}</p>
            ) : state === "error" ? (
              <div className="agent-skill-picker__state">
                <p className="error-text" role="alert">{t("agent.skillPicker.error")}</p>
                <button className="secondary-button" onClick={() => void load()} type="button">
                  {t("common.retry")}
                </button>
              </div>
            ) : records.length === 0 ? (
              <p className="quiet-text">{t("agent.skillPicker.empty")}</p>
            ) : (
              <div className="agent-skill-picker__choices">
                {records.map((record) => {
                  const identity = skillIdentity(record.skill_reference);
                  const checked = selected.some((candidate) =>
                    skillIdentity(candidate) === identity
                  );
                  return (
                    <label key={identity}>
                      <input
                        checked={checked}
                        disabled={disabled || (!checked && selected.length >= MAX_AGENT_SKILLS)}
                        onChange={() => toggle(record)}
                        type="checkbox"
                      />
                      <span>{record.display_name}</span>
                      <small>{record.version}</small>
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        </div>,
        document.body,
      ) : null}
    </div>
  );
}

function skillIdentity(reference: {
  readonly id: string;
  readonly version?: string | undefined;
}): string {
  return `${reference.id}@${reference.version ?? ""}`;
}

function selectableSkillSummaries(
  records: readonly unknown[],
): readonly SelectableSkillSummary[] {
  const selected = new Map<string, SelectableSkillSummary>();
  for (const record of records) {
    if (!isSelectableSkillSummary(record)) continue;
    const identity = skillIdentity(record.skill_reference);
    if (!selected.has(identity)) selected.set(identity, record);
  }
  return [...selected.values()].sort((left, right) =>
    left.display_name.localeCompare(right.display_name) ||
    skillIdentity(left).localeCompare(skillIdentity(right))
  );
}

function isSelectableSkillSummary(
  value: unknown,
): value is SelectableSkillSummary {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Partial<RendererLibrarySummaryV1>;
  return record.kind === "skill" &&
    record.status === "active" &&
    typeof record.id === "string" &&
    record.id.length > 0 &&
    typeof record.display_name === "string" &&
    record.display_name.length > 0 &&
    typeof record.version === "string" &&
    record.version.length > 0 &&
    record.skill_reference !== undefined &&
    typeof record.skill_reference.id === "string" &&
    record.skill_reference.id.length > 0 &&
    typeof record.skill_reference.version === "string" &&
    record.skill_reference.version === record.version;
}
