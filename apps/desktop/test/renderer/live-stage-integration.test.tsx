import { requireVideoCreationDocument } from "@onepix/domain";
import { loadCurrentScriptToVideoSkill } from "../../../../tests/support/current-planning-skill.js";
import {freshOutputRoot} from "../../../../tests/support/invocation-output.js";
import { createHash } from "node:crypto";
import { createCreationComposeCommand } from "../../src/utility/task-session/creation-live-stage.js";
// @vitest-environment happy-dom
import { pasteDraft } from "./composer-input.js";
import { afterEach, it, expect } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";
import { openCreationDetails } from "../creation-detail-fixtures.js";
import { mkdtemp, rm,  writeFile, cp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CreationTaskSessionService } from "../../src/utility/task-session/creation-service.js";
import { DesktopCreationEntry } from "../../src/utility/task-session/creation-entry.js";
import { DesktopCreationRunnerFactory } from "../../src/utility/task-session/creation-runner-factory.js";
import { FileTaskSessionStore, FileResourceCatalog } from "@onepix/persistence";
import { unwrapResource } from "@onepix/application";
import { describeResource } from "@onepix/library-management";

import { videoCreationDocumentSchema } from "@onepix/domain";
import { creationModelFixture } from "../utility/creation-model-fixture.js";
import { TaskSessionIpcHandlers } from "../../src/main/task-session-ipc-handlers.js";
import { TaskSessionUtilityClient } from "../../src/main/task-session-utility-client.js";
import { UtilityTaskSessionHost } from "../../src/utility/task-session/host.js";
import { createTaskSessionApi } from "../../src/preload/task-session-api.js";
import { TaskSessionRoute } from "../../src/renderer/src/features/tasks/TaskSessionRoute.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";
import { taskResourceApi } from "../task-resource-fixtures.js";
import type { OnePixApi } from "../../src/preload/api.js";
import type { UtilityEvent, TaskSessionIpcChannel } from "@onepix/contracts";
const roots: string[] = [];
const fixtureTeardowns = new Map<string, {
  teardown: () => Promise<void>;
  backendSettled: () => boolean;
}>();
afterEach(async context => {
  const errors: unknown[] = [];
  for (const root of roots.splice(0)) {
    const fixture = fixtureTeardowns.get(root);
    let teardownFailed = false;
    try {
      if (fixture) await fixture.teardown();
      else cleanup();
    } catch (error) {
      teardownFailed = true;
      errors.push(error);
    }
    if (fixture && !fixture.backendSettled()) {
      errors.push(new Error("Owned backend is not settled; retaining its root"));
      continue;
    }
    let copyFailed = false;
    try {
      if (context.task.result?.state === "fail" || teardownFailed) {
        await cp(root, join(freshOutputRoot("live-stage-integration-failed"), "workspace"), { recursive: true });
      }
    } catch (error) { copyFailed = true; errors.push(error); }
    if (!copyFailed) {
      try { await rm(root, { recursive: true, force: true }); }
      catch (error) { errors.push(error); }
      fixtureTeardowns.delete(root);
    }
  }
  if (errors.length) throw new AggregateError(errors, "Owned fixture afterEach failed");
});
it("runs three real service/typed-transport/renderer review rounds, exact lost-reply retry and stale-review rejection", async () => {
  const started = Date.now();
  const mark = (phase: string) => console.log(JSON.stringify({
    phase,
    elapsed_ms: Date.now() - started
  }));
  const root = await mkdtemp(join(tmpdir(), "onepix-live-ui-"));
  roots.push(root);
  const clock = {
      now: () => new Date("2026-09-19T00:00:00Z")
    },
    metadata = new FileTaskSessionStore(root);
  const forbidden = () => {
    throw Error("No paid provider in interactive transport fixture");
  };
  const entry = new DesktopCreationEntry({
    root,
    clock,
    metadata,
    workspaces: {
      load: async () => undefined
    },
    tasks: {
      loadRun: async () => undefined,
      loadMetadata: async () => undefined
    },
    artifacts: {
      list: async () => [],
      get: async () => undefined
    },
    kernel: {
      cancel: async () => {},
      startWithAcceptance: forbidden
    },
    snapshots: {
      retainForTasks: forbidden
    }
  });
  const skill = await loadCurrentScriptToVideoSkill();
  let modelCalls = 0;
  const modelStages: string[] = [];
  let reviseScriptRound = 0;
  const fixture = creationModelFixture({
    capabilities: {
      structured_json: true,
      native_tool_calls: false,
      vision: false
    },
    fitsContext: () => true,
    async decide(turn) {
      modelCalls++;
      modelStages.push(turn.current_stage);
      if (turn.current_stage === "script" && reviseScriptRound) {
        const round = reviseScriptRound;
        reviseScriptRound = 0;
        const content = `脚本修改第 ${round} 版：保留主旨并完善段落 ${round}`;
        return {
          schema_version:2, type:"revise_document", assistant_message:`已按第 ${round} 轮意见修订脚本`,
          document:videoCreationDocumentSchema.parse({...turn.document, revision:turn.document.revision+1,
            shots:requireVideoCreationDocument(turn.document).shots.map((shot,index)=>index===1?{...shot,caption:content}:shot),
            artifacts:[...turn.document.artifacts,{id:"script-feedback",revision:round,kind:"text",content,
              digest:createHash("sha256").update(content).digest("hex"),dependencies:[]}],
          }),
        };
      }
      if (!requireVideoCreationDocument(turn.document).shots.length) return {
        schema_version: 2,
        type: "revise_document",
        assistant_message: "第一轮：脚本和分镜草案",
        document: videoCreationDocumentSchema.parse({
          ...turn.document,
          revision: turn.document.revision + 1,
          brief: {
            ...turn.document.brief,
            output: {
              ...requireVideoCreationDocument(turn.document).brief.output,
              duration_frames: 90
            }
          },
          shots: [0, 1, 2].map(i => ({
            id: `shot_${i}`,
            intent: `镜头${i + 1}`,
            caption: `字幕${i + 1}`,
            duration_frames: 30,
            candidates: [],
            locked: {
              visual: false,
              duration: false,
              caption: false
            }
          }))
        })
      };
      return {
        schema_version: 2,
        type: "submit_review",
        assistant_message: `第${modelCalls}次回复：请审阅本阶段`,
        stage: turn.current_stage,
        document_revision: turn.document.revision,
        artifacts: turn.document.artifacts.map(({id,revision})=>({id,revision})),
        summary: "可继续反馈"
      };
    }
  });
  entry.controller.dependencies.runners = new DesktopCreationRunnerFactory({
    entry,
    runtime: fixture.runtime,
    commands: async () => [createCreationComposeCommand()],
    skills: {
      resolve: () => skill
    },
    verifyArtifact: forbidden,
    catalogChanges: async (scope, after) => unwrapResource(await new FileResourceCatalog({
      root,
      describe: describeResource
    }).changes({
      actor: "agent",
      task_scope: scope,
      allow_global: true
    }, {
      scope,
      after_revision: after,
      limit: 64
    }))
  });
  const service = new CreationTaskSessionService({
    entry,
    metadata,
    clock,
    planner: {
      recoverGenerate: forbidden,
      approve: forbidden,
      cancel: forbidden,
      get: async () => undefined,
      plan: forbidden,
      reject: forbidden
    }
  });
  let utilityListener: (event: UtilityEvent) => void = () => {},
    ready = () => {};
  const host = new UtilityTaskSessionHost({
    service,
    clock,
    post: event => utilityListener(event)
  });
  const pendingHandles = new Set<Promise<void>>();
  const handleErrors: unknown[] = [];
  let handlesStarted = 0, handlesSettled = 0;
  let ownedClient: TaskSessionUtilityClient | undefined;
  let ownedHandlers: TaskSessionIpcHandlers | undefined;
  let backendSettled = false;
  let teardownPromise: Promise<void> | undefined;
  const teardown = (): Promise<void> => teardownPromise ??= (async () => {
    const errors: unknown[] = [];
    for (const dispose of [
      () => cleanup(), () => ownedHandlers?.dispose(), () => ownedClient?.dispose(),
    ]) {
      try { dispose(); } catch (error) { errors.push(error); }
    }
    while (pendingHandles.size) await Promise.allSettled([...pendingHandles]);
    backendSettled = true;
    try { host.dispose(); } catch (error) { errors.push(error); }
    console.log(JSON.stringify({ phase: "owned-backend-drained", handlesStarted, handlesSettled, pending: pendingHandles.size }));
    if (handlesStarted !== handlesSettled) errors.push(new Error("Owned handles remain unsettled"));
    if (handleErrors.length || errors.length) {
      throw new AggregateError([...handleErrors, ...errors], "Owned fixture teardown failed");
    }
  })();
  fixtureTeardowns.set(root, { teardown, backendSettled: () => backendSettled });
  const request = (command: Parameters<typeof host.handle>[0]): void => {
    const promise = host.handle(command);
    handlesStarted++;
    pendingHandles.add(promise);
    void promise.then(
      () => { handlesSettled++; pendingHandles.delete(promise); },
      error => { handlesSettled++; pendingHandles.delete(promise); handleErrors.push(error); },
    );
  };
  let bodyFailed = false;
  let bodyError: unknown;
  try {
  let sequence = 0;
  const client = ownedClient = new TaskSessionUtilityClient({
    clock,
    nextRequestId: () => `request_${String(++sequence).padStart(26, "0")}`,
    requestTimeoutMs: 300000, // Match the production task-session client, not a shorter fixture-only timeout.
    timer: {
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>)
    },
    supervisor: {
      subscribe: listener => {
        const prior = utilityListener;
        utilityListener = listener;
        return () => { if (utilityListener === listener) utilityListener = prior; };
      },
      onGenerationDisposed: () => () => {},
      onGenerationReady: listener => {
        const prior = ready;
        ready = listener;
        return () => { if (ready === listener) ready = prior; };
      },
      request
    }
  });
  await host.initialize();
  ready();
  const frame = {
    detached: false,
    frameToken: "frame",
    origin: "onepix://app",
    parent: null,
    processId: 1,
    routingId: 1,
    top: null as unknown,
    url: "onepix://app/index.html",
    isDestroyed: () => false
  };
  frame.top = frame;
  let rendererListener: (event: unknown) => void = () => {};
  const sender = {
    send: (_channel: string, event: unknown) => rendererListener(event)
  };
  const handlers = ownedHandlers = new TaskSessionIpcHandlers({
    appOrigin: "onepix://app",
    client,
    frameResolver: {
      resolveCurrent: () => frame as import("../../src/main/sender-policy.js").ResolvedFrame
    },
    senderLifecycle: {
      isDestroyed: () => false,
      onDestroyed: () => () => {},
      onNavigated: () => () => {}
    }
  });
  handlers.activate();
  let loseEditReply = false;
  const requests: unknown[] = [];
  const confirmationRequests: Array<{ request: unknown; done: Promise<void>; error?: unknown }> = [];
  let inflightReads = 0;
  const api = createTaskSessionApi({
    subscribe: (_channel, listener) => {
      const prior = rendererListener;
      rendererListener = listener;
      return () => { if (rendererListener === listener) rendererListener = prior; };
    },
    invoke: async (channel, request) => {
      requests.push(structuredClone(request));
      const start = Date.now();
      const resultPromise = handlers.routes.get(channel as TaskSessionIpcChannel)!({ sender, senderFrame: frame }, request);
      if (channel === "task-session:creation-confirm-review") {
        const tracked: typeof confirmationRequests[number] = { request, done: Promise.resolve() };
        tracked.done = resultPromise.then(() => { mark("confirm-ipc-returned"); }, error => { tracked.error = error; mark("confirm-ipc-failed"); });
        confirmationRequests.push(tracked);
      }
      if (channel === "task-session:get") inflightReads++;
      let result;
      try { result = await resultPromise; }
      finally {
        if (channel === "task-session:get") inflightReads--;
        console.log(JSON.stringify({ channel, elapsed_ms: Date.now()-start, at_ms: Date.now()-started, request, inflightReads }));
      }
      if (loseEditReply && channel === "task-session:creation-edit") {
        loseEditReply = false;
        throw Error("Response lost after commit");
      }
      return result;
    }
  });
  const id = `task_session_${"q".repeat(26)}`;
  mark("initial-create-start");
  await api.createAgent({
    schema_version: 1,
    task_session_id: id,
    idempotency_key: `task_session_operation_${"q".repeat(26)}`,
    display_title: "三轮实际服务交互",
    output_policy: "global",
    initial_message: "创建三镜头",
    agent_composition: {
      schema_version: 3,
      source_selections: {
        knowledge: [],
        skills: []
      }
    },
    creation_authorization: {
      schema_version: 1,
      execution_policy: {
        mode: "interactive"
      },
      capabilities: ["creation.compose"],
      budget: {
        max_calls: 16,
        // This review/transport fixture uses an unpriced controlled model port;
        // forbidden provider/kernel entry points enforce the absence of paid media.
        cost_policy: {
          kind: "unknown_allowed"
        }
      }
    }
  });
  mark("initial-create-complete");
  const appApi = {
    taskSession: api,
    taskResources: taskResourceApi(),
    agent: {
      current: async () => ({
        schema_version: 1,
        availability: {
          available: false,
          reason: "fixture"
        }
      }),
      subscribe: () => () => {}
    },
    library: {
      list: async () => ({
        items: [],
        limit: 100,
        offset: 0,
        total: 0
      })
    }
  } as unknown as OnePixApi;
  render(<LocaleProvider settings={{
    get: async () => ({
      ui_language: "zh-CN"
    }),
    update: async s => s
  }} systemLanguages={["zh-CN"]}><TaskSessionRoute api={appApi} taskSessionId={id} utilityReady /></LocaleProvider>);
  await screen.findByText("第一轮：脚本和分镜草案", {}, {
    timeout: 15000
  });
  await screen.findByText("第2次回复：请审阅本阶段", {}, {
    timeout: 15000
  });
  mark("renderer-loaded");
  const original = await api.get({
    schema_version: 1,
    task_session_id: id
  });
  loseEditReply = true;
  const caption = within(openCreationDetails()).getByRole("textbox", { name: "镜头 1 字幕" });
  fireEvent.change(caption, {
    target: {
      value: "用户修改字幕"
    }
  });
  fireEvent.blur(caption);
  await screen.findByText("上一项操作的结果尚未确认。发送“继续”或“重试”即可核对并恢复原操作，也可以补充需要调整的要求。", {}, {timeout:15000});
  expect(screen.queryByRole("button", { name: "重试原操作" })).toBeNull();
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "关闭" }));
  const recoveryMessage = screen.getByRole("textbox", { name: "对话消息" });
  await pasteDraft(recoveryMessage, "重试原操作");
  await waitFor(() => expect(screen.getByRole("button", { name: "开始" })).toHaveProperty("disabled", false), {
    timeout: 15000
  });
  fireEvent.click(screen.getByRole("button", { name: "开始" }));
  await waitFor(() => expect(screen.queryByText("上一项操作的结果尚未确认。发送“继续”或“重试”即可核对并恢复原操作，也可以补充需要调整的要求。")).toBeNull(), {
    timeout: 15000
  });
  const edits = requests.filter(value => typeof value === "object" && value !== null && "edit" in value);
  expect(edits).toHaveLength(2);
  expect(edits[0]).toEqual(edits[1]);
  expect((await entry.sessions.get(id))!.document.revision).toBe(original.creation_document!.revision + 1);
  const review = original.creation!.pending_review!;
  await expect(api.creationConfirmReview({
    schema_version: 1,
    task_session_id: id,
    expected_revision: original.creation!.aggregate_revision,
    document_revision: review.document_revision,
    operation_id: `task_session_operation_${"r".repeat(26)}`,
    review_id: review.id,
    stage: review.stage
  })).rejects.toMatchObject({
    code: "conflict"
  });
  mark("edit-retry-complete");
  const sendFeedback = async (index: number, message: string) => {
    const current = await api.get({schema_version:1, task_session_id:id});
    await api.send({schema_version:1, task_session_id:id, expected_revision:current.revision,
      idempotency_key:`task_session_operation_${String(index).padStart(26,"0")}`, message});
    await waitFor(() => expect(screen.getByText("确认此版本并继续")).toHaveProperty("disabled",false), {timeout:15000});
  };
  const confirmCurrent = async () => {
    const prior = (await entry.sessions.get(id))!.session.confirmations.length;
    const previousRequests = confirmationRequests.length;
    fireEvent.click(screen.getByText("确认此版本并继续"));
    await waitFor(() => expect(confirmationRequests).toHaveLength(previousRequests + 1));
    await confirmationRequests.at(-1)!.done;
    expect(confirmationRequests.at(-1)!.error).toBeUndefined();
    await waitFor(async () => expect((await entry.sessions.get(id))!.session.confirmations.length).toBe(prior+1), {timeout:15000});
    await waitFor(() => expect(screen.getByText("确认此版本并继续")).toHaveProperty("disabled",false), {timeout:15000});
  };
  await sendFeedback(10,"保留字幕修改并提交当前阶段审阅");
  await confirmCurrent(); // brief -> research
  await confirmCurrent(); // research -> script
  const script = (await entry.sessions.get(id))!;
  expect(script.session.current_stage).toBe("script");
  const confirmations = script.session.confirmations.length;
  for (let round=0; round<3; round++) {
    mark(`script-feedback-${round}-start`);
    reviseScriptRound = round+1;
    await sendFeedback(20+round,`脚本阶段第 ${round+1} 轮修改，暂不确认`);
    const state = (await entry.sessions.get(id))!;
    expect(requireVideoCreationDocument(state.document).shots[1]!.caption).toBe(`脚本修改第 ${round+1} 版：保留主旨并完善段落 ${round+1}`);
    expect(state.document.revision).toBe(script.document.revision+(round+1));
    expect(state.document.artifacts).toHaveLength(round+1);
    expect(state.session.current_stage).toBe("script");
    expect(state.session.confirmations).toHaveLength(confirmations);
    expect(modelStages).not.toContain("assets");
    await screen.findByText(`脚本阶段第 ${round+1} 轮修改，暂不确认`,{}, {timeout:15000});
    const work = openCreationDetails();
    expect(within(work).getAllByText(`脚本修改第 ${round+1} 版：保留主旨并完善段落 ${round+1}`).length).toBeGreaterThan(0);
    fireEvent.click(within(work).getByRole("button", { name: "关闭" }));
    mark(`script-feedback-${round}-returned`);
  }
  await confirmCurrent(); // only the final exact script version advances
  expect((await entry.sessions.get(id))!.session.current_stage).toBe("storyboard");
  expect(modelStages).not.toContain("assets");
  await confirmCurrent();
  expect((await entry.sessions.get(id))!.session.current_stage).toBe("assets");
  expect(modelStages.filter(stage=>stage==="assets")).toHaveLength(1);
  expect(requireVideoCreationDocument((await entry.sessions.get(id))!.document).shots[0]!.caption).toBe("用户修改字幕");
  expect(modelCalls).toBeGreaterThanOrEqual(5);
  await writeFile(join(freshOutputRoot("live-stage-integration"),"final.json"), JSON.stringify({
    detail: await api.get({
      schema_version: 1,
      task_session_id: id
    }),
    state: await entry.sessions.get(id),
    modelCalls
  }, null, 2));
  } catch (error) {
    bodyFailed = true;
    bodyError = error;
    throw error;
  } finally {
    try { await teardown(); }
    catch (error) {
      if (bodyFailed) throw new AggregateError([bodyError, error], "Body and teardown failed");
      throw error;
    }
  }
}, 300000);
