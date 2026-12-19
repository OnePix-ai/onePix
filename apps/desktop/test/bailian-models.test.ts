import { describe, expect, it } from "vitest";
import { imageToVideoInputSchema } from "@onepix/application";
import { imageToVideoCapabilityEntrySchema } from "@onepix/contracts";
import { videoSourceRolesForSelection } from "@onepix/domain";
import { isProviderModelAvailableForScope } from "@onepix/model-ports";
import { createProfileFromTemplate, providerTemplateById } from "@onepix/provider-adapters";
import { loadProviderSettingsCatalog } from "../src/main/provider-settings-catalog.js";
import { sanitizeProviderProfileForRenderer } from "../src/main/provider-profile-projection.js";
import { providerProfileFieldValues, providerFieldsValid } from "../src/renderer/src/features/settings/provider-form-state.js";
import { reconstructEditableProfile } from "../src/main/provider-settings-service.js";

const profile_id = "provider_profile_01j00000000000000000000000" as const;
const workspace = "https://ws-alpha.cn-beijing.maas.aliyuncs.com";
const media = createProfileFromTemplate({ profile_id, alias: "Media", template_id: "dashscope-media" });
const chat = createProfileFromTemplate({ profile_id, alias: "Chat", template_id: "alibaba-qwen" });
const selection = { model_id: "wan3.0-video-prime", provider_id:"dashscope", profile_id };
const file = {kind: "file", url: "https://example.org/doc.pdf"};
const link = {kind: "link", url: "https://example.org/news"};
const motion = { schema_version: 2, width:1280, height:720, images: [], selection, prompt:"", media: [link] };
describe("Bailian model settings and motion commands", () => {
  it("upgrades untouched media profiles to include direct audio without restoring removed presets", () => {
    const audio = ["qwen-audio-3.0-tts-plus", "qwen-audio-3.1-asr-flash", "qwen3-asr-flash", "fun-asr-flash-2026-06-15"];
    const previous = media.models.filter(m => !m.capabilities.some(c => c === "speech" || c === "transcription"));
    const load = (models: typeof previous) => loadProviderSettingsCatalog({
      schema_version: 6, revision: 1, defaults: {}, agent_defaults: {}, profiles: [{...media, models}],
    }).profiles[0]!.models.map(m => m.model_id);
    expect(load(previous)).toEqual(expect.arrayContaining(audio));
    const edited = media.models.filter(m => m.model_id !== audio[0]);
    expect(load(edited)).toEqual(edited.map(m => m.model_id));
  });

  it("limits direct audio to supported workspace regions, independently from Token Plan", () => {
    const allowed = (region: string, id: string) => isProviderModelAvailableForScope({
      provider_id: "dashscope", endpoint: {origin: `https://ws-demo.${region}.maas.aliyuncs.com`},
    }, id, "agent-interactive");
    for (const id of ["qwen-audio-3.1-tts-plus", "qwen-audio-3.0-asr-flash", "fun-asr-flash-2026-06-15"]) {
      expect(allowed("cn-beijing", id)).toBe(true);
      expect(allowed("ap-southeast-1", id)).toBe(true);
      expect(allowed("cn-hongkong", id)).toBe(false);
      expect(isProviderModelAvailableForScope(media, id, "direct")).toBe(false);
    }
    expect(allowed("eu-central-1", "qwen-audio-3.1-tts-flash")).toBe(true);
    for (const id of ["qwen-audio-3.0-tts-flash", "qwen-audio-3.0-tts-plus", "qwen-audio-3.1-tts-plus"]) {
      expect(allowed("eu-central-1", id)).toBe(false);
    }
    expect(allowed("eu-central-1", "qwen-audio-3.0-asr-flash")).toBe(false);
    expect(allowed("us-east-1", "qwen3-asr-flash")).toBe(true);
    expect(allowed("us-east-1", "qwen-audio-3.1-asr-flash")).toBe(false);
    expect(allowed("ap-southeast-1", "cosyvoice-v3-flash")).toBe(false);
    expect(isProviderModelAvailableForScope({provider_id:"aliyun-token-plan", endpoint:{origin:"https://token-plan.cn-beijing.maas.aliyuncs.com"}}, "qwen-audio-3.0-tts-plus", "direct")).toBe(true);
  });
  it("offers real chat presets and both protocol paths on validated workspace domains", () => {
    const template = providerTemplateById("alibaba-qwen");
    expect(chat.models.map(m => m.model_id)).toEqual(expect.arrayContaining(["qwen-plus", "qwen4-max"]));
    const edit = (origin:string, base_path:string) => reconstructEditableProfile(chat, template, {
      alias: chat.alias, profile_id: chat.profile_id, endpoint: {origin}, config: {base_path}, model_ids: ["qwen4-max","qwen-plus","glm-5.4","qwen3.8-2.4t-a95b"],
    });
    for (const path of ["/api/v1", "/compatible-mode/v1"]) {
      const updated = edit(workspace,path);
      expect(updated.config.base_path).toBe(path);
      const projected = sanitizeProviderProfileForRenderer(updated, template);
      const fields = providerProfileFieldValues(template, projected);
      expect(fields.base_path).toBe(path);
      expect(providerFieldsValid(template, fields)).toBe(true);
      expect(projected.editable_config).not.toHaveProperty("base_path");
      expect(updated.models.filter(m=>m.capabilities.includes("vision")).map(m=>m.model_id).sort()).toEqual(["glm-5.4","qwen4-max"]);
      for (const origin of ["https://dashscope-us.aliyuncs.com","https://dashscope-intl.aliyuncs.com","https://dashscope.aliyuncs.com"]) {
        expect(edit(origin, path).endpoint.origin).toBe(origin);
      }
      for (const origin of [workspace+".example.org",workspace+"/api/v1","https://token-plan.cn-beijing.maas.aliyuncs.com"]) {
        expect(()=>edit(origin,path)).toThrow();
      }
    }
    expect(()=>edit(workspace, "/api/v2")).toThrow();
  });
  it("upgrades untouched preset lists, preserving manually selected models and old Prime settings", () => {
    const added = ["qwen-image-3.0","qwen-image-3.0-pro","qwen-image-2.1-pro","qwen-image-2.1-turbo","wan3.0-video","wan3.0-video-prime","qwen3.7-max-2026-06-08","glm-5.4","deepseek-v4.1-flash-1214"];
    const old = media.models.filter(m=>!added.includes(m.model_id) && !m.capabilities.some(c=>c==="speech"||c==="transcription")).map(m=>m.model_id === "happywan-prime" ?
      {...m,parameter_schema:media.models.find(m=>m.model_id==="happywan")!.parameter_schema}:m);
    const load = (models: typeof old) => loadProviderSettingsCatalog({schema_version:6,revision:1,defaults:{},agent_defaults:{},profiles:[{...media,models}]}).profiles[0]!.models;
    expect(load(old).map(m=>m.model_id)).toEqual(expect.arrayContaining(added));
    expect(load(old)).toEqual(media.models);
    expect(load(old.slice(1)).map(m=>m.model_id)).toEqual(old.slice(1).map(m=>m.model_id));
  });
  it.each(["wan3.0-video","wan3.0-video-prime"])("exposes %s with ordered URL inputs on workspace routes", model_id=>{
    const target = {...selection,model_id};
    expect(isProviderModelAvailableForScope(media,model_id,"direct")).toBe(false);
    expect(isProviderModelAvailableForScope({...media,endpoint:{origin:workspace}},model_id,"agent-interactive")).toBe(true);
    const media_roles = videoSourceRolesForSelection(target);
    expect(media_roles).toEqual(expect.arrayContaining(["file","link","reference_video"]));
    expect(imageToVideoCapabilityEntrySchema.safeParse({selection:target,source:"direct",display_name:model_id,media_roles}).success).toBe(true);
    const valid = (inputs: unknown[], parameters = {}) => imageToVideoInputSchema.safeParse({...motion,selection:target, media:inputs,parameters}).success;
    expect(valid([link])).toBe(true);
    expect(valid([file, {...link,kind:"reference_video"}])).toBe(true);
    expect(valid([file, link])).toBe(false);
    expect(valid([link], {prompt_extend:false})).toBe(false);
    expect(valid([link], {seed:2147483648})).toBe(false);
    expect(valid([link], {duration:31})).toBe(false);
    expect(valid([link], {duration:30, seed:-1})).toBe(true);
    expect(valid([{...link,kind:"reference_video"}], {duration:30})).toBe(false);
    expect(valid([{...link,url:"oss://dashscope-instant/path"}])).toBe(false);
    expect(valid([{...link,kind:"first_frame"},link])).toBe(false);
    expect(valid([])).toBe(false);
  });
  it("only permits the Prime 4K HDR settings in supported combinations", () => {
    const parameters = {resolution:"4K",ratio:"DCI",output_format:"mp4",dynamic_range:"hdr"};
    const valid = (model_id:string, extra = {}, inputs:unknown[]=[])=>imageToVideoInputSchema.safeParse({...motion,selection:{...selection,model_id},prompt:"scene",media:inputs,parameters:{...parameters,...extra}}).success;
    expect(valid("happywan-prime")).toBe(true);
    expect(valid("happywan-prime",{output_format:"mov"})).toBe(false);
    expect(valid("happywan-prime",{resolution:"1080P"})).toBe(false);
    expect(valid("happywan-prime",{},[{...link,kind:"first_frame"}])).toBe(false);
    expect(valid("happywan-prime-us")).toBe(false);
    expect(valid("happywan")).toBe(false);
  });
});
