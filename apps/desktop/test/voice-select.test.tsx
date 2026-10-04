// @vitest-environment happy-dom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CapabilitySelection } from "@onepix/application";
import { providerVoiceCatalogResultSchema } from "@onepix/contracts";

import type { OnePixApi } from "../src/preload/api.js";
import {
  VoiceSelect,
  useProfileVoiceSelection,
} from "../src/renderer/src/features/providers/VoiceSelect.js";

const PROFILE_A = "provider_profile_01j00000000000000000000000";
const PROFILE_B = "provider_profile_01j00000000000000000000001";
const MODEL_ID = "eleven_multilingual_v2";

function selection(profileId: string): CapabilitySelection {
  return {
    model_id: MODEL_ID,
    profile_id: profileId,
    provider_id: "elevenlabs",
  };
}

function result(profileId: string, voiceId: string) {
  return providerVoiceCatalogResultSchema.parse({
    catalog: {
      model_id: MODEL_ID,
      profile_id: profileId,
      provider_id: "elevenlabs",
      revision: 1,
      schema_version: 1,
      stale: false,
      voices: [{
        display_name: `Narrator ${voiceId}`,
        locales: ["en-US"],
        model_id: MODEL_ID,
        profile_id: profileId,
        provider_id: "elevenlabs",
        verified: true,
        voice_id: voiceId,
      }],
    },
    custom_voice_id_allowed: false,
  });
}

function Harness({
  api,
  initialVoiceId,
  initialSelection,
  templateSelection,
}: {
  readonly api: Pick<OnePixApi["providers"], "voices">;
  readonly initialVoiceId?: string;
  readonly initialSelection: CapabilitySelection;
  readonly templateSelection?: CapabilitySelection;
}): React.JSX.Element {
  const [speechSelection, setSpeechSelection] = useState(initialSelection);
  const voice = useProfileVoiceSelection(
    api,
    speechSelection,
    true,
    initialVoiceId,
    templateSelection,
  );
  return (
    <>
      <button onClick={() => setSpeechSelection(selection(PROFILE_B))} type="button">
        Change Speech profile
      </button>
      <VoiceSelect disabled={false} label="Voice" state={voice} />
      <output aria-label="Selected voice">{voice.voiceId ?? ""}</output>
      <output aria-label="Voice blocked">{String(voice.blocking)}</output>
    </>
  );
}

afterEach(cleanup);

describe("VoiceSelect", () => {
  it("does not apply a template voice after the speech provider changed", async () => {
    const voices = vi.fn<OnePixApi["providers"]["voices"]>()
      .mockResolvedValue(result(PROFILE_B, "voice-b"));
    render(
      <Harness
        api={{ voices }}
        initialSelection={selection(PROFILE_B)}
        initialVoiceId="voice-a"
        templateSelection={selection(PROFILE_A)}
      />,
    );

    await screen.findByRole("option", { name: "Narrator voice-b" });
    expect(screen.getByLabelText("Selected voice").textContent).toBe("");
    expect(screen.getByLabelText("Voice blocked").textContent).toBe("true");
  });

  it("applies an initial template voice only to the first provider profile", async () => {
    const voices = vi.fn<OnePixApi["providers"]["voices"]>()
      .mockResolvedValueOnce(result(PROFILE_A, "voice-a"))
      .mockResolvedValueOnce(result(PROFILE_B, "voice-b"));
    render(
      <Harness
        api={{ voices }}
        initialSelection={selection(PROFILE_A)}
        initialVoiceId="voice-a"
      />,
    );

    await waitFor(() => {
      expect(screen.getByLabelText("Selected voice").textContent).toBe("voice-a");
      expect(screen.getByLabelText("Voice blocked").textContent).toBe("false");
    });
    await userEvent.click(screen.getByRole("button", {
      name: "Change Speech profile",
    }));
    expect(screen.getByLabelText("Selected voice").textContent).toBe("");
    expect(screen.getByLabelText("Voice blocked").textContent).toBe("true");
  });

  it("loads and emits one voice from the exact profile and model", async () => {
    const voices = vi.fn<OnePixApi["providers"]["voices"]>()
      .mockResolvedValue(result(PROFILE_A, "voice-a"));
    render(<Harness api={{ voices }} initialSelection={selection(PROFILE_A)} />);

    expect(await screen.findByRole("option", { name: "Narrator voice-a" }))
      .toBeDefined();
    expect(voices).toHaveBeenCalledWith(PROFILE_A, MODEL_ID);
    await userEvent.selectOptions(screen.getByLabelText("Voice"), "voice-a");
    expect(screen.getByLabelText("Selected voice").textContent).toBe("voice-a");
    expect(screen.getByLabelText("Voice blocked").textContent).toBe("false");
  });

  it("invalidates the prior voice synchronously and ignores a late catalog", async () => {
    let resolveSecond!: (value: ReturnType<typeof result>) => void;
    const voices = vi.fn<OnePixApi["providers"]["voices"]>()
      .mockResolvedValueOnce(result(PROFILE_A, "voice-a"))
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveSecond = resolve;
      }));
    render(<Harness api={{ voices }} initialSelection={selection(PROFILE_A)} />);
    await userEvent.selectOptions(
      await screen.findByLabelText("Voice"),
      "voice-a",
    );

    await userEvent.click(screen.getByRole("button", {
      name: "Change Speech profile",
    }));
    expect(screen.getByLabelText("Selected voice").textContent).toBe("");
    expect(screen.getByLabelText("Voice blocked").textContent).toBe("true");

    resolveSecond(result(PROFILE_B, "voice-b"));
    await waitFor(() => {
      expect(screen.getByRole("option", { name: "Narrator voice-b" }))
        .toBeDefined();
    });
    expect(screen.getByLabelText("Selected voice").textContent).toBe("");
  });
});
