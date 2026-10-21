import {taskSessionIdSchema} from "@onepix/domain";
import type {CreationSessionStore,CreationStateV2,CreationCommitAdmission} from "@onepix/application";
import {FileCreationSessionStore} from "./creation-session-store.js";
/** One root JSON/CAS owner for model calls, provider calls and repair use; no parallel balance file. */
export class FileCreationAllowanceStore implements CreationSessionStore {
 private readonly store:FileCreationSessionStore;
 private readonly session:string;
 constructor(root:string,session:string,admission?:()=>CreationCommitAdmission){this.session=taskSessionIdSchema.parse(session);this.store=new FileCreationSessionStore(root,admission);}
 private assert(id:string){if(id!==this.session)throw Error("creation_allowance_root_scope");}
 get(id:string){this.assert(id);return this.store.get(id);}
 getDocument(id:string,revision:number){this.assert(id);return this.store.getDocument(id,revision);}
 save(state:CreationStateV2,expected:number|null,admission?:CreationCommitAdmission){this.assert(state.session.task_session_id);if(state.document.work_kind!=="series")throw Error("creation_allowance_series_root_required");return this.store.save(state,expected,admission);}
}
