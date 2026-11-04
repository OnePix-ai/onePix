/** Deferred entries are discovery metadata; their placeholder is not an executable schema. */
export function projectCreationTool<T extends {schema_state?:string|undefined;input_schema?:unknown;description:string}>(tool:T){
 if(tool.schema_state!=="deferred")return tool;
 const {input_schema:_placeholder,...metadata}=tool;
 if(new TextEncoder().encode(metadata.description).byteLength<=192)return metadata;
 let prefix="",bytes=0;for(const character of metadata.description){const length=new TextEncoder().encode(character).byteLength;if(bytes+length>128)break;prefix+=character;bytes+=length;}
 return{...metadata,description:prefix+"… Full description: creation.tools.describe."};
}
