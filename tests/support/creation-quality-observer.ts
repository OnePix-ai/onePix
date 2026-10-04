export interface QualityObserver {
 readonly signal:AbortSignal;
 record(value:Record<string,unknown>):void;
 reserve(kind:"native"|"render"|"controlled"):void;
 check():void;
 abort(reason:string):void;
 trackPromise<T>(label:string,promise:Promise<T>):Promise<T>;
 installUtility(value:unknown):void;
 join():Promise<void>;
 finish():void;
}
export function qualityObserver():QualityObserver{
 const value=(globalThis as Record<symbol,unknown>)[Symbol.for("onepix.quality.observer")];
 if(!value)throw Error("Quality observer must precede business imports");return value as QualityObserver;
}
