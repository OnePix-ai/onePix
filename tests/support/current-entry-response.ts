export interface EntryRecord {event:string;id:number;channel:string;request?:{task_session_id?:string};response?:{ok:boolean;value?:{task_session_id?:string};error?:unknown};error?:unknown}
/** Select the new current-form create from the actual IPC observation journal. */
export function completedCurrentCreation(rows:readonly EntryRecord[],previous:ReadonlySet<string>):string|undefined {
 const request=rows.find(row=>row.event==="request"&&row.channel==="task-session:create-agent"&&row.request?.task_session_id&&!previous.has(row.request.task_session_id));
 if(!request)return undefined;
 const response=rows.find(row=>row.id===request.id&&row.channel===request.channel&&(row.event==="response"||row.event==="rejected"));
 if(!response)return undefined;
 if(response.event==="rejected"||response.response?.ok!==true)throw Error(`Current create failed: ${JSON.stringify(response.response?.error??response.error)}`);
 if(response.response.value?.task_session_id!==request.request?.task_session_id)throw Error("Current create response ownership mismatch");
 return request.request?.task_session_id;
}
