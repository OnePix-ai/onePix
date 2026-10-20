/** Exact integer clocks shared by application policies and the deterministic media kernel. */
function integer(value:number,positive=false){if(!Number.isSafeInteger(value)||value<(positive?1:0))throw Error("speech_clock_integer_invalid");return BigInt(value);}
function safe(value:bigint){if(value>BigInt(Number.MAX_SAFE_INTEGER))throw Error("speech_clock_capacity");return Number(value);}
export function samplesToFramesCeil(samples:number,sampleRate:number,fps:{numerator:number;denominator:number}):number {
 const numerator=integer(samples,true)*integer(fps.numerator,true),denominator=integer(sampleRate,true)*integer(fps.denominator,true);return safe((numerator+denominator-1n)/denominator);
}
export function framesToSamplesCeil(frames:number,sampleRate:number,fps:{numerator:number;denominator:number}):number {
 const numerator=integer(frames)*integer(sampleRate,true)*integer(fps.denominator,true),denominator=integer(fps.numerator,true);return safe((numerator+denominator-1n)/denominator);
}
