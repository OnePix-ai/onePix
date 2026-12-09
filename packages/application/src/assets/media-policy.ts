import {z} from "zod";
export const assetMediaLimits=Object.freeze({json:1_000_000,image:30*1024*1024,audio:64*1024*1024,video:512*1024*1024,document:20*1024*1024,package:2*1024*1024*1024});
export type AssetMediaKindV1=keyof typeof assetMediaLimits;
const formats:Readonly<Record<AssetMediaKindV1,readonly string[]>>={json:["application/json"],image:["image/png","image/jpeg","image/webp","image/gif","image/bmp","image/heic","image/heif","image/tiff"],audio:["audio/wav","audio/mpeg","audio/mp4","audio/aac","audio/flac","audio/ogg","audio/webm"],video:["video/mp4","video/quicktime","video/webm","video/x-matroska","video/x-msvideo"],document:["text/plain","application/pdf","application/vnd.openxmlformats-officedocument.wordprocessingml.document"],package:["application/onepix-asset-package"]};
export interface AssetMediaRouteInputV1 {readonly kind:AssetMediaKindV1;readonly media_type:string;readonly byte_count:number;readonly purpose:"storage"|"adoption"|"analysis"|"provider"|"export";readonly consumers:readonly {readonly id:string;readonly max_bytes:number;readonly media_types:readonly string[];readonly streaming:boolean}[];}
export function assetMediaKindForMime(mediaType:string):AssetMediaKindV1 {const entry=Object.entries(formats).find(([,types])=>types.includes(mediaType));if(!entry)throw Error("asset_media_format_unsupported");return entry[0] as AssetMediaKindV1;}
export function assertAssetMediaRoute(input:AssetMediaRouteInputV1):void {
 const kind=z.enum(["json","image","audio","video","document","package"]).parse(input.kind);z.enum(["storage","adoption","analysis","provider","export"]).parse(input.purpose);
 if(!formats[kind].includes(input.media_type)||!Number.isSafeInteger(input.byte_count)||input.byte_count<1||input.byte_count>assetMediaLimits[kind])throw Error("asset_media_route_limit");
 if((input.purpose==="analysis"||input.purpose==="provider")&&!input.consumers.length)throw Error("asset_media_consumer_unavailable");
 for(const consumer of input.consumers)if(!Number.isSafeInteger(consumer.max_bytes)||consumer.max_bytes<1||input.byte_count>consumer.max_bytes||!consumer.media_types.includes(input.media_type)||(kind==="audio"||kind==="video")&&input.byte_count>16*1024*1024&&!consumer.streaming)throw Error("asset_media_consumer_limit");
}
