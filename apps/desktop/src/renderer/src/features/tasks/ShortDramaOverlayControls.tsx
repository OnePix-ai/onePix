import { useState } from "react";
import { fitInheritedOverlayCopy, overlappingCharacterOverlays, shotOverlayCopyLimits, shotOverlaysSchema, type ShotOverlay, type VideoCreationDocumentV2 } from "@onepix/domain";
import type { TaskSessionDetailViewV1 } from "@onepix/contracts";
import { useI18n } from "../../localization/LocaleProvider.js";

type Shot = VideoCreationDocumentV2["shots"][number];
type Role = NonNullable<TaskSessionDetailViewV1["creation_production"]>["roles"][number];
type EpisodePresentation = NonNullable<TaskSessionDetailViewV1["creation_production"]>["episode_presentation"];
type EpisodeCue = Exclude<ShotOverlay, { kind: "character" }>;
type CharacterCue = Extract<ShotOverlay, { kind: "character" }>;
type SaveOverlays = (shotId: string, overlays: ShotOverlay[]) => void;

function replaceCue(overlays: readonly ShotOverlay[], cue: ShotOverlay) {
  return overlays.some(previous => previous.id === cue.id)
    ? overlays.map(previous => previous.id === cue.id ? cue : previous)
    : [...overlays, cue];
}

function useOverlaySave(shot: Shot, save: SaveOverlays) {
  const [invalid, setInvalid] = useState(false);
  const overlays = shot.overlays ?? [];
  return {
    overlays,
    invalid,
    commit(next: ShotOverlay[]) {
      const parsed = shotOverlaysSchema.safeParse(next);
      if (!parsed.success || parsed.data.some(cue => cue.start_frame + cue.duration_frames > shot.duration_frames)) {
        setInvalid(true);
        return;
      }
      setInvalid(false);
      if (JSON.stringify(parsed.data) !== JSON.stringify(overlays)) save(shot.id, parsed.data);
    },
  };
}

function SecondsInput({ label, frames, rate, minimum, maximum, save }: {
  label: string; frames: number; rate: number; minimum: number; maximum: number; save: (frames: number) => void;
}) {
  const seconds = (value: number) => Number((value / rate).toFixed(3));
  return <label>{label}<input type="number" inputMode="decimal" min={seconds(minimum)} max={seconds(maximum)} step="any"
    defaultValue={seconds(frames)} onBlur={event => {
      const value = event.currentTarget.valueAsNumber;
      if (Number.isFinite(value) && value >= 0) save(Math.round(value * rate));
      else event.currentTarget.value = String(seconds(frames));
    }} /></label>;
}

function EpisodeTitle({ kind, shot, rate, fallbackTitle, fallbackEpisodeNumber, save }: {
  kind: "opening" | "ending"; shot: Shot; rate: number; fallbackTitle: string;
  fallbackEpisodeNumber: number | undefined; save: SaveOverlays;
}) {
  const { t } = useI18n();
  const { overlays, invalid, commit } = useOverlaySave(shot, save);
  const existing = overlays.find((cue): cue is EpisodeCue => cue.kind === kind);
  const other = overlays.find(cue => cue.kind === (kind === "opening" ? "ending" : "opening"));
  const available = kind === "opening" ? (other?.start_frame ?? shot.duration_frames)
    : shot.duration_frames - (other?.duration_frames ?? 0);
  const maximum = Math.min(3600, available);
  const saveCue = (cue: EpisodeCue) => commit(replaceCue(overlays, cue));
  const toggle = (enabled: boolean) => {
    if (!enabled) {
      commit(overlays.filter(cue => cue.kind !== kind));
      return;
    }
    const duration_frames = Math.min(maximum, Math.max(1, Math.round(2 * rate)));
    const common = { id: kind, series_title: fallbackTitle, ...(fallbackEpisodeNumber === undefined ? {} : { episode_number: fallbackEpisodeNumber }), duration_frames };
    saveCue(kind === "opening" ? { ...common, kind, start_frame: 0 } : { ...common, kind, start_frame: shot.duration_frames - duration_frames });
  };
  return <div>
    <label className="creation-overlay-toggle"><input type="checkbox" checked={Boolean(existing)} disabled={!existing && maximum < 1} onChange={event => toggle(event.currentTarget.checked)} />{t(kind === "opening" ? "creation.work.dramaOpening" : "creation.work.dramaEnding")}</label>
    {existing && <div className="creation-overlay-fields">
      <label>{t(kind === "opening" ? "creation.work.dramaOpeningTitle" : "creation.work.dramaEndingTitle")}<input type="text" maxLength={shotOverlayCopyLimits.seriesTitle} defaultValue={existing.series_title}
        onBlur={event => saveCue({ ...existing, series_title: event.currentTarget.value.trim() })} /></label>
      <label>{t("creation.work.dramaEpisodeNumber")}<input type="number" min={1} step={1} defaultValue={existing.episode_number}
        onBlur={event => {
          const { episode_number: _oldNumber, ...cue } = existing;
          saveCue(event.currentTarget.value ? { ...cue, episode_number: event.currentTarget.valueAsNumber } : cue);
        }} /></label>
      <SecondsInput label={t("creation.work.dramaDurationSeconds")} frames={existing.duration_frames} rate={rate} minimum={1} maximum={maximum}
        save={duration_frames => saveCue({ ...existing, duration_frames, start_frame: kind === "opening" ? 0 : shot.duration_frames - duration_frames })} />
    </div>}
    {invalid && <p role="alert">{t("creation.work.dramaInvalidOverlay")}</p>}
  </div>;
}

