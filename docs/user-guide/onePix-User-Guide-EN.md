# onePix User Guide

Desktop preview · English · [简体中文](onePix-User-Guide-ZH.md)

From your first task to a finished video

Use onePix to plan and produce videos in conversation or create them in one click from a form. This guide covers model setup, creation modes, a short drama episode, and how to preview, save, and archive the result.

![Figure 1. The New task workspace has projects and tasks on the left, the composer in the center, and files on the right. Configure a planning model to submit a conversation task.](images/en/workspace.png)

*Figure 1. The New task workspace has projects and tasks on the left, the composer in the center, and files on the right. Configure a planning model to submit a conversation task.*

## Where to start

- [Install and update](#install-and-update)
- [Set up models and a workspace](#set-up-models-and-a-workspace)
- [Use onePix from a third-party Agent](#use-onepix-from-a-third-party-agent)
- [Create video in conversation](#create-video-in-conversation)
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

1. Open **Settings** from the sidebar. Under **Providers**, click **Add provider**, choose the type, enter an alias and any required address or model ID, then click **Create provider**.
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

**Projects.** In the sidebar, use **Create folder project**, select a local folder, name the project, and click **Create and open**. A new task saves its results to its project, or to the global workspace if it has no project. Search for an output folder by task name or ID in the file tree. You can copy the ID from under the task title. Use the project menu to relocate a moved folder. To switch interface languages, open **Settings → Language**.

## Use onePix from a third-party Agent

Open **Settings** and find **CLI Skill** on the right. Click **Install** to see detected local Agents that support one-click installation. Select the ones you want and click **Install for selected agents**. Supported clients include Codex, Qwen Work (千问办公), WorkBuddy, DeepSeek Harness, and OpenCode. For clients that require manual import, such as Doubao Work, click **Download** to save a ZIP, extract it, and import the Skill folder in your Agent. The ZIP points to the local onePix installation. Install or download again from onePix after moving the app or switching computers.

The desktop installer includes `onepix-cli`, which runs the local onePix CLI. The app running from source provides `onepix-cli-dev`, which runs the CLI built from that checkout. The Agent needs local shell access and Node.js on the same computer and under the same user account as onePix. A cloud-hosted Agent needs a way to run its commands on that computer. You can close the onePix window during production.

Configure and verify models under **Settings → Providers**, then save defaults under **Global model settings**. An Agent task can use those defaults or specify its own model. onePix reads the saved credentials locally. Enter provider keys in Settings. If the Skill flags a missing or unclear choice, finish the setup in Settings or in the relevant project or task workspace.

Ask your Agent to use the Skill and provide the project, authorized source files, and delivery requirements. You can ask it to return the task ID and final video path. The task appears under its project. Global tasks appear under **Other**. If the desktop app is already open, click **Refresh projects and tasks** beside the **Projects** heading in the sidebar, then find the task by title.

The CLI one-click catalog covers Script, Assets, Avatar, Motion, and Transfer. Short drama and series can use Agent planning and approval when the task has the required work type and authorization. Use the onePix workspace to set up and review those tasks. Series tasks need a project. The current CLI end-to-end test covers the Script workflow. For terminal commands, request formats, and source debugging, see the [CLI engineering guide](../agent-planning.md#third-party-agent-skill).

## Create video in conversation

Open **New task** and describe the purpose, audience, deliverable, and details to preserve. Use the toolbar to choose a mode, models, skills, and knowledge. To use a workspace file, preview it on the right, choose **Reference in current task**, and grant source read access as needed.

| **Creation mode** | **What happens after you submit** | **When to use it** |
| --- | --- | --- |
| Plan, then execute (Recommended) | Review the plan scope, inputs, models, and available cost details. Choose Revise to change it, or Approve generation to execute within the approved scope. | You want to confirm the scope before production. |
| Interactive stage reviews | The task pauses at applicable stages. Preview the current result, send feedback, or choose Confirm this version and continue. | You want checkpoints for a short drama or complex task. |
| Create directly | The task runs within the current authorization. The flow has no mandatory plan or stage review. | Your brief is ready for a single submission. |

![Figure 3. Plan review in an illustrative task. Check the steps and limits. Actual cost and runtime depend on execution.](images/en/plan-review.png)

*Figure 3. Plan review in an illustrative task. Check the steps and limits. Actual cost and runtime depend on execution.*

### Before you send

**Model settings** covers planning, text, vision, image, video, speech, and transcription for the task. **Thinking** offers Automatic, Fast, and Deep. The effective behavior depends on the model and connection.

**Explore** starts on and permits configured web search. For the original-fiction tutorial, you can switch it off. To use search, open **Settings → Search services** and add and enable an offered connector such as Exa or Tavily.

## Create in one click from a form

Open **New task → Manual parameters**. Choose a form, supply its required inputs and available capabilities, and click **Create**.

![Figure 4. The Script form and the six Manual parameters tabs.](images/en/manual-parameters.png)

*Figure 4. The Script form and the six Manual parameters tabs.*

| **Tab** | **Inputs and common settings** |
| --- | --- |
| Script | In Generate, enter a topic or outline under Script and set 1–100 scenes (default 5). In Fixed, paste a script and split by paragraph, line, or sentence. Visual options are Image, Video, and Deterministic. |
| Assets | Select at least one image or video. Choose analysis and text models, direction, and duration. Set 15–120 seconds (default 30), with optional narration. |
| Avatar | Choose Product or Custom. Supply narration, a character, a voice, and a video capability. Product mode also needs product details. Reference audio depends on the voice capability. |
| Motion | Select source images, a motion prompt, and an Image-to-Video capability. The first selected image is used as the starting frame. |
| Transfer | Select a character image and a reference video, then enter an action prompt. Reference duration is measured in whole seconds, up to 30. |
| Batch | Enter one topic per line (1–100) and an optional title prefix. Defaults are 5 scenes, 8–24 narration words, and 30–60 visual prompt words. |

**Common Script settings.** FPS is 1–120 (default 30). BGM can loop or truncate, with volume 0–1 (default 0.20). Speech speed, voices, and reference audio depend on the speech capability. RunningHub concurrency is 1–8 (default 1).

## Make the short drama episode

A Letter on the Last Bus is an original vertical episode of about 12–15 seconds. Set up an Agent planning model, image generation that accepts multiple references, first-frame image-to-video, and speech synthesis with two English voices. Available image, shot, and audio settings depend on the models you select.

1. Open **New task** and choose a project if needed. Select **Interactive stage reviews**, and switch off **Explore**. If **short-drama** is available, select it from **Add skill**.
2. Paste the brief below and click **Start**. The current short-drama flow requires allowing unknown costs. **Limit generation cost** is off by default in Settings. Check your model selection before submitting.

### Brief to paste

```text
Make an original single episode titled A Letter on the Last Bus. Use vertical 9:16, aim for about 12–15 seconds, and deliver an MP4. At a rainy bus stop at night, two fictional adults, Lin Yu and Zhou Bai, wear a blue raincoat and a gray coat respectively. Keep their clothes, the bus stop sign, and the envelope consistent across three shots.

Shot 1, about 3 seconds. The stop is empty. The sign flickers. No dialogue.
Shot 2, about 4 seconds. Lin looks down the road. Off screen, Lin says “Did you get a letter too?”
Shot 3, about 5 seconds. Zhou holds up the envelope. Off screen, Zhou says “I did. It was sent tomorrow.”

Use a different English voice for each character and a separate caption for each off-screen line. Keep the rain quiet enough to hear the dialogue. Adjust shot lengths to the measured speech and model capabilities.
```

![Figure 5. Enter the short drama brief in New task with Interactive stage reviews selected.](images/en/short-drama-brief.png)

*Figure 5. Enter the short drama brief in New task with Interactive stage reviews selected.*

## Review the episode and continue

Open **Current work** in the task. When it pauses, check the stage and revision and open the available preview. Shot duration is in frames. At 30 FPS, 90 frames is about 3 seconds. Under **Production assets and dialogue**, look for available character views, dialogue, and **Formal storyboards**.

![Figure 6. Script review in an illustrative task. Check captions and duration before confirming.](images/en/stage-review.png)

*Figure 6. Script review in an illustrative task. Check captions and duration before confirming.*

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

![Figure 7. Generated output in an illustrative task. Select a version to preview or save.](images/en/generated-output.png)

*Figure 7. Generated output in an illustrative task. Select a version to preview or save.*

### Common problems

| **What you see** | **What to do** |
| --- | --- |
| Start or Create is unavailable | Complete the required inputs and select compatible models or workflows. If planning verification is pending, return to the provider card in Settings. |
| Provider error or a limit is reached | Read the task message and check credentials, provider state, and task limits. Generation pauses if it requires a trusted cost ceiling and one is unavailable. |
| Interrupted or outcome unconfirmed | Use Resume task or Check task recovery when offered. If prompted in conversation, send “continue” or “retry” to check the original operation. |
| No final video in the right panel | Check whether the task is still running and confirm the selected version. Refresh media if the preview expired and check access to the project folder. |

## Manage assets and creative resources

Open **Assets** from the sidebar for materials and styles. **Knowledge** holds retrievable guidelines and references. **Skill library** holds reusable methods. When selecting a global or project scope, check which resources the task can access.

![Figure 8. The Styles tab in Assets provides scope, preview, and task controls.](images/en/styles.png)

*Figure 8. The Styles tab in Assets provides scope, preview, and task controls.*

| **Resource** | **How to use it** |
| --- | --- |
| Materials | Go to Assets → Materials to create text or import files. The right panel shows available previews, versions, and references. Common image, audio, MP4, and document formats are supported. |
| Styles | Go to Assets → Styles. Find a style, use it for a task, or copy it for editing. Local previews can check layout in 9:16, 16:9, or 1:1. Use Validate generation intent for art and camera behavior. |
| Knowledge | Create a collection or document, or import UTF-8 TXT, MD, SRT, or VTT up to 256 KiB. Relevant knowledge is retrieved on demand and can also be added from the task toolbar. |
| Skills | Browse built-in skills or create one with instructions, stages, examples, and dependencies. Save, validate, and enable it where offered, then reference it with Add skill. |

**Material import size limits.** PNG, JPEG, and WebP up to 16 MiB. MP3, WAV, and M4A up to 64 MiB. MP4 up to 512 MiB. TXT, MD, PDF, and DOCX up to 20 MiB.
