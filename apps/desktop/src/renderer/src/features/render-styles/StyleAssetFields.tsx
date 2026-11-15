import { useEffect, useState } from "react";
import { styleParameterEffects,sameResourceRevision, defaultStyleBrand, defaultStyleLayout, titleFontIdSchema, type StyleAssetBodyV2, type StyleComponentType, type ResourceDescriptor, type ResourceRevisionRef, type ResourceCatalogCursor, type ResourceScope } from "@onepix/domain";
import { useI18n } from "../../localization/LocaleProvider.js";
import { settingsCall, type ResourceSettingsProps } from "../libraries/ResourceSettingsData.js";

interface Props { readonly body: StyleAssetBodyV2; readonly disabled: boolean; readonly api: ResourceSettingsProps["api"]; readonly scope: ResourceScope; readonly onChange: (body: StyleAssetBodyV2) => void }
const identity = (value: ResourceRevisionRef) => JSON.stringify([value.kind,value.id,value.scope,value.revision,value.digest]);
const preferred = { importance: "preferred" as const, mechanisms: ["prompt-guidance" as const] };

/** Type-specific controls remain inside the existing detail form. Sources contain data only. */
export function StyleAssetFields({ body, disabled, api, scope, onChange }: Props) {
  const { t } = useI18n();
  const [candidates, setCandidates] = useState<ResourceDescriptor[]>([]), [error, setError] = useState<string>();
  useEffect(() => {
    if (body.style_type !== "preset") return;
    let stopped = false;
    void (async () => {
      const items: ResourceDescriptor[] = []; let cursor: ResourceCatalogCursor | undefined;
      for (let page = 0; page < 128; page++) {
        const result = await settingsCall(api, scope, { kind: "list", resource_kind: "style", query: "", lifecycle: "live", ...(cursor ? { cursor } : {}) });
        if (stopped) return;
        if (result.kind !== "list") throw Error("Style component catalog is unavailable");
        items.push(...result.page.items); if (!result.page.next_cursor) { setCandidates(items); return; }
        cursor = result.page.next_cursor;
      }
      throw Error("Style component catalog exceeds the bounded page limit");
    })().catch(failure => { if (!stopped) setError(String(failure)); });
    return () => { stopped = true; };
  }, [api, scope.kind, scope.kind === "project" ? scope.project_id : "", body.style_type]);
  const field = (label: string, content: React.ReactNode) => <label key={label}>{label}{content}</label>;
  const select = (label: string, value: string, values: readonly string[], change: (value: string) => void, inactive = false) => field(label, <select className="library-control" value={value} disabled={disabled || inactive} onChange={event => change(event.target.value)}>{values.map(value => <option key={value} value={value}>{value}</option>)}</select>);
  const number = (label: string, value: number, min: number, max: number, step: number, change: (value: number) => void) => field(label, <input className="library-control" type="number" value={value} min={min} max={max} step={step} disabled={disabled} onChange={event => change(Number(event.target.value))} />);
  const text = (label: string, value: string, change: (value: string) => void) => field(label, <input className="library-control" value={value} maxLength={2048} disabled={disabled} onChange={event => change(event.target.value)} />);
  const titleFont = (style: Extract<StyleAssetBodyV2, { style_type: "layout" | "preset" }>) => field(t("styleAssets.titleFont"),
    <select className="library-control" value={style.spec.title_font ?? ""} disabled={disabled} onChange={event => {
      const value = event.currentTarget.value;
      const parsed = titleFontIdSchema.safeParse(value);
      if (value && !parsed.success) return;
      const updateTitleFont = <S extends typeof style.spec>(current: S): S => {
        const next = { ...current };
        if (parsed.success) next.title_font = parsed.data;
        else delete next.title_font;
        return next;
      };
      if (style.style_type === "layout") {
        onChange({ ...style, spec: updateTitleFont(style.spec) });
      } else {
        onChange({ ...style, spec: updateTitleFont(style.spec) });
      }
    }}>
      <option value="">{t(style.style_type === "layout" ? "styleAssets.titleFontInheritBrand" : "styleAssets.titleFontInheritLayout")}</option>
      {titleFontIdSchema.options.map(id => <option key={id} value={id}>{t(`styleAssets.titleFont.${id}`)}</option>)}
    </select>);
  const policy = body.style_type === "art" || body.style_type === "camera" ? body.spec.policy : undefined;
  const setPolicy = (next: NonNullable<typeof policy>) => {
    if (body.style_type === "art") onChange({ ...body, spec: { ...body.spec, policy: next } });
    if (body.style_type === "camera") onChange({ ...body, spec: { ...body.spec, policy: next } });
  };
  return <section className="style-asset-fields" aria-label={t("styleAssets.fields")}>
    <p className="library-detail-state">{t(`styleAssets.type.${body.style_type}`)} · {t(`styleAssets.impact.${body.style_type}`)}</p>
    {body.style_type === "preset" ? <>
      <p>{t("styleAssets.pinned")}</p>
      {(["layout", "brand", "art", "camera"] as const).map(slot => {
        const ref = body.spec[slot], options = candidates.filter(value => value.style_type === slot);
        return field(t(`styleAssets.type.${slot}`), <select className="library-control" disabled={disabled} value={ref ? identity(ref) : "none"} onChange={event => { const next = options.find(option => identity(option.ref) === event.target.value); if (slot === "layout" && !next) return; onChange({ ...body, spec: { ...body.spec, [slot]: next ? { ...next.ref, kind: "style" } : null } }); }}>
          {slot !== "layout" ? <option value="none">{t("styleAssets.none")}</option> : null}
          {ref && !options.some(value => sameResourceRevision(value.ref, ref)) ? <option value={identity(ref)}>{ref.id} @{ref.revision}</option> : null}
          {options.map(option => <option key={identity(option.ref)} value={identity(option.ref)}>{option.name} @{option.ref.revision}</option>)}
        </select>);
      })}
      {titleFont(body)}
    </> : null}
    {body.style_type === "layout" ? <>
      {select(t("styleAssets.density"), body.spec.composition.density, ["compact", "balanced", "spacious"], value => onChange({ ...body, spec: { ...body.spec, composition: { ...body.spec.composition, density: value as typeof body.spec.composition.density } } }), body.spec.mode === "fixed")}
      {body.spec.mode === "fixed" ? <p className="library-detail-state">{t("styleAssets.fixedDensity")}</p> : null}
      {select(t("styleAssets.align"), body.spec.composition.text_align, ["left", "center", "right"], value => onChange({ ...body, spec: { ...body.spec, composition: { ...body.spec.composition, text_align: value as typeof body.spec.composition.text_align } } }))}
      {number(t("styleAssets.titleSize"), body.spec.typography.title_size_px, 24, 160, 1, value => onChange({ ...body, spec: { ...body.spec, typography: { ...body.spec.typography, title_size_px: value } } }))}
      {titleFont(body)}
      {number(t("styleAssets.bodySize"), body.spec.typography.body_size_px, 18, 48, 1, value => onChange({ ...body, spec: { ...body.spec, typography: { ...body.spec.typography, body_size_px: value } } }))}
      {number(t("styleAssets.radius"), body.spec.media.corner_radius_px, 0, 64, 1, value => onChange({ ...body, spec: { ...body.spec, media: { ...body.spec.media, corner_radius_px: value } } }))}
      {select(t("styleAssets.fit"), body.spec.media.fit, ["cover", "contain"], value => onChange({ ...body, spec: { ...body.spec, media: { ...body.spec.media, fit: value as "cover" | "contain" } } }))}
      <details><summary>{t("styleAssets.logoPlacement")}</summary>
        <label><input type="checkbox" disabled={disabled} checked={body.spec.logo!==null} onChange={event=>onChange({...body,spec:{...body.spec,logo:event.target.checked?{region:{x:0.82,y:0.03,width:0.12,height:0.08},fit:"contain",opacity:1,corner_radius_px:0}:null}})}/>{t("styleAssets.showLogo")}</label>
        {body.spec.logo?(["x","y","width","height"] as const).map(key=>number(key,body.spec.logo!.region[key],0,1,0.01,value=>{if(body.spec.logo)onChange({...body,spec:{...body.spec,logo:{...body.spec.logo,region:{...body.spec.logo.region,[key]:value}}}});})):null}
      </details>
      <details><summary>{t("styleAssets.parameterEffects")}</summary>{styleParameterEffects(body.spec).filter(effect=>effect.path.startsWith("layout.")||effect.path.startsWith("brand.colors.")).map(effect=><p className="library-detail-state" key={effect.path}>{effect.path} · {effect.state} · {effect.unit} · {effect.reason}</p>)}</details>
      <details><summary>{t("styleAssets.decorations")}</summary>
        {body.spec.decorations.map((decoration, index) => <fieldset disabled={disabled} key={decoration.id}><legend>{decoration.id}</legend>
          {select(t("styleAssets.colorRole"), decoration.color, ["accent", "ink", "muted", "surface"], value => onChange({ ...body, spec: { ...body.spec, decorations: body.spec.decorations.map((item, at) => at === index ? { ...item, color: value as typeof item.color } : item) } }))}
          {number(t("styleAssets.opacity"), decoration.opacity, 0, 1, 0.05, value => onChange({ ...body, spec: { ...body.spec, decorations: body.spec.decorations.map((item, at) => at === index ? { ...item, opacity: value } : item) } }))}
          {number(t("styleAssets.border"), decoration.border_width_px, 0, 16, 1, value => onChange({ ...body, spec: { ...body.spec, decorations: body.spec.decorations.map((item, at) => at === index ? { ...item, border_width_px: value } : item) } }))}
          <button className="secondary-button library-control" type="button" onClick={() => onChange({ ...body, spec: { ...body.spec, decorations: body.spec.decorations.filter((_, at) => at !== index) } })}>{t("common.delete")}</button>
        </fieldset>)}
        <button className="secondary-button library-control" type="button" disabled={disabled || body.spec.decorations.length >= 8} onClick={() => onChange({ ...body, spec: { ...body.spec, decorations: [...body.spec.decorations, { id: `accent-${Date.now().toString(36)}`, kind: "line", region: { x: 0.06, y: 0.05, width: 0.2, height: 0.004 }, color: "accent", opacity: 1, border_color: "accent", border_width_px: 0, corner_radius_px: 0, placement: "above-media" }] } })}>{t("styleAssets.addAccent")}</button>
      </details>
    </> : null}
    {body.style_type === "brand" ? <>
      {(["accent", "ink", "muted", "surface"] as const).map(role => field(role, <input type="color" value={body.spec.colors[role]} disabled={disabled} onChange={event => onChange({ ...body, spec: { ...body.spec, colors: { ...body.spec.colors, [role]: event.target.value.toUpperCase() } } })} />))}
      <label><input type="checkbox" checked={body.spec.generation_palette} disabled={disabled} onChange={event => onChange({ ...body, spec: { ...body.spec, generation_palette: event.target.checked } })} />{t("styleAssets.paletteForGeneration")}</label>
      <p>{t("styleAssets.brandConsumers")}</p><p>{t("renderStyles.field.font")}: {body.spec.fonts.length} · {t("styleAssets.logo")}: {body.spec.logo ? body.spec.logo.id : t("styleAssets.none")}</p>
      <details><summary>{t("styleAssets.locks")}</summary>{(["colors", "fonts", "logo"] as const).map(value => <label key={value}><input type="checkbox" checked={body.spec.locked.includes(value)} disabled={disabled} onChange={event => onChange({ ...body, spec: { ...body.spec, locked: event.target.checked ? [...body.spec.locked, value] : body.spec.locked.filter(item => item !== value) } })} />{value}</label>)}</details>
    </> : null}
    {body.style_type === "art" ? <>
      {select(t("styleAssets.medium"), body.spec.medium, ["photographic", "cinematic", "illustration", "2d-animation", "3d-animation", "watercolor", "ink", "unspecified"], value => onChange({ ...body, spec: { ...body.spec, medium: value as typeof body.spec.medium } }))}
      {text(t("styleAssets.palette"), body.spec.palette, value => onChange({ ...body, spec: { ...body.spec, palette: value } }))}
      {text(t("styleAssets.texture"), body.spec.texture, value => onChange({ ...body, spec: { ...body.spec, texture: value } }))}
      {text(t("styleAssets.lighting"), body.spec.lighting, value => onChange({ ...body, spec: { ...body.spec, lighting: value } }))}
      {text(t("styleAssets.details"), body.spec.details, value => onChange({ ...body, spec: { ...body.spec, details: value } }))}
      <p>{t("styleAssets.referenceMapping")} ({body.spec.reference_images.length}/4)</p>
    </> : null}
    {body.style_type === "camera" ? <>
      {select(t("styleAssets.framing"), body.spec.framing, ["wide", "medium", "close-up", "extreme-close-up", "unspecified"], value => onChange({ ...body, spec: { ...body.spec, framing: value as typeof body.spec.framing } }))}
      {select(t("styleAssets.angle"), body.spec.angle, ["eye-level", "low", "high", "overhead", "unspecified"], value => onChange({ ...body, spec: { ...body.spec, angle: value as typeof body.spec.angle } }))}
      {text(t("styleAssets.focal"), body.spec.focal_intent, value => onChange({ ...body, spec: { ...body.spec, focal_intent: value } }))}
      {select(t("styleAssets.motion"), body.spec.motion, ["still", "pan", "tilt", "push-in", "pull-out", "tracking", "unspecified"], value => onChange({ ...body, spec: { ...body.spec, motion: value as typeof body.spec.motion } }))}
      {number(t("styleAssets.strength"), body.spec.strength, 0, 1, 0.05, value => onChange({ ...body, spec: { ...body.spec, strength: value } }))}
      {select(t("styleAssets.transition"),body.spec.transition,["unspecified","cut","crossfade"],value=>onChange({...body,spec:{...body.spec,transition:value as typeof body.spec.transition}}))}
      <p>{t("styleAssets.cameraBoundary")}</p>
    </> : null}
    {policy && (body.style_type === "art" || body.style_type === "camera") ? <details><summary>{t("styleAssets.execution")}</summary>
      {select(t("styleAssets.importance"), policy.importance, ["preferred", "required"], value => setPolicy({ ...policy, importance: value as "preferred" | "required" }))}
      {(["prompt-guidance", ...(body.style_type === "camera" ? ["local-motion" as const,"local-render" as const] : []), "reference-conditioning", "native-parameter"] as const).map(mechanism => <label key={mechanism}><input type="checkbox" checked={policy.mechanisms.includes(mechanism)} disabled={disabled || policy.mechanisms.length === 1 && policy.mechanisms.includes(mechanism)||!policy.mechanisms.includes(mechanism)&&(mechanism==="reference-conditioning"||mechanism==="native-parameter")} onChange={event => setPolicy({ ...policy, mechanisms: event.target.checked ? [...policy.mechanisms, mechanism] : policy.mechanisms.filter(value => value !== mechanism) })} />{mechanism}</label>)}
      <p>{t("styleAssets.mechanisms")}</p>
    </details> : null}
    {(body.style_type === "art" || body.style_type === "camera" || body.style_type === "preset") ? <p className="library-detail-state">{t("styleAssets.noSpecimen")}</p> : null}
    {error ? <p role="alert">{error}</p> : null}
  </section>;
}

export function emptyStyleAsset(type: StyleComponentType): StyleAssetBodyV2 {
  const base = { schema_version: 2 as const, description: "" };
  if (type === "layout") return { ...base, style_type: type, spec: structuredClone(defaultStyleLayout) };
  if (type === "brand") return { ...base, style_type: type, spec: structuredClone(defaultStyleBrand) };
  if (type === "art") return { ...base, style_type: type, spec: { schema_version: 1, medium: "photographic", palette: "", texture: "", lighting: "", details: "", reference_images: [], native_preset: null, policy: preferred } };
  return { ...base, style_type: "camera", spec: { schema_version: 1, framing: "unspecified", angle: "unspecified", focal_intent: "", motion: "still", strength: 0, pacing: "unspecified", transition: "unspecified", applies_to: ["image", "video"], policy: preferred } };
}
