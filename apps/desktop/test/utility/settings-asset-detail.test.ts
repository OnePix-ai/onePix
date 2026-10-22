import {expect,it,vi} from "vitest";
import {settingsResourceActionSchema,isSettingsResourceMutation} from "@onepix/contracts";
import {executeSettingsResource} from "../../src/utility/resources/settings-service.js";
import {assetAdoptionFixture} from "../../../../packages/application/test/asset-adoption-fixture.js";
it("reads an exact asset manifest through the authenticated settings scope without a mutation",async()=>{
 const f=assetAdoptionFixture(),version=f.publication.version,detail={kind:"read_asset",version,manifest:f.manifest,current_version:version,lifecycle_revision:0,archived:false,files_verified:false};
 const action=settingsResourceActionSchema.parse({kind:"read_asset",version});expect(isSettingsResourceMutation(action)).toBe(false);const readAsset=vi.fn(async()=>detail),check=vi.fn(async()=>{});
 const options={host:{} as never,memory:{} as never,context:{actor:"user" as const,task_scope:version.scope,allow_global:true,operation_id:"resource_operation_detail",timestamp:"2026-10-23T00:00:00Z"},action,check,readAsset};
 expect(await executeSettingsResource(options as never)).toEqual(detail);expect(readAsset).toHaveBeenCalledWith(version);expect(check).toHaveBeenCalled();
 await expect(executeSettingsResource({...options,context:{...options.context,task_scope:{kind:"project",project_id:`project_${"a".repeat(26)}`}}} as never)).rejects.toThrow();expect(readAsset).toHaveBeenCalledTimes(1);
});

it("uses the native exact publication reader and retains historical selection separately",async()=>{
 const {readAssetSettingsDetail}=await import("../../../../packages/node-engine/src/internal/utility/assets/settings-detail.js");const f=assetAdoptionFixture(),version=f.publication.version;
 const open=vi.fn(async()=>f.manifest),findPublication=vi.fn(async()=>f.publication),next={...version,revision:2,digest:"c".repeat(64)},check=vi.fn(async()=>{}),signal=new AbortController().signal;
 const ports={publications:{findPublication},packages:{open},catalog:{list:vi.fn(async()=>({revision:2,entries:[{selected:true,version:next}]}))},references:{lifecycle:vi.fn(async()=>({revision:3,archived:true}))}};
 expect(await readAssetSettingsDetail(ports as never,version,signal,check)).toMatchObject({version,manifest:f.manifest,current_version:next,lifecycle_revision:3,archived:true,files_verified:false});expect(findPublication).toHaveBeenCalledWith(version);expect(open).toHaveBeenCalledWith(f.publication,signal);
 findPublication.mockResolvedValueOnce({...f.publication,version:next});await expect(readAssetSettingsDetail(ports as never,version,signal,check)).rejects.toThrow("asset_detail_reference_mismatch");expect(open).toHaveBeenCalledTimes(1);
});
