import { isoDateTimeSchema } from "@onepix/domain";
import { z } from "zod";

import {
  addPreflightIssues,
  preflightSafeJsonValue,
  secretSafeStringSchema,
  type JsonPreflightOptions,
} from "./safety.js";
import {
  agentCitationSchema,
  agentCitationIdentity,
  agentContextScopeSchema,
  agentManagedToolNameSchema,
  agentPublicErrorSchema,
  agentSessionIdSchema,
} from "./session.js";
import {
  agentPipelineReferenceSchema,
  agentSkillReferenceSchema,
  agentTaskIdSchema,
  agentToolReferenceSchema,
} from "./safety.js";

export const MAX_AGENT_ACTIVITIES = 32;
export const MAX_AGENT_ACTIVITY_REFERENCES = 64;
const MAX_AGENT_ACTIVITY_BYTES = 256 * 1_024;

export const agentActivityLabelSchema = secretSafeStringSchema(
  z.string().trim().min(1).max(128)
    .refine(
      (value) => !/[\r\n\p{Cc}\p{Cf}]/u.test(value),
      "Activity labels must be single-line text",
    )
    .refine(
      (value) => !value.includes("/") && !value.includes("\\"),
      "Activity labels must not contain paths",
    ),
  "Activity labels contain secret-bearing text",
);

const managedCitationSchema = z.object({
  title: agentActivityLabelSchema,
  url: z.string().min(1).max(2_048).refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === "https:" &&
        url.username === "" &&
        url.password === "" &&
        url.hostname !== "" &&
        url.hash === "";
    } catch {
      return false;
    }
  }, "Managed citation URLs must be safe HTTPS URLs"),
}).strict();

export const agentActivityKindSchema = z.enum([
  "request_resolution",
  "model_selection",
  "skill_resolution",
  "knowledge_retrieval",
  "tool_validation",
  "plan_generation",
  "managed_tool_invocation",
  "plan_validation",
  "task_start",
]);

export const agentActivityStatusSchema = z.enum([
  "running",
  "completed",
  "skipped",
  "failed",
  "interrupted",
]);

const requestResolutionDetailSchema = z.object({
  pipeline: agentPipelineReferenceSchema,
  target_artifact_count: z.number().int().min(1).max(128),
}).strict();

const modelSelectionDetailSchema = z.object({
  model_display_name: agentActivityLabelSchema,
  provider_display_name: agentActivityLabelSchema,
  workflow_display_name: agentActivityLabelSchema.optional(),
}).strict();

const activityCitationSchema = agentCitationSchema.superRefine((citation, context) => {
  if (!agentActivityLabelSchema.safeParse(citation.display_label).success) {
    context.addIssue({
      code: "custom",
      message: "Activity citation labels must be safe public labels",
      path: ["display_label"],
    });
  }
});

const skillResolutionDetailSchema = z.object({
  skills: z.array(agentSkillReferenceSchema).max(MAX_AGENT_ACTIVITY_REFERENCES),
}).strict().superRefine((detail, context) => {
  addDuplicateIssues(
    detail.skills,
    (skill) => `${skill.id}@${skill.version}`,
    context,
    "skills",
  );
});

const retainedMemoryActivityDetailSchema = z.object({
  item_count: z.number().int().min(0).max(4_096),
  scopes: z.array(agentContextScopeSchema).max(MAX_AGENT_ACTIVITY_REFERENCES),
}).strict().superRefine((detail, context) => {
  addDuplicateIssues(
    detail.scopes,
    (scope) => `${scope.kind}:${scope.id}`,
    context,
    "scopes",
  );
});

const knowledgeRetrievalDetailSchema = z.object({
  citations: z.array(activityCitationSchema).max(MAX_AGENT_ACTIVITY_REFERENCES),
  cited_count: z.number().int().min(0).max(4_096),
  retained_count: z.number().int().min(0).max(4_096),
  retrieved_count: z.number().int().min(0).max(4_096),
}).strict().superRefine((detail, context) => {
  if (detail.retained_count > detail.retrieved_count) {
    context.addIssue({
      code: "custom",
      message: "Retained knowledge count cannot exceed retrieved count",
      path: ["retained_count"],
    });
  }
  if (detail.cited_count > detail.retained_count) {
    context.addIssue({
      code: "custom",
      message: "Cited knowledge count cannot exceed retained count",
      path: ["cited_count"],
    });
  }
  if (detail.citations.length !== detail.cited_count) {
    context.addIssue({
      code: "custom",
      message: "Citation list must match cited knowledge count",
      path: ["citations"],
    });
  }
  addDuplicateIssues(
    detail.citations,
    agentCitationIdentity,
    context,
    "citations",
  );
});

const toolValidationDetailSchema = z.object({
  tools: z.array(agentToolReferenceSchema).max(MAX_AGENT_ACTIVITY_REFERENCES),
}).strict().superRefine((detail, context) => {
  addDuplicateIssues(
    detail.tools,
    (tool) => `${tool.id}@${tool.version}`,
    context,
    "tools",
  );
});

const planGenerationDetailSchema = z.object({
  request_count: z.number().int().min(0).max(16),
}).strict();

const managedToolInvocationDetailSchema = z.object({
  citations: z.array(managedCitationSchema).max(32),
  elapsed_ms: z.number().int().min(0).max(300_000),
  result_count: z.number().int().min(0).max(100),
  tool: agentManagedToolNameSchema,
}).strict();

const planValidationDetailSchema = z.object({
  step_count: z.number().int().min(0).max(64),
}).strict();

const taskStartDetailSchema = z.object({
  pipeline_task_id: agentTaskIdSchema,
}).strict();

