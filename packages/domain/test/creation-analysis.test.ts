import {expect,it} from "vitest";
import {creationAuthorizationSchema} from "../src/creation-policy.js";
it("admits explicitly requested bounded source analysis beside creation capabilities",()=>{
 const authorization={schema_version:1,execution_policy:{mode:"direct"},capabilities:["creation.compose","asset.analysis"],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed"}},analysis:{schema_version:1,modes:["vision","transcription","document","video"],limits:{max_source_bytes:20971520,max_frames:12,max_pages:12,max_text_bytes:262144,max_duration_ms:30000,max_provider_calls:12,max_output_tokens:8192}}};
 expect(creationAuthorizationSchema.safeParse(authorization).success).toBe(true);
 expect(creationAuthorizationSchema.safeParse({...authorization,analysis:{...authorization.analysis,limits:{...authorization.analysis.limits,max_frames:13}}}).success).toBe(false);
 expect(creationAuthorizationSchema.safeParse({...authorization,analysis:undefined}).success).toBe(false);
});

it("bounds a fresh overall analysis duration while preserving explicit historical limits",async()=>{const {creationAnalysisLimitsSchema,DEFAULT_CREATION_ANALYSIS_LIMITS}=await import("../src/creation-analysis.js");expect(DEFAULT_CREATION_ANALYSIS_LIMITS.max_duration_ms).toBe(120000);expect(creationAnalysisLimitsSchema.parse({...DEFAULT_CREATION_ANALYSIS_LIMITS,max_duration_ms:30000}).max_duration_ms).toBe(30000);expect(creationAnalysisLimitsSchema.parse({...DEFAULT_CREATION_ANALYSIS_LIMITS,max_duration_ms:300000}).max_duration_ms).toBe(300000);expect(creationAnalysisLimitsSchema.safeParse({...DEFAULT_CREATION_ANALYSIS_LIMITS,max_duration_ms:300001}).success).toBe(false);});
