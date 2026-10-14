import {it,expect} from "vitest";
import * as phase from "../../src/utility/composition/production-phase-session.js";
import {compositionDigest} from "../../src/utility/media/creation-composition-authority.js";
import {creationFixture} from "../../../../packages/application/test/creation-fixture.js";
const signal=new AbortController().signal;
it("publishes the authenticated latest phase owner on original checkpoint reentry, not the initial storyboard",async()=>{
 const original=creationFixture(),current={...original,revision:original.revision+2},owner={id:"original_owner",document:original},preview={id:"latest_proxy"},latest={receipt_revision:12,proof:{operation_id:"feedback_original",to:{revision:current.revision,digest:compositionDigest(current)},owner:{id:"latest_owner",digest:"a".repeat(64)}},review:{id:"latest_review",document_revision:current.revision},preview};
 const state={receipts:[{operation_id:"feedback_original",revision:12,document_revision:current.revision}],document:current,session:{task_session_id:"session"},production_phase:{proof:{owner_id:owner.id,owner_digest:compositionDigest(owner)},review:latest.review,preview,derivations:[latest]}};const calls:string[]=[];
 await phase.publishCurrentProductionQuality({sessions:{get:async()=>state},publishQuality:async(_id:string,ownerId:string)=>{calls.push(ownerId);}} as never,owner as never,"session",signal);
 expect(calls).toEqual(["latest_owner"]);
 state.production_phase.derivations[0]!.proof.to.digest="b".repeat(64);
 await expect(phase.publishCurrentProductionQuality({sessions:{get:async()=>state},publishQuality:async()=>{throw Error("must not publish");}} as never,owner as never,"session",signal)).rejects.toThrow(/current_work/);
});
it("initial publication uses its exact original owner and refuses a foreign phase proof",async()=>{
 const document=creationFixture(),owner={id:"original_owner",document},state={document,session:{task_session_id:"session"},production_phase:{proof:{owner_id:owner.id,owner_digest:compositionDigest(owner)}}};const calls:string[]=[];
 const options={sessions:{get:async()=>state},publishQuality:async(_id:string,ownerId:string)=>{calls.push(ownerId);}};
 await phase.publishCurrentProductionQuality(options as never,owner as never,"session",signal);expect(calls).toEqual([owner.id]);
 state.production_phase.proof.owner_id="foreign";await expect(phase.publishCurrentProductionQuality(options as never,owner as never,"session",signal)).rejects.toThrow(/original_owner/);expect(calls).toHaveLength(1);
});
