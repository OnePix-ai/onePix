import type { CapabilitySelection } from "@onepix/application";
import type {
  DesktopBatchCreateInputV2,
  RendererCapabilityCatalog,
  TaskCreationDefaultsV1,
} from "@onepix/contracts";
import {
  defaultTaskCreationDraft,
  type TaskCreationDraftV1,
} from "@onepix/domain";
import { Play } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";
import type { MessageKey } from "../../localization/core.js";
import { CapabilityProfileSelect } from
  "../providers/CapabilityProfileSelect.js";
import { isProfileScopedVoiceSelection } from "../providers/provider-option.js";
import {
  VoiceSelect,
  useProfileVoiceSelection,
} from "../providers/VoiceSelect.js";
import {
  createBatchInput,
  type BatchCreateDraft,
} from "./batch-create-request.js";
import type { WorkspaceScopedOnePixApi } from "./task-creation-api.js";
import { safeTaskCreationDefaults } from "./task-creation-defaults.js";

type Api = WorkspaceScopedOnePixApi;
const VISUAL_CAPABILITIES = ["image", "video"] as const;

export interface BatchCreateFormProps {
  readonly active: boolean;
  readonly api: Api;
  readonly initialDraft?: Extract<TaskCreationDraftV1, { readonly kind: "batch" }>;
  readonly capabilityCatalog: RendererCapabilityCatalog;
  readonly capabilityCatalogLoading: boolean;
  readonly onStartFailed: (input: DesktopBatchCreateInputV2) => void;
  readonly onPlanningDefaultsChange?: (defaults: TaskCreationDefaultsV1 | undefined) => void;
  readonly onStarted: (
    batchId: string,
    input: DesktopBatchCreateInputV2,
  ) => void;
  readonly onStarting: (input: DesktopBatchCreateInputV2) => void;
  readonly utilityReady: boolean;
}

