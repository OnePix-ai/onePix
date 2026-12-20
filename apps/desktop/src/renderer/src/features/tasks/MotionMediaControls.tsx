import type { ImageToVideoCapabilityEntry } from "@onepix/contracts";
import { happyWanMediaRoles, motionMediaKind, type ImageToVideoInputV2 } from "@onepix/application";
import { type BailianPartnerVideo, happyWanDurations, happyWanRatios, happyWanTaskTypes, happyWanResolutions, videoGenerationMediaUrlSchema } from "@onepix/domain";
import { useEffect, useState } from "react";
import { useI18n } from "../../localization/LocaleProvider.js";

type Media = NonNullable<ImageToVideoInputV2["media"]>[number];
type Role = Media["kind"];
type Parameters = ImageToVideoInputV2["parameters"];
export type MotionSource = { input: Media; label: string };

interface Props {
  disabled: boolean;
  localVideo: boolean;
  happyWan: boolean;
  partner?: BailianPartnerVideo | undefined;
  wan3: boolean;
  localAudio?: boolean | undefined;
  prime?: boolean;
  modelName: string;
  mediaRoles: readonly Role[];
  options?: ImageToVideoCapabilityEntry["parameter_options"];
  allowOss: boolean;
  httpsOnly: boolean;
  sources: MotionSource[];
  parameters: Parameters;
  onSources(sources: MotionSource[]): void;
  onParameters(parameters: Parameters): void;
  onImport(role: Role): void;
  onRole(role: Role): void;
}

