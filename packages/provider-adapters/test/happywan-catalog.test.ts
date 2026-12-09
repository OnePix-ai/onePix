import { cloneRendererSafeMetadataValue } from "@onepix/model-ports";
import { describe, expect, it } from "vitest";
import { providerTemplateById, tokenPlanManualModelDescriptor } from "../src/index.js";
import { dashScopeProductionCapability } from "../src/dashscope/production-capability.js";
import { isHappyWanWorkspaceOrigin } from "@onepix/model-ports";
import { tokenPlanProductionModel } from "../src/token-plan/production-capability.js";

describe("HappyWan production catalog", () => {
  it.each(["happywan", "happywan-prime", "happywan-prime-us"])("declares the Bailian single frame production route for %s", id => {
    const model = providerTemplateById("dashscope-media").profile_defaults.models.find(candidate => candidate.model_id === id);
    expect(model?.input_modalities).toEqual(["text", "image", "video", "audio"]);
    const route = dashScopeProductionCapability(id, model!.version)?.routes.find(candidate => candidate.id === "first-frame");
    expect(route?.output_sizes).toContainEqual({width: 1280, height: 720});
    expect(route?.duration_seconds).toContain(45);
    expect(route?.lip_sync).toBe("none");
  });

  it("declares the first-frame route on the reviewed Token Plan descriptor", () => {
    const result = tokenPlanProductionModel(tokenPlanManualModelDescriptor("happywan"));
    expect(result?.capability.routes[0]?.output_sizes).toContainEqual({width: 1280, height: 720});
  });

  it("projects only the closed generation-mode schema to the settings renderer", () => {
    const template = providerTemplateById("dashscope-media");
    expect(cloneRendererSafeMetadataValue(template)).toBeDefined();
    expect(cloneRendererSafeMetadataValue({reference_task_type: {default: "auto", enum: ["arbitrary"]}})).toBeUndefined();
    expect(cloneRendererSafeMetadataValue({reference_task_type: "sensitive-value"})).toBeUndefined();
  });

  it("pins each model to its documented workspace regions", () => {
    for (const region of ["cn-beijing", "ap-southeast-1", "ap-northeast-1", "eu-central-1", "cn-hongkong", "us-east-1"]) {
      const origin = `https://ws-alpha.${region}.maas.aliyuncs.com`;
      expect(isHappyWanWorkspaceOrigin(origin, "happywan")).toBe(true);
      expect(isHappyWanWorkspaceOrigin(origin, "happywan-prime")).toBe(true);
      expect(isHappyWanWorkspaceOrigin(origin, "happywan-prime-us")).toBe(region === "us-east-1");
    }
    for (const origin of ["https://dashscope.aliyuncs.com", "https://token-plan.cn-beijing.maas.aliyuncs.com", "https://ws-alpha.cn-beijing.maas.aliyuncs.com:443"]) {
      expect(isHappyWanWorkspaceOrigin(origin, "happywan")).toBe(false);
    }
  });
});
