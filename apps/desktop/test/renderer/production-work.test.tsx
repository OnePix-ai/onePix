import {openCreationDetails} from "../creation-detail-fixtures.js";
// @vitest-environment happy-dom
import {afterEach,expect,it,vi} from "vitest";
import {cleanup,render,screen} from "@testing-library/react";
import {LocaleProvider} from "../../src/renderer/src/localization/LocaleProvider.js";
import {CreationWork} from "../../src/renderer/src/features/tasks/CreationWork.js";
import {creationFixture} from "../../../../packages/domain/test/creation-fixture.js";
afterEach(cleanup);
it("shows named views, role voices, exact dialogue and formal boards within the existing work surface",()=>{
 const document=creationFixture(),artifact=document.artifacts[0]!.content,detail={task_session_id:`task_session_${"a".repeat(26)}`,creation:{aggregate_revision:0,current_stage:"assets",current_mode:"direct"},creation_document:document,creation_production:{schema_version:1,assets:[{id:"person_A",name:"林舟",views:[{id:"front",angle:"front",artifact}]}],roles:[{id:"A",name:"林舟",instance_id:"person_A",voice_id:"A-voice"}],dialogue:[{id:"line_A",role_id:"A",text:"明天在这里见。"}],boards:[{shot_id:"shot_1",artifact}],assessment:"not-assessed"}};
 render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async next=>next}} systemLanguages={["zh-CN"]}><CreationWork detail={detail as never} api={{} as never} busy={false} apply={vi.fn()} onFeedback={vi.fn()}/></LocaleProvider>); openCreationDetails();
 expect(screen.getByText("明天在这里见。")).toBeDefined();expect(screen.getByText(/A-voice/)).toBeDefined();expect(screen.getByText(/正面/)).toBeDefined();expect(screen.getByText("正式分镜")).toBeDefined();expect(screen.getByText(/画面与人工验收待完成/)).toBeDefined();
});