export function ShortDramaTitles({ document, displayTitle, episodePresentation, disabled, save }: {
  document: VideoCreationDocumentV2; displayTitle: string; episodePresentation: EpisodePresentation; disabled: boolean; save: SaveOverlays;
}) {
  const { t } = useI18n();
  const first = document.shots[0], last = document.shots.at(-1);
  if (!first || !last) return null;
  const initialTitle = fitInheritedOverlayCopy(episodePresentation?.series_title.trim() || document.brief.title.trim() || displayTitle, shotOverlayCopyLimits.seriesTitle);
  const opening = document.shots.find(shot => shot.overlays?.some(cue => cue.kind === "opening"));
  const ending = document.shots.find(shot => shot.overlays?.some(cue => cue.kind === "ending"));
  const existingEpisode = (opening?.overlays?.find(cue => cue.kind === "opening") ?? ending?.overlays?.find(cue => cue.kind === "ending"));
  const rate = document.brief.output.fps.numerator / document.brief.output.fps.denominator;
  const fallbackTitle = existingEpisode?.series_title ?? initialTitle;
  const fallbackEpisodeNumber = existingEpisode?.episode_number ?? episodePresentation?.episode_number;
  return <fieldset className="creation-overlay-panel" disabled={disabled}>
    <legend>{t("creation.work.dramaTitles")}</legend>
    <EpisodeTitle key={`opening:${document.revision}`} kind="opening" shot={opening ?? first} rate={rate} fallbackTitle={fallbackTitle} fallbackEpisodeNumber={fallbackEpisodeNumber} save={save} />
    <EpisodeTitle key={`ending:${document.revision}`} kind="ending" shot={ending ?? last} rate={rate} fallbackTitle={fallbackTitle} fallbackEpisodeNumber={fallbackEpisodeNumber} save={save} />
  </fieldset>;
}

export function ShotCharacterIntroductions({ shot, roles, output, disabled, save }: {
  shot: Shot; roles: readonly Role[]; output: VideoCreationDocumentV2["brief"]["output"]; disabled: boolean; save: SaveOverlays;
}) {
  const { t } = useI18n();
  const { overlays, invalid, commit } = useOverlaySave(shot, save);
  const rate = output.fps.numerator / output.fps.denominator;
  const current = overlays.filter(cue => cue.kind === "character");
  const visible = roles.filter(role => shot.performance?.visible_instance_ids.includes(role.instance_id) || current.some(cue => cue.role_id === role.id));

  return <>
    {visible.map(role => {
      const cue = current.find(cue => cue.role_id === role.id);
      const saveCue = (next: CharacterCue) => commit(replaceCue(overlays, next));
      const toggle = (enabled: boolean) => {
        if (!enabled) {
          commit(overlays.filter(overlay => overlay.kind !== "character" || overlay.role_id !== role.id));
          return;
        }
        const next: CharacterCue = { id: `character_${role.id}`, kind: "character", role_id: role.id, name: fitInheritedOverlayCopy(role.name, shotOverlayCopyLimits.characterName), placement: "left", start_frame: 0,
          duration_frames: Math.min(shot.duration_frames, Math.max(1, Math.round(2 * rate))) };
        if (current.some(previous => overlappingCharacterOverlays(previous, next))) next.placement = "right";
        saveCue(next);
      };
      return <fieldset className="creation-overlay-panel" key={role.id} disabled={disabled}>
        <label className="creation-overlay-toggle"><input type="checkbox" checked={Boolean(cue)} onChange={event => toggle(event.currentTarget.checked)} />{t("creation.work.dramaCharacter", { name: role.name })}</label>
        {cue && <div className="creation-overlay-fields">
          <label>{t("creation.work.dramaCharacterName")}<input type="text" maxLength={shotOverlayCopyLimits.characterName} defaultValue={cue.name}
            onBlur={event => saveCue({ ...cue, name: event.currentTarget.value.trim() })} /></label>
          <label>{t("creation.work.dramaCharacterIdentity")}<input type="text" maxLength={shotOverlayCopyLimits.characterIdentity} defaultValue={cue.identity}
            onBlur={event => {
              const { identity: _oldIdentity, ...rest } = cue;
              const identity = event.currentTarget.value.trim();
              saveCue(identity ? { ...rest, identity } : rest);
            }} /></label>
          <label>{t("creation.work.dramaCharacterBackground")}<input type="text" maxLength={shotOverlayCopyLimits.characterBackground} defaultValue={cue.background}
            onBlur={event => {
              const { background: _oldBackground, ...rest } = cue;
              const background = event.currentTarget.value.trim();
              saveCue(background ? { ...rest, background } : rest);
            }} /></label>
          <label>{t("creation.work.dramaCharacterPlacement")}<select value={cue.placement}
            onChange={event => saveCue({ ...cue, placement: event.currentTarget.value === "right" ? "right" : "left" })}>
            <option value="left">{t("creation.work.dramaCharacterLeft")}</option><option value="right">{t("creation.work.dramaCharacterRight")}</option>
          </select></label>
          <SecondsInput label={t("creation.work.dramaStartSeconds")} frames={cue.start_frame} rate={rate} minimum={0} maximum={shot.duration_frames - cue.duration_frames}
            save={start_frame => saveCue({ ...cue, start_frame })} />
          <SecondsInput label={t("creation.work.dramaDurationSeconds")} frames={cue.duration_frames} rate={rate} minimum={1} maximum={Math.min(3600, shot.duration_frames - cue.start_frame)}
            save={duration_frames => saveCue({ ...cue, duration_frames })} />
        </div>}
      </fieldset>;
    })}
    {invalid && <p role="alert">{t("creation.work.dramaInvalidOverlay")}</p>}
  </>;
}