export function MotionMediaControls({ disabled, localVideo, sources, parameters, onSources, onParameters, onImport, onRole, happyWan, partner, wan3, localAudio, prime, modelName, mediaRoles, options, allowOss, httpsOnly }: Props) {
  const { t } = useI18n();
  const [requestedRole, setRequestedRole] = useState<Role>("first_frame");
  const [url, setUrl] = useState("");
  const [urlError, setUrlError] = useState(false);
  const fourK = prime && parameters.resolution === "4K";
  const frames = sources.some(({input}) => input.kind === "first_frame" || input.kind === "last_frame");
  const ratios = !fourK ? happyWanRatios : frames ? happyWanRatios.filter(value => value !== "16:9") : [...happyWanRatios, "UHD", "DCI"];
  const mode = parameters.reference_task_type;
  const isEdit = mode === "edit";
  const isExtend = mode === "extend";
  const roles: readonly Role[] = !happyWan ? mediaRoles : happyWanMediaRoles.filter(role => mode === "auto" ||
    (isExtend ? role === "reference_video" : role.startsWith("reference_")));
  const role = roles.includes(requestedRole) ? requestedRole : isEdit || isExtend ? "reference_video" : roles[0];
  useEffect(() => { if (role) onRole(role); }, [onRole, role]);
  function changeMode(value: string) {
    onParameters({ ...parameters, reference_task_type: value,
      ...(value === "edit" || value === "extend" ? { ratio: "adaptive" } : {}),
      ...(value === "edit" ? { duration: -1 } : {}) });
  }
  function changeResolution(resolution: string) {
    const next = {...parameters};
    next.resolution = resolution;
    if (resolution === "4K") {
      next.output_format = "mp4";
      if (frames && next.ratio === "16:9") next.ratio = "adaptive";
    } else {
      delete next.dynamic_range;
      if (next.ratio === "UHD" || next.ratio === "DCI") next.ratio = "adaptive";
    }
    onParameters(next);
  }
  function addUrl() {
    if (!role) return;
    const parsed = videoGenerationMediaUrlSchema.safeParse(url.trim());
    if (!parsed.success || ((!allowOss || role === "link") && parsed.data.startsWith("oss:")) || (httpsOnly && !parsed.data.startsWith("https://"))) { setUrlError(true); return; }
    setUrlError(false);
    const location = new URL(parsed.data);
    onSources([...sources, { input: { kind:role, url:parsed.data }, label:location.pathname.split("/").pop() || location.hostname }]);
    setUrl("");
  }
  function move(index: number, delta: number) {
    const next = [...sources];
    const [item] = next.splice(index, 1);
    next.splice(index + delta, 0, item!);
    onSources(next);
  }
  return <fieldset disabled={disabled} className="happywan-controls">
    <legend>{modelName}</legend>
    {role && <>
    <div className="happywan-fields">
      {happyWan && <label className="field-label">{t("tasks.happywan.mode")}
        <select value={String(mode)} onChange={event => changeMode(event.currentTarget.value)}>
          {happyWanTaskTypes.map(value => <option key={value} value={value}>{t(`tasks.happywan.${value}`)}</option>)}
        </select>
      </label>}
      <label className="field-label">{t("tasks.happywan.role")}
        <select value={role} onChange={event => setRequestedRole(event.currentTarget.value as Role)}>
          {roles.map(value => <option key={value} value={value}>{t(value === "file" ? "tasks.happywan.document" : `tasks.happywan.${value}`)}</option>)}
        </select>
      </label>
    </div>
    {happyWan && <p className="quiet-text">{t(isEdit ? "tasks.happywan.editHelp" : isExtend ? "tasks.happywan.extendHelp" : "tasks.happywan.roleHelp")}</p>}
    <div className="happywan-fields">
      {role === "link" || role === "file" ? null : wan3 && role === "reference_audio" && !localAudio
        ? <span className="quiet-text">{t("tasks.motion.hostedAudioHint")}</span>
        : motionMediaKind(role) !== "video" || localVideo
        ? <button className="secondary-button" type="button" onClick={() => onImport(role)}>{t("tasks.happywan.file")}</button>
        : <span className="quiet-text">{t("tasks.motion.hostedVideoHint")}</span>}
      <label className="field-label">{t("tasks.happywan.url")}<input value={url} onChange={event => { setUrl(event.currentTarget.value); setUrlError(false); }} /></label>
      <button className="secondary-button" type="button" disabled={!url.trim()} onClick={addUrl}>{t("tasks.happywan.add")}</button>
    </div>
    {urlError && <p role="alert">{t(httpsOnly ? "tasks.motion.httpsOnly" : "tasks.happywan.invalidUrl")}</p>}
    {sources.length > 0 && <ol>{sources.map(({ input, label }, index) => <li key={index}>
      {t(input.kind === "file" ? "tasks.happywan.document" : `tasks.happywan.${input.kind}`)} · {label}
      <button className="secondary-button" type="button" disabled={!index} onClick={() => move(index, -1)}>{t("tasks.happywan.moveUp")}</button>
      <button className="secondary-button" type="button" disabled={index === sources.length - 1} onClick={() => move(index, 1)}>{t("tasks.happywan.moveDown")}</button>
      <button className="secondary-button" type="button" onClick={() => onSources(sources.filter((_, i) => i !== index))}>{t("common.delete")}</button>
    </li>)}</ol>}
    </>}
    {partner?.negativePrompt && <label className="field-label">{t("tasks.motion.negativePrompt")}
      <input value={String(parameters.negative_prompt ?? "")} onChange={event => {
        const next = {...parameters};
        if (event.currentTarget.value === "") delete next.negative_prompt;
        else next.negative_prompt = event.currentTarget.value;
        onParameters(next);
      }} />
    </label>}
    {(wan3 || partner?.seed) && <label className="field-label">{t("tasks.motion.seed")}
      <input type="number" min={wan3 ? -1 : 0} max={2147483647} step={1} placeholder={t("tasks.motion.providerDefault")}
        value={String(parameters.seed ?? "")} onChange={event => {
          const next = {...parameters};
          if (event.currentTarget.value === "") delete next.seed;
          else next.seed = Number(event.currentTarget.value);
          onParameters(next);
        }} />
    </label>}
    {!happyWan && options && <div className="happywan-fields">
      {(["ratio","resolution","duration","generate_audio","audio","audio_setting","prompt_extend","watermark"] as const).map(key => {
        const choices = options[key];
        if (!choices?.length) return null;
        const label = key === "generate_audio" ? "audio" : key;
        return <label className="field-label" key={key}>{t(`tasks.happywan.${label}`)}
          <select value={String(parameters[key] ?? "")} onChange={event => {
            const selected = event.currentTarget.value;
            const next = {...parameters};
            const value = choices.find(option => String(option) === selected);
            if (value === undefined) delete next[key]; else next[key] = value;
            onParameters(next);
          }}>
            <option value="">{t("tasks.motion.providerDefault")}</option>
            {choices.map(option => <option key={String(option)} value={String(option)}>{typeof option === "boolean"
              ? t(option ? "tasks.motion.yes" : "tasks.motion.no")
              : key === "duration" && typeof option === "number" && option > 0 ? t("tasks.happywan.seconds", {count:option}) : String(option)}</option>)}
          </select>
        </label>;
      })}
    </div>}
    {happyWan && <><div className="happywan-fields">
      <label className="field-label">{t("tasks.happywan.ratio")}
        <select disabled={isEdit || isExtend} value={String(parameters.ratio)} onChange={e => onParameters({...parameters,ratio:e.currentTarget.value})}>
          {ratios.map(value=><option key={value} value={value}>{value === "adaptive" ? t("tasks.happywan.adaptive") : value}</option>)}
        </select>
      </label>
      <label className="field-label">{t("tasks.happywan.resolution")}
        <select value={String(parameters.resolution)} onChange={e => changeResolution(e.currentTarget.value)}>
          {(prime ? [...happyWanResolutions, "4K"] : happyWanResolutions).map(value=><option key={value}>{value}</option>)}
        </select>
      </label>
      {fourK && <label className="field-label">{t("tasks.happywan.dynamicRange")}
        <select value={String(parameters.dynamic_range ?? "sdr")} onChange={e => onParameters({...parameters,dynamic_range:e.currentTarget.value})}>
          <option value="sdr">SDR</option><option value="hdr">HDR</option>
        </select>
      </label>}
      <label className="field-label">{t("tasks.happywan.duration")}
        <select disabled={isEdit} value={Number(parameters.duration)} onChange={e => onParameters({...parameters,duration:Number(e.currentTarget.value)})}>
          {happyWanDurations.map(value=><option key={value} value={value}>{value === -1 ? t("tasks.happywan.smart") : t("tasks.happywan.seconds",{count:value})}</option>)}
        </select>
      </label>
      <label className="field-label">{t("tasks.happywan.format")}
        <select disabled={fourK} value={String(parameters.output_format)} onChange={e => onParameters({...parameters,output_format:e.currentTarget.value})}>
          <option value="mp4">MP4</option><option value="mov">MOV</option>
        </select>
      </label>
    </div>
    <div className="happywan-fields">
      {([["audio","audio"],["return_last_frame","saveFrame"],["watermark","watermark"]] as const).map(([key,label])=><label key={key}>
        <input type="checkbox" checked={parameters[key] === true} onChange={e => onParameters({...parameters,[key]:e.currentTarget.checked})}/> {t(`tasks.happywan.${label}`)}
      </label>)}
    </div></>}
  </fieldset>;
}
