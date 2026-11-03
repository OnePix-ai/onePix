import {openCreationDetails} from "../creation-detail-fixtures.js";
// @vitest-environment happy-dom
import {it,expect,vi,afterEach} from "vitest";
import {render,screen,within,fireEvent,cleanup} from "@testing-library/react";
import {CreationWork,CreationPreview} from "../../src/renderer/src/features/tasks/CreationWork.js";
import {LocaleProvider} from "../../src/renderer/src/localization/LocaleProvider.js";
import {artifactRefSchema} from "@onepix/domain";
import {creationFixture} from "../../../../packages/domain/test/creation-fixture.js";
import type {TaskSessionDetailViewV1} from "@onepix/contracts";
import type {TaskSessionApi} from "../../src/preload/task-session-api.js";
afterEach(cleanup);
it("switches work and continuation controls to English while keeping authored source and exact policy request",async()=>{
 const document=creationFixture(),feedback=vi.fn(),creationPolicy=vi.fn(async()=>detail),apply=vi.fn(async(action:()=>Promise<TaskSessionDetailViewV1>)=>action());document.shots[0]!.intent="原文：图书馆建于1998年";
 const detail={task_session_id:`task_session_${"a".repeat(26)}`,creation:{aggregate_revision:7,current_stage:"script",current_mode:"interactive",pending_review:{id:"review_current",stage:"script",document_revision:document.revision}},creation_document:document} as TaskSessionDetailViewV1;
 const api={creationPolicy} as unknown as TaskSessionApi;
 const body=(language:string)=><LocaleProvider settings={{get:async()=>({ui_language:language}),update:async next=>next}}><CreationWork api={api} detail={detail} busy={false} apply={apply} onFeedback={feedback}/></LocaleProvider>;
 const view=render(body("en-US"));await screen.findByText(`Current work · Revision ${document.revision} · script`);openCreationDetails();expect(screen.getByText(/原文：图书馆建于1998年/)).toBeTruthy();
 const policy=screen.getByRole("combobox",{name:"Continuation policy"});fireEvent.change(policy,{target:{value:"direct"}});
 expect(creationPolicy).toHaveBeenCalledWith(expect.objectContaining({task_session_id:detail.task_session_id,expected_revision:7,requested_policy:{mode:"direct"}}));expect(within(screen.getByRole("dialog")).getByRole("button",{name:"Confirm this version and continue"})).toBeTruthy();expect(within(screen.getByRole("dialog")).getByRole("button",{name:"Continue creation"})).toBeTruthy();
 view.unmount();render(body("zh-CN"));await screen.findByText(`当前作品 · 第 ${document.revision} 版 · script`);openCreationDetails();expect(within(screen.getByRole("dialog")).getByRole("button",{name:"继续制作"})).toBeTruthy();expect(screen.getByText(/原文：图书馆建于1998年/)).toBeTruthy();
});
it("localizes preview loading/retry and retains its producing revision and artifact identity",async()=>{
 const artifact=artifactRefSchema.parse({schema_version:1,task_id:`task_${"a".repeat(26)}`,id:`art_${"b".repeat(26)}`,kind:"image",digest:"c".repeat(64)});
 const detail={task_session_id:`task_session_${"a".repeat(26)}`,creation:{document_revision:2}} as TaskSessionDetailViewV1;
 const get=vi.fn(async()=>{throw Error("fixture unavailable");});const view=render(<CreationPreview api={{get} as unknown as TaskSessionApi} detail={detail} artifact={artifact} documentRevision={1}/>);
 const disclosure=screen.getByText("View image preview").closest("details")!;disclosure.open=true;fireEvent(disclosure,new Event("toggle"));await screen.findByRole("button",{name:"Read preview again"});expect(get).toHaveBeenCalledWith(expect.objectContaining({creation_preview:{document_revision:1,artifact}}));expect(view.container.querySelector("details")!.className).toBe("creation-preview-disclosure");
});