const commonEventFields = {
  activity_id: secretSafeStringSchema(
    z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u),
    "Activity ID contains secret-bearing text",
  ),
  agent_session_id: agentSessionIdSchema,
  duration_ms: z.number().int().min(0).max(86_400_000).optional(),
  error: agentPublicErrorSchema.optional(),
  schema_version: z.literal(1),
  sequence: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  status: agentActivityStatusSchema,
  timestamp: isoDateTimeSchema,
};

function eventVariant<
  Kind extends z.infer<typeof agentActivityKindSchema> | "memory_loading",
  Detail extends z.ZodType,
>(
  kind: Kind,
  detail: Detail,
) {
  return z.object({
    ...commonEventFields,
    detail: detail.optional(),
    kind: z.literal(kind),
  }).strict();
}

const agentActivityEventParsedSchema = z.discriminatedUnion("kind", [
  eventVariant("request_resolution", requestResolutionDetailSchema),
  eventVariant("model_selection", modelSelectionDetailSchema),
  eventVariant("skill_resolution", skillResolutionDetailSchema),
  eventVariant("memory_loading", retainedMemoryActivityDetailSchema),
  eventVariant("knowledge_retrieval", knowledgeRetrievalDetailSchema),
  eventVariant("tool_validation", toolValidationDetailSchema),
  eventVariant("plan_generation", planGenerationDetailSchema),
  eventVariant("managed_tool_invocation", managedToolInvocationDetailSchema),
  eventVariant("plan_validation", planValidationDetailSchema),
  eventVariant("task_start", taskStartDetailSchema),
]).superRefine((event, context) => {
  if (event.status === "failed" && event.error === undefined) {
    context.addIssue({
      code: "custom",
      message: "Failed Agent activities require a public error",
      path: ["error"],
    });
  }
  if (event.status !== "failed" && event.error !== undefined) {
    context.addIssue({
      code: "custom",
      message: "Only failed Agent activities may expose a public error",
      path: ["error"],
    });
  }
  if (event.status === "running" && event.duration_ms !== undefined) {
    context.addIssue({
      code: "custom",
      message: "Running Agent activities cannot expose a duration",
      path: ["duration_ms"],
    });
  }
});

const agentActivitySnapshotParsedSchema = z.object({
  activities: z.array(agentActivityEventParsedSchema).max(MAX_AGENT_ACTIVITIES),
  agent_session_id: agentSessionIdSchema,
  last_sequence: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  schema_version: z.literal(1),
}).strict().superRefine((snapshot, context) => {
  const activityIds = new Set<string>();
  let previousSequence = 0;
  for (const [index, activity] of snapshot.activities.entries()) {
    if (activity.agent_session_id !== snapshot.agent_session_id) {
      context.addIssue({
        code: "custom",
        message: "Activity session must match its snapshot",
        path: ["activities", index, "agent_session_id"],
      });
    }
    if (activity.sequence <= previousSequence) {
      context.addIssue({
        code: "custom",
        message: "Agent activity sequences must be strictly increasing",
        path: ["activities", index, "sequence"],
      });
    }
    previousSequence = activity.sequence;
    if (activityIds.has(activity.activity_id)) {
      context.addIssue({
        code: "custom",
        message: "Agent activity IDs must be unique within a snapshot",
        path: ["activities", index, "activity_id"],
      });
    }
    activityIds.add(activity.activity_id);
  }
  if (snapshot.last_sequence !== previousSequence) {
    context.addIssue({
      code: "custom",
      message: "Agent activity last sequence must match the newest activity",
      path: ["last_sequence"],
    });
  }
});

export const agentActivityEventSchema = safeActivitySnapshot(
  agentActivityEventParsedSchema.refine(
    (event) => event.kind !== "memory_loading",
    "Retired activity is only valid in an existing snapshot",
  ),
  64 * 1_024,
);

export const agentActivitySnapshotSchema = safeActivitySnapshot(
  agentActivitySnapshotParsedSchema,
  MAX_AGENT_ACTIVITY_BYTES,
);

export type AgentActivityEventV1 = z.infer<typeof agentActivityEventSchema>;
export type AgentActivityKind = z.infer<typeof agentActivityKindSchema>;
export type AgentActivitySnapshotV1 = z.infer<typeof agentActivitySnapshotSchema>;
export type AgentActivityStatus = z.infer<typeof agentActivityStatusSchema>;

function addDuplicateIssues<T>(
  values: readonly T[],
  keyOf: (value: T) => string,
  context: z.RefinementCtx,
  path: string,
): void {
  const seen = new Set<string>();
  for (const [index, value] of values.entries()) {
    const key = keyOf(value);
    if (seen.has(key)) {
      context.addIssue({
        code: "custom",
        message: `${path} contains a duplicate value`,
        path: [path, index],
      });
    }
    seen.add(key);
  }
}

function safeActivitySnapshot<T>(
  schema: z.ZodType<T>,
  maxSerializedBytes: number,
): z.ZodType<T> {
  const options: JsonPreflightOptions = {
    maxArrayItems: 4_096,
    maxDepth: 32,
    maxNodes: 8_192,
    maxObjectKeys: 256,
    maxSerializedBytes,
    maxStringBytes: maxSerializedBytes,
  };
  return z.unknown().transform((value, context) => {
    const snapshot = preflightSafeJsonValue(value, options);
    if (!snapshot.ok) {
      addPreflightIssues(context, snapshot.issues);
      return z.NEVER;
    }
    const parsed = schema.safeParse(snapshot.value);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        context.addIssue({
          code: "custom",
          message: issue.message,
          path: [...issue.path],
        });
      }
      return z.NEVER;
    }
    return parsed.data;
  });
}
