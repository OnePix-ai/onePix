import { z } from "zod";
import { creationStageSchema, resourceOperationIdSchema, sha256Schema, taskIdSchema, taskSessionIdSchema } from "@onepix/domain";
const id=z.string().min(1).max(128).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/u);
/** An exact auxiliary call identity, not a provider grant or evidence of dispatch. */
export const creationAuxiliaryModelCallSchema=z.object({
  auxiliary_task_id:taskIdSchema,evaluation_operation_id:resourceOperationIdSchema,
  call_id:z.string().regex(/^[a-z][a-z0-9_]{0,127}$/u),
  authorization_digest:sha256Schema,model_digest:sha256Schema,request_digest:sha256Schema,
}).strict();
export const creationAuxiliaryModelReservationSchema=z.object({
  schema_version:z.literal(1),task_session_id:taskSessionIdSchema,
  continuation_id:id,conversation_id:id.optional(),action_event_id:id,operation_id:id,
  document_revision:z.number().int().safe().nonnegative(),stage:creationStageSchema,
  call:creationAuxiliaryModelCallSchema,
}).strict();
export type CreationAuxiliaryModelReservation=z.infer<typeof creationAuxiliaryModelReservationSchema>;
