import {createHash} from "node:crypto";
import {readdir} from "node:fs/promises";
import {withFixedNativeRecord,canonicalFixedJson,writeFixedNativeRecord} from "./native-fixed-record.js";
import {nativeFileIdentitySchema} from "@onepix/domain";
import {
  isoDateTimeSchema,
  projectIdSchema,
  taskIdSchema,
  type ProjectId,
  type TaskId,
} from "@onepix/domain";

import type { Clock } from "@onepix/application";

import {
  asStorageFailure,
  ensureTaskDirectory,
  getExistingTaskDirectory,
  readAtomicJsonWithDigest,
  StorageFailure,
  type TaskDirectoryReference,
  validateTasksRoot,

} from "./atomic-json.js";
import { MAX_ARTIFACT_BYTES } from "./artifact-store.js";
import { withProcessTaskLock } from "./task-lock.js";

const PREPARED_FILE = "project-output-intent.prepared.json";
const COMMITTED_FILE = "project-output-intent.committed.json";
const RECONCILED_FILE = "project-output-intent.reconciled.json";
const RETAINED_FILE = "project-output-intent.retained.json";
// Bound convergence while both append-only terminal markers are published cross-process.
const MAX_AUTHORITY_COLLECTS = 8;
export const MAX_PUBLICATION_OBSERVATIONS = 64;
declare const originalObservation:unique symbol;
export interface OriginalPublicationObservation {readonly [originalObservation]:true}
const activeObservations=new WeakMap<OriginalPublicationObservation,{binding:ProjectOutputIntentPreparation;digest:string}>();
const observationName=(sequence:number)=>`project-output-intent.observation-${String(sequence).padStart(4,"0")}.json`;
const digest=(value:unknown)=>createHash("sha256").update(canonicalFixedJson(value)).digest("hex");
const PROTOCOL_VERSION = "2.0" as const;
const MAX_ARTIFACT_COUNT = 16_384;
const INTENT_BINDING_KEYS = [
  "artifact_count",
  "attempt_id",
  "expected_project_revision",
  "expected_root_identity",
  "output_owner_task_id",
  "manifest_sha256",
  "project_id",
  "protocol_version",
  "schema_version",
  "slot",
  "task_id",
  "total_bytes",
] as const;
const INTENT_RECORD_KEYS = [
  ...INTENT_BINDING_KEYS,
  "prepared_at",
  "state",
  "updated_at",
] as const;

export interface ProjectOutputIntentPreparation {
  readonly artifact_count: number;
  readonly attempt_id: string;
  readonly expected_project_revision: number;
  readonly expected_root_identity: string;
  readonly output_owner_task_id: TaskId;
  readonly manifest_sha256: string;
  readonly project_id: ProjectId;
  readonly protocol_version: typeof PROTOCOL_VERSION;
  readonly schema_version: 1;
  readonly slot: number;
  readonly task_id: TaskId;
  readonly total_bytes: number;
}

export type ProjectOutputIntentState = "committed" | "prepared" | "retained";

export interface ProjectOutputIntentRecordV1 extends ProjectOutputIntentPreparation {
  readonly prepared_at: string;
  readonly state: ProjectOutputIntentState;
  readonly updated_at: string;
}

export interface ProjectOutputIntentStore {
  load(taskId: TaskId): Promise<ProjectOutputIntentRecordV1 | undefined>;
  beginObservation(outcome:ProjectOutputIntentPreparation):Promise<OriginalPublicationObservation>;
  markCommitted(
    outcome: ProjectOutputIntentPreparation, observation?:OriginalPublicationObservation,
  ): Promise<ProjectOutputIntentRecordV1>;
  markReconciled(outcome:ProjectOutputIntentPreparation,observation?:OriginalPublicationObservation):Promise<ProjectOutputIntentRecordV1>;
  markRetained(
    outcome: ProjectOutputIntentPreparation,
  ): Promise<ProjectOutputIntentRecordV1>;
  prepare(intent: ProjectOutputIntentPreparation): Promise<ProjectOutputIntentRecordV1>;
}

export class FsProjectOutputIntentStore implements ProjectOutputIntentStore {
  readonly #clock: Pick<Clock, "now">;
  readonly #tasksRoot: string;

