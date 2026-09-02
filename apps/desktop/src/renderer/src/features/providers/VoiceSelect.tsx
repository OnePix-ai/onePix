import type { CapabilitySelection } from "@onepix/application";
import type { ProviderVoiceCatalogResult } from "@onepix/contracts";
import { voiceIdSchema, type VoiceId } from "@onepix/model-ports";
import { useEffect, useRef, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import type { SpeechVoiceAuthority } from "./voice-authority.js";

type VoiceCatalogApi = Pick<OnePixApi["providers"], "voices">;

type VoiceLoadStatus = "error" | "idle" | "loading" | "ready";

interface LoadedVoiceCatalog {
  readonly key: string;
  readonly result?: ProviderVoiceCatalogResult | undefined;
  readonly status: VoiceLoadStatus;
}

interface SelectedVoice {
  readonly key: string;
  readonly voiceId: VoiceId;
}

export interface ProfileVoiceSelectionState {
  readonly authority?: SpeechVoiceAuthority | undefined;
  readonly blocking: boolean;
  readonly result?: ProviderVoiceCatalogResult | undefined;
  readonly setVoiceId: (voiceId: string | undefined) => void;
  readonly status: VoiceLoadStatus;
  readonly voiceId?: VoiceId | undefined;
}

export interface VoiceSelectProps {
  readonly disabled?: boolean | undefined;
  readonly errorLabel?: string | undefined;
  readonly label: string;
  readonly loadingLabel?: string | undefined;
  readonly staleLabel?: string | undefined;
  readonly state: ProfileVoiceSelectionState;
}

export function useProfileVoiceSelection(
  api: VoiceCatalogApi,
  selection: CapabilitySelection | undefined,
  managed: boolean,
  initialVoiceId?: string,
  initialSelection?: CapabilitySelection,
): ProfileVoiceSelectionState {
  const key = selection === undefined ? "" : selectionKey(selection);
  const generation = useRef(0);
  const initialVoiceApplied = useRef(false);
  const [loaded, setLoaded] = useState<LoadedVoiceCatalog>({
    key: "",
    status: "idle",
  });
  const [selected, setSelected] = useState<SelectedVoice>();

  useEffect(() => {
    if (
      initialVoiceApplied.current ||
      initialVoiceId === undefined ||
      selection === undefined ||
      (initialSelection !== undefined &&
        selectionKey(initialSelection) !== selectionKey(selection))
    ) {
      return;
    }
    initialVoiceApplied.current = true;
    const parsed = voiceIdSchema.safeParse(initialVoiceId);
    if (parsed.success) setSelected({ key, voiceId: parsed.data });
  }, [initialVoiceId, initialSelection, key, selection]);

  useEffect(() => {
    const requestGeneration = ++generation.current;
    if (!managed || selection === undefined) {
      setLoaded({ key: "", status: "idle" });
      return;
    }
    setLoaded({ key, status: "loading" });
    void api.voices(selection.profile_id, selection.model_id).then(
      (result) => {
        if (requestGeneration !== generation.current) return;
        if (!matchesSelection(result, selection)) {
          setLoaded({ key, status: "error" });
          return;
        }
        setLoaded({ key, result, status: "ready" });
      },
      () => {
        if (requestGeneration === generation.current) {
          setLoaded({ key, status: "error" });
        }
      },
    );
    return () => {
      generation.current += 1;
    };
  }, [api, key, managed, selection?.model_id, selection?.profile_id, selection?.provider_id]);

  const active = loaded.key === key
    ? loaded
    : { key, status: managed ? "loading" as const : "idle" as const };
  const voiceId = selected?.key === key ? selected.voiceId : undefined;
  const authority = active.status === "ready" && active.result !== undefined &&
      selection !== undefined && voiceId !== undefined &&
      voiceAllowed(active.result, voiceId)
    ? Object.freeze({ result: active.result, selection, voice_id: voiceId })
    : undefined;

  return Object.freeze({
    ...(authority === undefined ? {} : { authority }),
    blocking: managed && (active.status !== "ready" || authority === undefined),
    ...(active.result === undefined ? {} : { result: active.result }),
    setVoiceId: (value: string | undefined) => {
      if (value === undefined || value.length === 0) {
        setSelected(undefined);
        return;
      }
      const parsed = voiceIdSchema.safeParse(value);
      setSelected(parsed.success
        ? { key, voiceId: parsed.data }
        : undefined);
    },
    status: active.status,
    ...(voiceId === undefined ? {} : { voiceId }),
  });
}

export function VoiceSelect({
  disabled = false,
  errorLabel = "—",
  label,
  loadingLabel = "…",
  staleLabel = "Stale",
  state,
}: VoiceSelectProps): React.JSX.Element | null {
  if (state.status === "idle") return null;
  const voices = state.result?.catalog?.voices ?? [];
  const stale = state.result?.catalog?.stale === true;
  const customAllowed = state.result?.custom_voice_id_allowed === true;

  if (state.status !== "ready") {
    return (
      <label className="field-label voice-field">
        <span>{label}</span>
        <select aria-label={label} disabled value="">
          <option value="">
            {state.status === "loading" ? loadingLabel : errorLabel}
          </option>
        </select>
      </label>
    );
  }

  return (
    <label className="field-label voice-field">
      <span>{label}{stale ? ` · ${staleLabel}` : ""}</span>
      {customAllowed ? (
        <>
          <input
            aria-label={label}
            disabled={disabled}
            list={`voice-options-${catalogKey(state.result)}`}
            maxLength={256}
            onChange={(event) => state.setVoiceId(event.currentTarget.value)}
            value={state.voiceId ?? ""}
          />
          <datalist id={`voice-options-${catalogKey(state.result)}`}>
            {voices.map((voice) => (
              <option key={voice.voice_id} value={voice.voice_id}>
                {voice.display_name}
              </option>
            ))}
          </datalist>
        </>
      ) : (
        <select
          aria-label={label}
          disabled={disabled || voices.length === 0}
          onChange={(event) => state.setVoiceId(event.currentTarget.value)}
          value={state.voiceId ?? ""}
        >
          <option value="">—</option>
          {voices.map((voice) => (
            <option key={voice.voice_id} value={voice.voice_id}>
              {voice.display_name}
            </option>
          ))}
        </select>
      )}
    </label>
  );
}

function matchesSelection(
  result: ProviderVoiceCatalogResult,
  selection: CapabilitySelection,
): boolean {
  const catalog = result.catalog;
  return catalog === null || (
    catalog.profile_id === selection.profile_id &&
    catalog.provider_id === selection.provider_id &&
    catalog.model_id === selection.model_id
  );
}

function voiceAllowed(
  result: ProviderVoiceCatalogResult,
  voiceId: VoiceId,
): boolean {
  return result.custom_voice_id_allowed ||
    result.catalog?.voices.some((voice) => voice.voice_id === voiceId) === true;
}

function selectionKey(selection: CapabilitySelection): string {
  return JSON.stringify([
    selection.profile_id,
    selection.provider_id,
    selection.model_id,
    selection.workflow_id ?? null,
  ]);
}

function catalogKey(result: ProviderVoiceCatalogResult): string {
  return JSON.stringify([
    result.catalog?.profile_id ?? "none",
    result.catalog?.model_id ?? "none",
  ]).replaceAll(/[^a-zA-Z0-9_-]/gu, "-");
}
