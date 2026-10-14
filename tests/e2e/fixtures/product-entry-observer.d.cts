export interface ProductEntryObservationClock {readonly scenario_started_at:number;readonly deadline_at:number;}
export function observerConfigFor(log:string,originalObservation?:ProductEntryObservationClock):{module:string;config:string};
export interface ProductEntryObserver {readonly signal:AbortSignal;reserve(kind:string):void;record(value:unknown):void;join():Promise<void>;finish():void;}
export interface ProductEntryObserverLease extends ProductEntryObserver {close():Promise<void>;}
export function installProductEntryObserver(log:string,originalObservation?:ProductEntryObservationClock):ProductEntryObserver;
export function acquireProductEntryObserver(log:string,originalObservation?:ProductEntryObservationClock):ProductEntryObserverLease;
export function withProductEntryObserver<T>(log:string,clock:ProductEntryObservationClock|undefined,run:(observer:ProductEntryObserverLease)=>Promise<T>):Promise<T>;
export function closeProductEntryServer(server:{close(callback:(error?:Error)=>void):unknown},observer:ProductEntryObserverLease):Promise<void>;