  constructor(tasksRoot: string, clock: Pick<Clock, "now">) {
    this.#tasksRoot = validateTasksRoot(tasksRoot);
    if (!isPlainObject(clock) || typeof clock.now !== "function") throw new StorageFailure();
    this.#clock = clock;
  }

  async load(taskId: TaskId): Promise<ProjectOutputIntentRecordV1 | undefined> {
    try {
      const parsedTaskId = parseTaskId(taskId);
      return await withProcessTaskLock(this.#tasksRoot, parsedTaskId, async () => {
        const directory = await getExistingTaskDirectory(this.#tasksRoot, parsedTaskId);
        if (directory === undefined) return undefined;
        return await loadAuthority(directory, parsedTaskId);
      });
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async prepare(
    intent: ProjectOutputIntentPreparation,
  ): Promise<ProjectOutputIntentRecordV1> {
    try {
      const binding = parseBinding(intent);
      return await withProcessTaskLock(this.#tasksRoot, binding.task_id, async () => {
        const directory = await ensureTaskDirectory(this.#tasksRoot, binding.task_id);
        if (await loadAuthority(directory, binding.task_id) !== undefined) {
          throw new StorageFailure();
        }
        const timestamp = this.#timestamp();
        const record = freezeRecord({
          ...binding,
          prepared_at: timestamp,
          state: "prepared",
          updated_at: timestamp,
        });
        const outcome = await writeFixedNativeRecord(this.#tasksRoot,directory,{kind:"publication",taskId:binding.task_id},PREPARED_FILE,record,true);
        if (outcome.status !== "created") throw new StorageFailure();
        return record;
      });
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async beginObservation(outcome:ProjectOutputIntentPreparation):Promise<OriginalPublicationObservation>{
    const binding=parseBinding(outcome);
    return this.#observed(binding,async(directory,snapshot,current)=>{
      if(snapshot.observations.length>MAX_PUBLICATION_OBSERVATIONS-2)throw new StorageFailure();
      const appended=await this.#append(directory,snapshot,current,"started");
      const token=Object.freeze({}) as OriginalPublicationObservation;activeObservations.set(token,{binding,digest:appended.digest});return token;
    });
  }
  async markCommitted(outcome:ProjectOutputIntentPreparation,observation?:OriginalPublicationObservation):Promise<ProjectOutputIntentRecordV1>{
    return observation?this.#completeObservation(outcome,observation):this.#transition(outcome,"committed");
  }
  async #observed<T>(binding:ProjectOutputIntentPreparation,operation:(directory:TaskDirectoryReference,snapshot:AuthoritySnapshot,current:ProjectOutputIntentRecordV1)=>Promise<T>):Promise<T>{
    return withProcessTaskLock(this.#tasksRoot,binding.task_id,async()=>{
      const directory=await getExistingTaskDirectory(this.#tasksRoot,binding.task_id);if(!directory)throw new StorageFailure();
      return withFixedNativeRecord(this.#tasksRoot,directory,{kind:"publication",taskId:binding.task_id},async()=>{
        const snapshot=await collectAuthority(directory),current=resolveAuthoritySnapshot(snapshot,binding.task_id);if(!current||!sameBinding(current,binding))throw new StorageFailure();return operation(directory,snapshot,current);
      });
    });
  }
  async #append(directory:TaskDirectoryReference,snapshot:AuthoritySnapshot,current:ProjectOutputIntentRecordV1,kind:ObservationKind):Promise<{record:ProjectOutputIntentRecordV1;digest:string}>{
    const sequence=snapshot.observations.length+1;if(sequence>MAX_PUBLICATION_OBSERVATIONS)throw new StorageFailure();
    const record:ObservationRecord={...current,state:kind==="completed"?"committed":"retained",updated_at:this.#timestamp(),observation:{schema_version:1,sequence,kind,base_sha256:baseDigest(snapshot),previous_sha256:snapshot.observations.at(-1)?.sha256??baseDigest(snapshot)}};
    if(Date.parse(record.updated_at)<Date.parse(current.updated_at))throw new StorageFailure();
    await writeFixedNativeRecord(this.#tasksRoot,directory,{kind:"publication",taskId:current.task_id},observationName(sequence),record,true);
    const final=await collectAuthority(directory);const resolved=resolveAuthoritySnapshot(final,current.task_id);const last=final.observations.at(-1);if(!resolved||last?.value.observation.sequence!==sequence||!last||canonicalFixedJson(last.value)!==canonicalFixedJson(record))throw new StorageFailure();return{record:resolved,digest:last.sha256};
  }
  async #completeObservation(outcome:ProjectOutputIntentPreparation,token:OriginalPublicationObservation):Promise<ProjectOutputIntentRecordV1>{
    const binding=parseBinding(outcome),original=activeObservations.get(token);if(!original||!sameBinding(original.binding,binding))throw new StorageFailure();
    activeObservations.delete(token);
    return this.#observed(binding,async(directory,snapshot,current)=>{
      const latest=snapshot.observations.at(-1);if(latest?.sha256!==original.digest||latest.value.observation.kind!=="started")throw new StorageFailure();
      return (await this.#append(directory,snapshot,current,"completed")).record;
    });
  }

