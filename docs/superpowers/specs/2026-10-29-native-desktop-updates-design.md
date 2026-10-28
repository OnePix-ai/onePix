# Native desktop updates

User approved the recommended native Electron menu and dialog approach on 2026-10-29.

Reuse the GitHub-backed UpdateCoordinator and its fixed OnePix-ai/onePix feed. After trusted startup, offer a newer same-channel release with Update and Cancel. Download only after consent, continue in the background, and offer restart/overwrite installation when verified bytes are ready. Cancellation closes the offer for this session; the Settings action and manual menu check remain available. Active tasks defer installation; never discard user files or generated media.

Keep Settings in its existing layout. Its right-hand project information panel shows current version, candidate version, optional release date and plain-text release notes, progress, and the state-appropriate action. All update entry points share the coordinator.

Build an explicit native application menu with Chinese and English labels, standard editing/window shortcuts and native roles, About onePix and Check for Updates. Resolve persisted ui_language (including system) in Main, rebuild on successful settings changes, and localize subsequent dialogs. About shows the product identity and running version. Manual checks show no-update, downloading, deferred and error results; background check failures remain quiet. Serialize dialogs, deduplicate automatic offers, and ignore late responses after disposal or changed update state.

Approaches: native menus plus native dialogs was selected for OS integration and consistency with the supplied screenshots. Native menus plus React dialogs would give more visual control but duplicate UI state and need extra IPC. Retain existing updater trust/signature policy and protected packaging; unsigned/development builds explain update unavailability on manual check.

Verification uses focused contract, adapter, coordinator, settings, presentation and renderer tests plus TypeScript checking. No full E2E, real installation, packaging, or release evidence gates are required for this feature's development verification. Inspect protected packaging metadata without publishing a release.
