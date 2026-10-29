import {utilityEventSchema} from "@onepix/contracts";
interface Source {
 subscribe(listener:(value:unknown)=>void):()=>void;
 onGenerationDisposed(listener:()=>void):()=>void;
}
interface PowerPort {start(type:"prevent-app-suspension"):number;stop(id:number):boolean;}
/** Accepted work may run in the background without losing its short native heartbeat. */
export class ExecutionPowerGuard {
 readonly #disposers:(()=>void)[]=[];
 #blocker:number|undefined;
 #disposed=false;
 constructor(source:Source,private readonly power:PowerPort,private readonly onFailure:()=>void=()=>{}){
  try{
   this.#disposers.push(source.subscribe(value=>{
    if(this.#disposed)return;
    const event=utilityEventSchema.safeParse(value);
    if(event.success&&event.data.type==="execution.activity")this.#update(event.data.active);
   }));
   this.#disposers.push(source.onGenerationDisposed(()=>this.#update(false)));
  }catch(error){this.dispose();throw error;}
 }
 #update(active:boolean):void{
  if(this.#disposed)return;
  try{
   if(active&&this.#blocker===undefined)this.#blocker=this.power.start("prevent-app-suspension");
   else if(!active)this.#release();
  }catch{this.#report();}
 }
 #report():void{try{this.onFailure();}catch{/* Diagnostic failure cannot interrupt accepted work. */}}
 #release():void{
  const id=this.#blocker;if(id===undefined)return;
  this.power.stop(id);this.#blocker=undefined;
 }
 dispose():void{
  if(this.#disposed)return;this.#disposed=true;
  for(const dispose of this.#disposers.splice(0).reverse())try{dispose();}catch{this.#report();}
  try{this.#release();}catch{this.#report();}
 }
}