  async markReconciled(outcome:ProjectOutputIntentPreparation,observation?:OriginalPublicationObservation):Promise<ProjectOutputIntentRecordV1>{
   if(observation)return this.#completeObservation(outcome,observation);
   const binding=parseBinding(outcome);
   return this.#observed(binding,async(directory,snapshot,current)=>{
    if(snapshot.observations.length){
      if(snapshot.observations.at(-1)?.value.observation.kind==="started")throw new StorageFailure();
      if(current.state==="committed")return current;
      return (await this.#append(directory,snapshot,current,"completed")).record;
    }
    if(snapshot.reconciled){if(current.state!=="committed")throw new StorageFailure();return current;}
    const record={...current,state:"committed" as const,updated_at:this.#timestamp(),reconciliation:{prepared_sha256:snapshot.digests.prepared!,committed_sha256:snapshot.digests.committed??null,retained_sha256:snapshot.digests.retained??null}};
    await writeFixedNativeRecord(this.#tasksRoot,directory,{kind:"publication",taskId:binding.task_id},RECONCILED_FILE,record,true);
    const final=await loadAuthority(directory,binding.task_id);if(!final||final.state!=="committed")throw new StorageFailure();return final;
   });
  }

  async markRetained(outcome:ProjectOutputIntentPreparation):Promise<ProjectOutputIntentRecordV1>{
    const binding=parseBinding(outcome);
    return this.#observed(binding,async(directory,snapshot,current)=>{
      if(current.state==="retained")return current;
      if(snapshot.reconciled||snapshot.observations.length)return (await this.#append(directory,snapshot,current,"retained")).record;
      const record={...current,state:"retained" as const,updated_at:this.#timestamp()};
      await writeFixedNativeRecord(this.#tasksRoot,directory,{kind:"publication",taskId:binding.task_id},RETAINED_FILE,record,true);
      const final=await loadAuthority(directory,binding.task_id);if(!final||final.state!=="retained")throw new StorageFailure();return final;
    });
  }

  async #transition(
    outcome: ProjectOutputIntentPreparation,
    state: Exclude<ProjectOutputIntentState, "prepared">,
  ): Promise<ProjectOutputIntentRecordV1> {
    try {
      const binding = parseBinding(outcome);
      return await withProcessTaskLock(this.#tasksRoot, binding.task_id, async () => {
        const directory = await getExistingTaskDirectory(this.#tasksRoot, binding.task_id);
        if (directory === undefined) throw new StorageFailure();
        const current = await loadAuthority(directory, binding.task_id);
        if (current === undefined || !sameBinding(current, binding)) throw new StorageFailure();
        if (current.state === state) return current;
        if (
          current.state !== "prepared" &&
          !(current.state === "committed" && state === "retained")
        ) {
          throw new StorageFailure();
        }
        const timestamp = this.#timestamp();
        if (Date.parse(timestamp) < Date.parse(current.updated_at)) throw new StorageFailure();
        const transitioned = freezeRecord({ ...current, state, updated_at: timestamp });
        await writeFixedNativeRecord(this.#tasksRoot,directory,{kind:"publication",taskId:binding.task_id},state === "committed" ? COMMITTED_FILE : RETAINED_FILE,transitioned,true);
        const final = await loadAuthority(directory, binding.task_id);
        if (final === undefined || !sameBinding(final, binding)) throw new StorageFailure();
        if (state === "committed" && final.state !== "committed") {
          throw new StorageFailure();
        }
        if (state === "retained" && final.state !== "retained") {
          throw new StorageFailure();
        }
        return final;
      });
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  #timestamp(): string {
    try {
      return isoDateTimeSchema.parse(this.#clock.now().toISOString());
    } catch (error) {
      throw asStorageFailure(error);
    }
  }
}

async function loadAuthority(
  directory: TaskDirectoryReference,
  taskId: TaskId,
): Promise<ProjectOutputIntentRecordV1 | undefined> {
  let previous = await collectAuthority(directory);
  for (let index = 1; index < MAX_AUTHORITY_COLLECTS; index += 1) {
    const current = await collectAuthority(directory);
    if (sameAuthoritySnapshot(previous, current)) {
      return resolveAuthoritySnapshot(current, taskId);
    }
    previous = current;
  }
  throw new StorageFailure();
}

interface ReconciledRecord extends ProjectOutputIntentRecordV1 {readonly reconciliation:{readonly prepared_sha256:string;readonly committed_sha256:string|null;readonly retained_sha256:string|null}}
type ObservationKind="started"|"retained"|"completed";
interface ObservationRecord extends ProjectOutputIntentRecordV1 {readonly observation:{readonly schema_version:1;readonly sequence:number;readonly kind:ObservationKind;readonly base_sha256:string;readonly previous_sha256:string}}
interface AuthoritySnapshot {
  readonly observations:readonly {value:ObservationRecord;sha256:string}[];
  readonly reconciled_sha256:string|undefined;
  readonly reconciled:ReconciledRecord|undefined;
  readonly digests:Readonly<Record<"prepared"|"committed"|"retained",string|undefined>>;
  readonly committed: ProjectOutputIntentRecordV1 | undefined;
  readonly prepared: ProjectOutputIntentRecordV1 | undefined;
  readonly retained: ProjectOutputIntentRecordV1 | undefined;
}

async function collectAuthority(
  directory: TaskDirectoryReference,
): Promise<AuthoritySnapshot> {
  const names=(await readdir(directory.path)).filter(name=>name.startsWith("project-output-intent.observation-")||name.startsWith(".project-output-intent.observation-"));
  if(names.length>MAX_PUBLICATION_OBSERVATIONS)throw new StorageFailure();names.sort();
  const observations:{value:ObservationRecord;sha256:string}[]=[];
  for(let index=0;index<names.length;index++){if(names[index]!==observationName(index+1))throw new StorageFailure();const entry=await readAtomicJsonWithDigest(directory.path,names[index]!,parseObservation,directory.identity);if(!entry)throw new StorageFailure();observations.push(entry);}
  const reconciled=await readAtomicJsonWithDigest(directory.path,RECONCILED_FILE,parseReconciled,directory.identity);
  const retained=await readAtomicJsonWithDigest(directory.path,RETAINED_FILE,parseRecord,directory.identity);
  const committed=await readAtomicJsonWithDigest(directory.path,COMMITTED_FILE,parseRecord,directory.identity);
  const prepared=await readAtomicJsonWithDigest(directory.path,PREPARED_FILE,parseRecord,directory.identity);
  return Object.freeze({observations,reconciled_sha256:reconciled?.sha256,reconciled:reconciled?.value,retained:retained?.value,committed:committed?.value,prepared:prepared?.value,digests:{prepared:prepared?.sha256,committed:committed?.sha256,retained:retained?.sha256}});
}

function resolveBaseSnapshot(
  snapshot: AuthoritySnapshot,
  taskId: TaskId,
): ProjectOutputIntentRecordV1 | undefined {
  const { committed, prepared, retained } = snapshot;
  if (prepared === undefined) {
    if (committed !== undefined || retained !== undefined || snapshot.reconciled !== undefined) throw new StorageFailure();
    return undefined;
  }
  if (prepared.task_id !== taskId || prepared.state !== "prepared") {
    throw new StorageFailure();
  }
  for (const [record, state] of [
    [committed, "committed"],
    [retained, "retained"],
  ] as const) {
    if (
      record !== undefined &&
      (record.state !== state ||
        record.prepared_at !== prepared.prepared_at ||
        !sameBinding(record, prepared))
    ) {
      throw new StorageFailure();
    }
  }
  if(snapshot.reconciled){
   const record=snapshot.reconciled;const proof=record.reconciliation;
   if(!sameBinding(record,prepared)||record.prepared_at!==prepared.prepared_at||record.state!=="committed")throw new StorageFailure();
   if(proof.prepared_sha256===snapshot.digests.prepared && proof.committed_sha256===(snapshot.digests.committed??null) && proof.retained_sha256===(snapshot.digests.retained??null)){
    const {reconciliation:_,...value}=record;return freezeRecord(value);
   }
   if(!retained)throw new StorageFailure();
  }
  return retained ?? committed ?? prepared;
}

function baseDigest(snapshot:AuthoritySnapshot):string{return digest({prepared:snapshot.digests.prepared??null,committed:snapshot.digests.committed??null,retained:snapshot.digests.retained??null,reconciled:snapshot.reconciled_sha256??null});}
function resolveAuthoritySnapshot(snapshot:AuthoritySnapshot,taskId:TaskId):ProjectOutputIntentRecordV1|undefined{
 let current=resolveBaseSnapshot(snapshot,taskId);if(!current&&snapshot.observations.length)throw new StorageFailure();
 let predecessor=baseDigest(snapshot);
 for(const [index,entry] of snapshot.observations.entries()){
  const record=entry.value,proof=record.observation;
  if(!current||proof.sequence!==index+1||proof.base_sha256!==baseDigest(snapshot)||proof.previous_sha256!==predecessor||!sameBinding(record,current)||record.prepared_at!==current.prepared_at||Date.parse(record.updated_at)<Date.parse(current.updated_at))throw new StorageFailure();
  const {observation:_,...value}=record;current=freezeRecord(value);predecessor=entry.sha256;
 }
 return current;
}
function parseObservation(value:unknown):ObservationRecord{
 if(!isPlainObject(value)||!hasExactKeys(value,[...INTENT_RECORD_KEYS,"observation"]))throw new StorageFailure();
 const {observation,...record}=value;
 if(!isPlainObject(observation)||!hasExactKeys(observation,["schema_version","sequence","kind","base_sha256","previous_sha256"])||observation.schema_version!==1||!Number.isInteger(observation.sequence)||(observation.sequence as number)<1||(observation.sequence as number)>MAX_PUBLICATION_OBSERVATIONS||!["started","retained","completed"].includes(String(observation.kind))||![observation.base_sha256,observation.previous_sha256].every(value=>typeof value==="string"&&/^[a-f0-9]{64}$/.test(value)))throw new StorageFailure();
 const parsed=parseRecord(record);if(parsed.state!==(observation.kind==="completed"?"committed":"retained"))throw new StorageFailure();return {...parsed,observation:observation as ObservationRecord["observation"]};
}
function sameAuthoritySnapshot(left: AuthoritySnapshot, right: AuthoritySnapshot): boolean {
  return JSON.stringify(left.observations)===JSON.stringify(right.observations) && left.reconciled_sha256===right.reconciled_sha256 && JSON.stringify(left.reconciled)===JSON.stringify(right.reconciled) && JSON.stringify(left.digests)===JSON.stringify(right.digests) && sameOptionalRecord(left.retained, right.retained) &&
    sameOptionalRecord(left.committed, right.committed) &&
    sameOptionalRecord(left.prepared, right.prepared);
}

function sameOptionalRecord(
  left: ProjectOutputIntentRecordV1 | undefined,
  right: ProjectOutputIntentRecordV1 | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  return INTENT_RECORD_KEYS.every((key) => left[key] === right[key]);
}

function parseBinding(value: unknown): ProjectOutputIntentPreparation {
  if (!isPlainObject(value) || !hasExactKeys(value, INTENT_BINDING_KEYS)) {
    throw new StorageFailure();
  }
  if (
    value.schema_version !== 1 ||
    value.protocol_version !== PROTOCOL_VERSION ||
    typeof value.expected_root_identity !== "string" ||
    !nativeFileIdentitySchema.safeParse(value.expected_root_identity).success ||
    typeof value.expected_project_revision !== "number" ||
    !Number.isSafeInteger(value.expected_project_revision) ||
    value.expected_project_revision < 0 ||
    typeof value.attempt_id !== "string" ||
    !/^[A-Za-z0-9_-]{1,255}$/u.test(value.attempt_id) ||
    typeof value.manifest_sha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value.manifest_sha256) ||
    typeof value.artifact_count !== "number" ||
    !Number.isSafeInteger(value.artifact_count) ||
    value.artifact_count < 1 ||
    value.artifact_count > MAX_ARTIFACT_COUNT ||
    typeof value.total_bytes !== "number" ||
    !Number.isSafeInteger(value.total_bytes) ||
    value.total_bytes < 0 ||
    value.total_bytes > MAX_ARTIFACT_BYTES ||
    typeof value.slot !== "number" ||
    !Number.isInteger(value.slot) ||
    value.slot < 0 ||
    value.slot >= 32
  ) {
    throw new StorageFailure();
  }
  const taskId = taskIdSchema.safeParse(value.task_id);
  const projectId = projectIdSchema.safeParse(value.project_id);
  const ownerId = taskIdSchema.safeParse(value.output_owner_task_id);
  if (!taskId.success || !projectId.success || !ownerId.success) throw new StorageFailure();
  return Object.freeze({
    artifact_count: value.artifact_count,
    attempt_id: value.attempt_id,
    expected_project_revision: value.expected_project_revision,
    expected_root_identity: value.expected_root_identity,
    output_owner_task_id: ownerId.data,
    manifest_sha256: value.manifest_sha256,
    project_id: projectId.data,
    protocol_version: PROTOCOL_VERSION,
    schema_version: 1,
    slot: value.slot,
    task_id: taskId.data,
    total_bytes: value.total_bytes,
  });
}

function parseRecord(value: unknown): ProjectOutputIntentRecordV1 {
  if (!isPlainObject(value) || !hasExactKeys(value, INTENT_RECORD_KEYS)) {
    throw new StorageFailure();
  }
  const binding = parseBinding(Object.fromEntries(
    INTENT_BINDING_KEYS.map((key) => [key, value[key]]),
  ));
  const preparedAt = isoDateTimeSchema.safeParse(value.prepared_at);
  const updatedAt = isoDateTimeSchema.safeParse(value.updated_at);
  if (
    !preparedAt.success ||
    !updatedAt.success ||
    Date.parse(updatedAt.data) < Date.parse(preparedAt.data) ||
    (value.state !== "prepared" && value.state !== "committed" && value.state !== "retained")
  ) {
    throw new StorageFailure();
  }
  return freezeRecord({
    ...binding,
    prepared_at: preparedAt.data,
    state: value.state,
    updated_at: updatedAt.data,
  });
}

function freezeRecord(value: ProjectOutputIntentRecordV1): ProjectOutputIntentRecordV1 {
  return Object.freeze({ ...value });
}

function sameBinding(
  left: ProjectOutputIntentPreparation,
  right: ProjectOutputIntentPreparation,
): boolean {
  return INTENT_BINDING_KEYS.every((key) => left[key] === right[key]);
}

function parseTaskId(value: unknown): TaskId {
  const parsed = taskIdSchema.safeParse(value);
  if (!parsed.success) throw new StorageFailure();
  return parsed.data;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort(compareText);
  const keys = [...expected].sort(compareText);
  return actual.length === keys.length && actual.every((key, index) => key === keys[index]);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function parseReconciled(value:unknown):ReconciledRecord{
 if(!isPlainObject(value)||!hasExactKeys(value,[...INTENT_RECORD_KEYS,"reconciliation"]))throw new StorageFailure();
 const {reconciliation,...original}=value;
 if(!isPlainObject(reconciliation)||!hasExactKeys(reconciliation,["prepared_sha256","committed_sha256","retained_sha256"]) || !/^[a-f0-9]{64}$/.test(String(reconciliation.prepared_sha256)) || [reconciliation.committed_sha256,reconciliation.retained_sha256].some(value=>value!==null&&!/^[a-f0-9]{64}$/.test(String(value))))throw new StorageFailure();
 return {...parseRecord(original),reconciliation:reconciliation as ReconciledRecord["reconciliation"]};
}