export function BatchCreateForm({
  active,
  api,
  initialDraft,
  capabilityCatalog,
  capabilityCatalogLoading,
  onPlanningDefaultsChange,
  onStartFailed,
  onStarted,
  onStarting,
  utilityReady,
}: BatchCreateFormProps): React.JSX.Element {
  const { t } = useI18n();
  const draft = initialDraft ?? defaultTaskCreationDraft("batch");
  const [error, setError] = useState<MessageKey>();
  const [maxPromptWords, setMaxPromptWords] = useState(draft.max_prompt_words);
  const [minPromptWords, setMinPromptWords] = useState(draft.min_prompt_words);
  const [narrationMaxWords, setNarrationMaxWords] = useState(
    draft.narration_max_words,
  );
  const [narrationMinWords, setNarrationMinWords] = useState(
    draft.narration_min_words,
  );
  const [nScenes, setNScenes] = useState(draft.n_scenes);
  const [starting, setStarting] = useState(false);
  const [speechSelection, setSpeechSelection] =
    useState<CapabilitySelection>();
  const [text, setText] = useState(draft.topics);
  const [textSelection, setTextSelection] = useState<CapabilitySelection>();
  const [titlePrefix, setTitlePrefix] = useState(draft.title_prefix);
  const [visualSelection, setVisualSelection] =
    useState<CapabilitySelection>();
  const mounted = useRef(false);
  const startGeneration = useRef(0);
  const startInFlight = useRef(false);
  const voice = useProfileVoiceSelection(
    api.providers,
    speechSelection,
    isProfileScopedVoiceSelection(capabilityCatalog.entries, speechSelection),
  );

  const planningDefaults = useMemo<TaskCreationDefaultsV1 | undefined>(() =>
    safeTaskCreationDefaults({
      capability_defaults: {
        ...(speechSelection === undefined ? {} : {
          speech: { selection: speechSelection },
        }),
        ...(textSelection === undefined ? {} : {
          text: { selection: textSelection },
        }),
        ...(visualSelection === undefined ? {} : {
          visual: { selection: visualSelection },
        }),
      },
      draft: {
        kind: "batch",
        max_prompt_words: maxPromptWords,
        min_prompt_words: minPromptWords,
        n_scenes: nScenes,
        narration_max_words: narrationMaxWords,
        narration_min_words: narrationMinWords,
        title_prefix: titlePrefix,
        topics: text,
      },
      schema_version: 1,
      ...(voice.voiceId === undefined ? {} : { voice_id: voice.voiceId }),
    }), [
      maxPromptWords,
      minPromptWords,
      narrationMaxWords,
      narrationMinWords,
      nScenes,
      speechSelection,
      text,
      textSelection,
      titlePrefix,
      visualSelection,
      voice.voiceId,
    ]);
  useEffect(() => {
    onPlanningDefaultsChange?.(planningDefaults);
  }, [onPlanningDefaultsChange, planningDefaults]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      startGeneration.current += 1;
      startInFlight.current = false;
    };
  }, []);

  const controlsDisabled = active || starting;

  const submit = async (): Promise<void> => {
    if (active || startInFlight.current || !utilityReady) return;
    if (
      textSelection === undefined ||
      speechSelection === undefined ||
      voice.blocking ||
      visualSelection === undefined
    ) {
      setError("tasks.error.workflowUnavailable");
      return;
    }

    let input: DesktopBatchCreateInputV2;
    try {
      const visual: BatchCreateDraft["visual"] = {
        ...visualSelection,
        max_prompt_words: maxPromptWords,
        min_prompt_words: minPromptWords,
      };
      input = createBatchInput({
        catalog: capabilityCatalog.entries,
        narrationMaxWords,
        narrationMinWords,
        nScenes,
        speech: speechSelection.workflow_id === undefined
          ? {
              mode: "direct",
              selection: speechSelection,
              ...(voice.voiceId === undefined ? {} : { voice_id: voice.voiceId }),
            }
          : {
              mode: "workflow",
              selection: speechSelection,
              ...(voice.voiceId === undefined ? {} : { voice_id: voice.voiceId }),
            },
        text,
        textSelection,
        titlePrefix,
        visual,
        voiceAuthority: voice.authority,
      });
    } catch {
      setError("tasks.batch.error.values");
      return;
    }

    setError(undefined);
    const generation = ++startGeneration.current;
    startInFlight.current = true;
    setStarting(true);
    onStarting(input);
    try {
      const started = await api.batch.start(input);
      if (!mounted.current || generation !== startGeneration.current) {
        void api.batch.cancel(started.batch_id).catch(() => undefined);
        return;
      }
      onStarted(started.batch_id, input);
    } catch {
      if (mounted.current && generation === startGeneration.current) {
        onStartFailed(input);
      }
    } finally {
      if (generation === startGeneration.current) {
        startInFlight.current = false;
        if (mounted.current) setStarting(false);
      }
    }
  };

  return (
    <form
      className="batch-create-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="batch-create-grid">
        <label className="field-label batch-topics-field">
          <span>{t("tasks.batch.topics")}</span>
          <textarea
            disabled={controlsDisabled}
            onChange={(event) => setText(event.currentTarget.value)}
            rows={6}
            value={text}
          />
        </label>
        <label className="field-label">
          <span>{t("tasks.batch.titlePrefix")}</span>
          <input
            disabled={controlsDisabled}
            onChange={(event) => setTitlePrefix(event.currentTarget.value)}
            type="text"
            value={titlePrefix}
          />
        </label>
        <NumberField disabled={controlsDisabled} label={t("tasks.scenes")} max={100} min={1} onChange={setNScenes} value={nScenes} />
        <NumberField disabled={controlsDisabled} label={t("tasks.batch.narrationMinimumWords")} max={10_000} min={0} onChange={setNarrationMinWords} value={narrationMinWords} />
        <NumberField disabled={controlsDisabled} label={t("tasks.batch.narrationMaximumWords")} max={10_000} min={0} onChange={setNarrationMaxWords} value={narrationMaxWords} />
        <CapabilityProfileSelect
          capability="text"
          defaultSelection={capabilityCatalog.defaults.text}
          disabled={controlsDisabled || capabilityCatalogLoading}
          entries={capabilityCatalog.entries}
          label={`${t("tasks.batch.topics")} provider`}
          onChange={setTextSelection}
          value={textSelection}
        />
        <CapabilityProfileSelect
          capability="speech"
          defaultSelection={capabilityCatalog.defaults.speech}
          disabled={controlsDisabled || capabilityCatalogLoading}
          entries={capabilityCatalog.entries}
          label={t("tasks.speech")}
          onChange={setSpeechSelection}
          value={speechSelection}
        />
        <VoiceSelect
          disabled={controlsDisabled}
          errorLabel={t("providers.voiceCatalogUnavailable")}
          label={t("tasks.avatar.voice")}
          loadingLabel={t("common.loading")}
          staleLabel={t("providers.voiceCatalogStale")}
          state={voice}
        />
        <CapabilityProfileSelect
          capability={VISUAL_CAPABILITIES}
          disabled={controlsDisabled || capabilityCatalogLoading}
          entries={capabilityCatalog.entries}
          label={t("tasks.visual")}
          onChange={setVisualSelection}
          value={visualSelection}
        />
      </div>

      <details className="advanced-disclosure">
        <summary>{t("common.advanced")}</summary>
        <div className="advanced-grid">
          <NumberField disabled={controlsDisabled} label={t("tasks.minimumPromptWords")} max={10_000} min={0} onChange={setMinPromptWords} value={minPromptWords} />
          <NumberField disabled={controlsDisabled} label={t("tasks.maximumPromptWords")} max={10_000} min={0} onChange={setMaxPromptWords} value={maxPromptWords} />
        </div>
      </details>

      <p className="quiet-text">{t("creation.directAuthorization")}</p>
      <div className="quick-create-actions">
        {error === undefined ? null : <p className="error-text" role="alert">{t(error)}</p>}
        <button className="action-button" disabled={!utilityReady || capabilityCatalogLoading || textSelection === undefined || speechSelection === undefined || voice.blocking || visualSelection === undefined || controlsDisabled} type="submit">
          <Play aria-hidden="true" size={17} />
          <span>{t("tasks.batch.create")}</span>
        </button>
      </div>
    </form>
  );
}

function NumberField({
  disabled,
  label,
  max,
  min,
  onChange,
  value,
}: {
  readonly disabled: boolean;
  readonly label: string;
  readonly max: number;
  readonly min: number;
  readonly onChange: (value: number) => void;
  readonly value: number;
}): React.JSX.Element {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  return (
    <label className="field-label">
      <span>{label}</span>
      <input
        disabled={disabled}
        max={max}
        min={min}
        onBlur={() => setDraft(String(value))}
        onChange={(event) => {
          setDraft(event.currentTarget.value);
          const next = event.currentTarget.valueAsNumber;
          if (Number.isFinite(next)) onChange(next);
        }}
        type="number"
        value={draft}
      />
    </label>
  );
}
