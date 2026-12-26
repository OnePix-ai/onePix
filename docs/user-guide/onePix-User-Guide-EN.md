# onePix User Guide

Desktop preview · English · [简体中文](onePix-User-Guide-ZH.md)

> This guide covers the development build. *City Lights* illustrates the workspace. *A Letter on the Last Bus* is a separate hands-on tutorial. The version number in the screenshots belongs to the demo environment. See [GitHub Releases](https://github.com/OnePix-ai/onePix/releases) for available installers and features.

Use onePix to plan and produce videos in conversation or create them in one click from a form. This guide covers model setup, creation modes, a short drama episode, and how to preview, save, and archive the result.

![Figure 1. The New task workspace has projects and tasks on the left, the composer in the center, and files on the right. Configure a planning model to submit a conversation task.](images/en/workspace.png)

*Figure 1. The New task workspace has projects and tasks on the left, the composer in the center, and files on the right. Configure a planning model to submit a conversation task.*

## Where to start

- [Install and update](#install-and-update)
- [Set up models and a workspace](#set-up-models-and-a-workspace)
- [Use onePix from a third-party Agent](#use-onepix-from-a-third-party-agent)
- [Create video in conversation](#create-video-in-conversation)
  - [Work with several specialists](#work-with-several-specialists)
- [Create in one click from a form](#create-in-one-click-from-a-form)
- [Make the short drama episode](#make-the-short-drama-episode)
- [Review the episode and continue](#review-the-episode-and-continue)
- [Preview and export the result](#preview-and-export-the-result)
- [Manage assets and creative resources](#manage-assets-and-creative-resources)

## Install and update

Choose the installer for your computer. On Mac, choose the Intel (x64) or Apple Silicon (arm64) DMG, open it, and drag onePix to Applications. On Windows x64, run the EXE and follow the installer prompts. [Download from GitHub Releases](https://github.com/OnePix-ai/onePix/releases)

Mac previews with an ad-hoc signature can still prompt for approval because they lack Apple notarization. If macOS cannot verify onePix, confirm that the DMG came from the release page and that its SHA-256 matches that release's `SHA256SUMS.txt`. After attempting to open onePix, go to **System Settings → Privacy & Security** and select **Open Anyway** if the option appears. If macOS reports that the app is damaged, use a newer installer or report the release version and Mac chip type to the project. [Apple Support](https://support.apple.com/en-us/102445)

To update an existing installation, go to **Settings → About onePix → Updates** and select **Check for updates**. After onePix downloads and verifies the update, select **Install update** to open the new installer. Quit onePix before replacing the app on Mac or completing the installer on Windows.

## Set up models and a workspace

1. Open **Settings → Model providers** from the sidebar. Click **Add provider**, choose the type, enter an alias and any required address or model ID, then click **Create provider**.
2. Enter the credentials on the provider card. Click **Save Provider**, then **Test** or **Validate**. Refresh models or voices when offered and make sure the provider is enabled.
3. Choose defaults under **Global model settings** and click **Save global settings**. The first selection of an Agent planning model runs a small capability check, which the provider may bill.

![Figure 2. Global model settings let you assign a default or have the Agent select an eligible model.](images/en/model-settings.png)

*Figure 2. Global model settings let you assign a default or have the Agent select an eligible model.*

| **Setting** | **Effect and initial value** |
| --- | --- |
| Global models | Agent planning, text, vision, image, video, speech, and transcription. Configure the roles your task needs. Automatic selects from eligible models. |
| Timeout and concurrency | New provider timeout defaults to 600,000 ms, with a maximum of 1,800,000 ms. Concurrency is the number of simultaneous requests and varies by provider. |
| Call and cost limits | Off by default under Task configuration. Turning them on starts at 8 model calls, 30 tool calls, and 1 accounting unit, respectively. Creation rounds share the limits. |
| Automatic recovery | Defaults to 2 additional no-progress attempts. Set 1–10 when enabled. Recovery uses the original task permissions and limits. |

**Projects.** In the sidebar, use **Create folder project**, select a local folder, name the project, and click **Create and open**. A new task saves its results to its project, or to the global workspace if it has no project. Search for an output folder by task name or ID in the file tree. You can copy the ID from under the task title. Use the project menu to relocate a moved folder. To switch interface languages, open **Settings → General → Language**.

## Use onePix from a third-party Agent

Open **Settings** and find **CLI Skill** under **About onePix** on the right. Click **Install** to see detected local Agents that support one-click installation. Select the ones you want and click **Install for selected agents**. Supported clients include Codex, Qwen Work (千问办公), WorkBuddy, DeepSeek Harness, and OpenCode. For clients that require manual import, such as Doubao Work, click **Download** to save a ZIP, extract it, and import the Skill folder in your Agent. The ZIP points to the local onePix installation. Install or download again from onePix after moving the app or switching computers.

The desktop installer includes `onepix-cli`, which runs the local onePix CLI. The app running from source provides `onepix-cli-dev`, which runs the CLI built from that checkout. The Agent needs local shell access and Node.js on the same computer and under the same user account as onePix. A cloud-hosted Agent needs a way to run its commands on that computer. You can close the onePix window during production.

Configure and verify models under **Settings → Model providers**, then save defaults under **Global model settings**. An Agent task can use those defaults or specify its own model. onePix reads the saved credentials locally. Enter provider keys in Settings. If the Skill flags a missing or unclear choice, finish the setup in Settings or in the relevant project or task workspace.

Ask your Agent to use the Skill and provide the project, authorized source files, and delivery requirements. You can ask it to return the task ID and final video path. The task appears under its project. Global tasks appear under **Other**. If the desktop app is already open, click **Refresh projects and tasks** beside the **Projects** heading in the sidebar, then find the task by title.

The CLI one-click catalog covers Script, Assets, Avatar, Motion, and Transfer. Short drama and series can use Agent planning and approval when the task has the required work type and authorization. Use the onePix workspace to set up and review those tasks. Series tasks need a project. The current CLI end-to-end test covers the Script workflow. For terminal commands, request formats, and source debugging, see the [CLI engineering guide](../agent-planning.md#third-party-agent-skill).

## Create video in conversation

Open **New task** and describe the purpose, audience, output and details to preserve. The Agent selects the workflow. You can also say “Generate directly”, “Show me a plan first” or “Review each stage”. Use the approval card for pending reviews.

Use **+** for materials, context, knowledge, skills or render styles. You can also preview files on the right and choose **Reference in current task**. Click the microphone to dictate an editable draft. The first use downloads SenseVoice for local transcription. Manage voice input, auto review and session search under **Settings → Built-in plugins**.

In a new task or an existing conversation, select multiple files and drag them into the input, or copy the files and press **⌘V** (**Ctrl+V** on Windows or Linux). For example, add a script, reference image and recording together. Pasting a path as text inserts plain text. Check the attachments before sending. Use **×** to remove one and keep the original file.

onePix references workspace files and folders and privately imports selected external files. For an outside folder, select the individual files you need. A task can include up to 16 file references. onePix extracts text from PDFs and DOCX files locally. If a scan has no selectable text, export it as text first.

| **What to request in your brief** | **What happens after you submit** | **When to use it** |
| --- | --- | --- |
| Plan, then execute | Review the plan scope, inputs, models, and available cost details. Choose Revise to change it, or Approve generation to execute within the approved scope. | You want to confirm the scope before production. |
| Interactive stage reviews | The task pauses at applicable stages. Preview the current result, send feedback, or choose Confirm this version and continue. | You want checkpoints for a short drama or complex task. |
| Create directly | The task runs within the current authorization. The flow has no mandatory plan or stage review. | Your brief is ready for a single submission. |

![Figure 3. Reviewing the storyboard for City Lights with the Trace button at the top right.](images/en/conversation.png)

*Figure 3. Tasks open directly to the conversation. Select Trace to filter model and tool calls. Close the dialog to return to your place in the conversation.*

### Before you send

Choose **Session permission** in the composer. **Settings → General → Default permission** only affects new conversations. Auto review can incur extra model calls. Workspace boundaries, protected media and production approvals still apply under Full access.

**Model settings** covers planning, text, vision, image, video, speech, and transcription for the task. **Thinking** offers Automatic, Fast, and Deep. The effective behavior depends on the model and connection.

The Agent can search, browse public pages and download media when needed. Use **Settings → Search services** to disable access, restrict it to search or set operation, request, data and time limits. Search requires an enabled connector. Say “Do not browse the web” to skip research for this request. The selected models may still need a network connection. Say “Only use existing clips to edit” to preserve your selection and prevent new media generation.

### Choose creative skills, find takes and adjust a cut

Use **＋ → Add skill** to choose one or more methods. Screenwriting (`screenwriting`) shapes scene objectives, turns and dialogue. Film directing (`film-directing`) covers blocking, eyelines, performance and cut points. Cinematography (`cinematography`) covers shot size, camera placement, movement and lighting. You can use them together for a text-only plan.

> Plan a 15-second goodbye at a train station. Write three lines with subtext, mark each actor's movement and eyeline, then specify framing, camera position and lighting for each shot. Stop at the plan.

In the material library or the conversation picker, turn on **Semantic search** and try “sunset beach wide shot.” The local search recognizes common English and Chinese production concepts in names, descriptions and tags. Results show matching terms and rank within each scope. Partial matches are possible. Preview the take before using it. Search does not scan the underlying footage or audio. Turn off the switch for literal matching.

With a timeline available, expand **Precision editing** in the work details. Select a target and check the frame positions before applying. Positive offsets move later and negative offsets move earlier. All four operations keep the total length.

| Operation | When to use it |
| --- | --- |
| Roll | Give the outgoing shot four extra frames by shortening the next shot by four frames. |
| Slip | Keep the video clip in place and change the part of the source it uses. |
| Slide | Move the middle clip intact and trim its neighbors. |
| J/L cut | Adjust the source audio independently. Start the next shot's sound early for a J cut or extend the outgoing sound for an L cut. |

The source audio clips must touch and be unlocked. Across two tracks, each must contain just one clip. Confirm that you want to retain any affected transition settings. Recompose to check the remaining source frames and review the seam.

### Reuse project decisions

With session search enabled, write each decision on its own line in a project conversation. Use the same key to update it. Forgetting a decision leaves your original messages intact.

```text
Project memory: Kiki = long-haired ginger cat
Project memory: Dad = always off camera
Forget project memory: old opening
```

The Agent includes up to 16 decisions from recent conversations in the same project. Turning off session search stops adding them to new requests. Use project knowledge for a permanent character guide.

### Work with several specialists

In the current conversation, say who should look at what. You can ask for independent opinions or a second round of peer review.

> Ask the director whether shot 14 reveals the visitor too early. Have the editor compare the two cuts. Ask them to review each other's findings and explain any disagreement. Keep the original edit for now.

The main Agent can involve 1–5 specialists at a time, with up to 3 working in parallel. You can also ask a researcher to compare existing sources, an asset librarian to shortlist takes, or a troubleshooter to explain a failed step. Specialists use approved excerpts and measurements. They cannot browse independently, change your work or start a new shoot.

1. Open **Agent collaboration** in the conversation. Check the stage, revision and progress. Expand a row such as **Director · Analysis · Completed** for the assignment, advice, sources and tools. A skill appears when the specialist used it. Timing and token counts appear when available.
2. Check **Peer review** to see whose advice each specialist considered. Read the main Agent's reply for the reasoning behind its choices. Open **Trace** and filter by **Agent** to compare activity. A copied trace leaves out assignments, advice and source details.
3. A direct follow-up uses one remaining text model call, keeps the original assignment’s read scope and leaves the work unchanged. To question a completed opinion, click **Ask Director**. Keep the address in the composer, add your question and send it. Expand **History for Director** on the follow-up to read the earlier exchange. To ask the main Agent to reconsider a suggestion, click **Give feedback to the main agent**, add your comments and send. Both buttons prepare a draft. The existing permissions and review policy still apply.

Each specialist uses one text model call per round. Peer review runs only if at least two first-round opinions succeed. Allow up to four specialist calls for the example above, plus the main Agent's decisions and reply. If one role fails, the other opinions remain available. Stopping the task stops the team.

Sampling frames and transcribing dialogue may cost extra. Sampled frames cannot verify continuous motion or lip sync. Recheck a revised cut, especially the transitions.

For the CLI, use `tasks` to find the session, `inspect` to read the opinions and `feedback` to reply. Start a question with `@director#<action_event_id>` using the recorded action ID. An ordinary message goes to the main Agent. See the [CLI examples](../../skills/onepix-cli-dev/references/requests.md#agent-collaboration).

### Calculate timecodes

On macOS, sessions with Auto review or Full access can use JavaScript, Python or Bash builtins to calculate timecodes from inline data. The calculation cannot open project files or use the network. Fetching a public HTTPS text page requires permission to browse.

### Follow submitted jobs

In the cloud task list, choose to wait and download the original job for up to five minutes. Episode manifests can wait for running dependencies and recover completed videos whose local registration was interrupted. Keep the original manifest, batch ID and preflight digest to resume after an exit. Keep the app or CLI running while waiting.

## Create in one click from a form

Open **New task → Manual parameters**. For Script, Assets, Avatar, Motion, Transfer or Batch, fill out the required fields, choose available capabilities and click **Create**. For **Manifest**, check the manifest before starting production.

![Figure 4. Select Script under Manual parameters and fill out the form.](images/en/manual-parameters.png)

*Figure 4. Select Script under Manual parameters and fill out the form.*

| **Tab** | **Inputs and common settings** |
| --- | --- |
| Script | In Generate, enter a topic or outline under Script and set 1–100 scenes (default 5). In Fixed, paste a script and split by paragraph, line, or sentence. Visual options are Image, Video, and Deterministic. |
| Assets | Select at least one image or video. Choose analysis and text models, direction, and duration. Set 15–120 seconds (default 30), with optional narration. |
| Avatar | Choose Product or Custom. Supply narration, a character, a voice, and a video capability. Product mode also needs product details. Reference audio depends on the voice capability. |
| Motion | Select source images, a motion prompt, and an Image-to-Video capability. The first selected image is used as the starting frame. |
| Transfer | Select a character image and a reference video, then enter an action prompt. Reference duration is measured in whole seconds, up to 30. |
| Batch | Enter one topic per line (1–100) and an optional title prefix. Defaults are 5 scenes, 8–24 narration words, and 30–60 visual prompt words. |
| Manifest | Choose a project, paste the production manifest JSON and click **Check manifest**. Review new video calls and asset references before selecting **Start production**. Choose **Episode status** to look up an episode, shot or take. |

**Common Script settings.** FPS is 1–120 (default 30). BGM can loop or truncate, with volume 0–1 (default 0.20). Speech speed, voices, and reference audio depend on the speech capability. RunningHub concurrency is 1–8 (default 1).

## Make the short drama episode

A Letter on the Last Bus is an original vertical episode of about 12–15 seconds. Set up an Agent planning model, image generation that accepts multiple references, first-frame image-to-video, and speech synthesis with two English voices. Available image, shot, and audio settings depend on the models you select.

1. Open **New task** and choose a project if needed. If available, select **short-drama** from **+ → Add skill**.
2. Check the models and task limits, paste the brief below and click **Start**.

### Brief to paste

```text
Review each stage. Do not browse the web. Make an original single episode titled A Letter on the Last Bus. Use vertical 9:16, aim for about 12–15 seconds, and deliver an MP4. At a rainy bus stop at night, two fictional adults, Lin Yu and Zhou Bai, wear a blue raincoat and a gray coat respectively. Keep their clothes, the bus stop sign, and the envelope consistent across three shots.

Shot 1, about 3 seconds. The stop is empty. The sign flickers. No dialogue.
Shot 2, about 4 seconds. Lin looks down the road. Off screen, Lin says “Did you get a letter too?”
Shot 3, about 5 seconds. Zhou holds up the envelope. Off screen, Zhou says “I did. It was sent tomorrow.”

Use a different English voice for each character and a separate caption for each off-screen line. Keep the rain quiet enough to hear the dialogue. Adjust shot lengths to the measured speech and model capabilities.
```

![Figure 5. The brief for A Letter on the Last Bus.](images/en/short-drama-brief.png)

*Figure 5. Ask for stage reviews in the brief and specify the aspect ratio, duration, shots and dialogue.*

## Review the episode and continue

Open **Current work** in the task. When it pauses, check the stage and revision and open the available preview. Shot duration is in frames. At 30 FPS, 90 frames is about 3 seconds. Under **Production assets and dialogue**, look for available character views, dialogue, and **Formal storyboards**.

![Figure 6. Plan review for A Letter on the Last Bus.](images/en/plan-review.png)

*Figure 6. If a plan appears first, check its scope and steps before approval. Actual cost and runtime depend on execution.*

![Figure 7. Stage review for A Letter on the Last Bus.](images/en/stage-review.png)

*Figure 7. Check dialogue, captions and shot durations when reviewing the script. Ask for changes in chat.*

| **Stage when shown** | **What to check in A Letter on the Last Bus** |
| --- | --- |
| Brief and script | Two characters, one location, and three shots in the intended order. Each line belongs to the right character, and the voices are distinct. |
| Assets and shots | The blue raincoat, gray coat, bus stop sign, and envelope stay consistent. Check framing and space for captions at the delivery aspect ratio. |
| Rough cut and final | Play from the start. Check dialogue and captions, ambience level, transitions, delivery aspect ratio, and duration. |

To request a change, state which part to revise and which materials to reuse. For example, “Wrap the shot 3 caption onto two lines. Reuse the dialogue audio and video.” Check the revision, then click **Confirm this version and continue**. Changes to a line or voice may require regeneration under the original task authorization.

### Extend it into a series

In conversation, specify the number and target length of episodes, which to produce first, and the cast, voices, and locations to reuse. When the series view is available, use **Select episode** for progress and results, or **Open this episode task** when the episode has its own task.

## Preview and export the result

1. Open the task from its project or history. Expand the right panel if needed, then find generated output below the files.
2. Choose the delivery version in **Generated versions**. Play the video and check the picture, captions, and sound.
3. Click **Save final video** and select a destination for the MP4. Choose **Export archive** to save a ZIP with the manifest and eligible retained artifacts.

![Figure 8. Versions, preview and save controls in the right sidebar.](images/en/generated-output.png)

*Figure 8. A still-frame preview of Last Train from City Lights shows where to save a video.*

### Archive and restore tasks

1. In the left sidebar, select **… → Archive task** on a finished task. It leaves the main list and search results. Archiving keeps the conversation, versions and project files in place and does not free disk space. Use **Export archive** in the right sidebar for a ZIP file.
2. Open **Settings → Archived tasks**. Choose a project or **No project**. Search by title, task ID or words from the latest user message.
3. Select **Restore**, then **Open task** to return to the conversation. Restoring does not submit another generation request.

Settled conversations and completed, failed or cancelled runs are eligible. Drafts, active jobs and tasks awaiting approval or review stay visible. Archive or restore a series from its parent task. Wait for pending episodes and queued messages to finish first.

### Common problems

| **What you see** | **What to do** |
| --- | --- |
| Start or Create is unavailable | Complete the required inputs and select compatible models or workflows. If planning verification is pending, return to the provider card in Settings. |
| Provider error or a limit is reached | Read the task message and check credentials, provider state, and task limits. Generation pauses if it requires a trusted cost ceiling and one is unavailable. |
| Interrupted or outcome unconfirmed | Use Resume task or Check task recovery when offered. If prompted in conversation, send “continue” or “retry” to check the original operation. |
| No final video in the right panel | Check whether the task is still running and confirm the selected version. Refresh media if the preview expired and check access to the project folder. |

## Manage assets and creative resources

Open **Assets** from the sidebar for materials and styles. **Knowledge** holds retrievable guidelines and references. **Skill library** holds reusable methods. When selecting a global or project scope, check which resources the task can access.

![Figure 9. The selected platform scene appears in the asset library preview.](images/en/assets.png)

*Figure 9. Select an asset to see its preview, versions and references.*

![Figure 10. The Styles tab in Assets provides scope, preview, and task controls.](images/en/styles.png)

*Figure 10. The Styles tab in Assets provides scope, preview, and task controls.*

| **Resource** | **How to use it** |
| --- | --- |
| Materials | Go to Assets → Materials to create text or import files. The right panel shows available previews, versions, and references. Common image, audio, MP4, and document formats are supported. |
| Styles | Go to Assets → Styles. Find a style, use it for a task, or copy it for editing. Local previews can check layout in 9:16, 16:9, or 1:1. Use Validate generation intent for art and camera behavior. |
| Knowledge | Create a collection or document, or import UTF-8 TXT, MD, SRT, or VTT up to 256 KiB. Relevant knowledge is retrieved on demand and can also be added from the task toolbar. |
| Skills | Browse built-in skills or create one with instructions, stages, examples, and dependencies. Save, validate, and enable it where offered, then reference it with Add skill. |

**Material import size limits.** PNG, JPEG, and WebP up to 16 MiB. MP3, WAV, and M4A up to 64 MiB. MP4 up to 512 MiB. TXT, MD, PDF, and DOCX up to 20 MiB.
