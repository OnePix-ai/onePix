from __future__ import annotations

import asyncio
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace

from pixelle_video.models.progress import ProgressEvent
from pixelle_video.models.storyboard import Storyboard, StoryboardFrame

from .trace import TraceRecorder


class FakeFrameProcessor:
    def __init__(
        self,
        recorder: TraceRecorder,
        *,
        durations: dict[int, float],
        delays: dict[int, float] | None = None,
    ) -> None:
        self.recorder = recorder
        self.durations = durations
        self.delays = delays or {}
        self.started: list[int] = []
        self.completed: list[int] = []

    async def __call__(
        self,
        *,
        frame: StoryboardFrame,
        storyboard: Storyboard,
        config,
        total_frames: int,
        progress_callback,
    ) -> StoryboardFrame:
        self.started.append(frame.index)
        self.recorder.record(
            kind="service",
            name="frame_processor.start",
            args={"frame_index": frame.index, "total_frames": total_frames},
        )
        await asyncio.sleep(self.delays.get(frame.index, 0.0))
        if progress_callback:
            progress_callback(
                ProgressEvent(
                    event_type="frame_step",
                    progress=0.75,
                    frame_current=frame.index + 1,
                    frame_total=total_frames,
                    step=4,
                    action="video",
                )
            )

        processed_frame = replace(
            frame,
            duration=self.durations[frame.index],
            video_segment_path=f"frames/{frame.index + 1:02d}.mp4",
        )
        self.completed.append(frame.index)
        self.recorder.record(
            kind="service",
            name="frame_processor.complete",
            args={"frame_index": frame.index},
            result={
                "duration": processed_frame.duration,
                "frame_index": processed_frame.index,
            },
        )
        return processed_frame


class FakePersistenceService:
    def __init__(
        self,
        recorder: TraceRecorder,
        *,
        error: Exception | None = None,
        metadata_error: Exception | None = None,
        storyboard_error: Exception | None = None,
    ) -> None:
        self.recorder = recorder
        self.error = error
        self.metadata_error = metadata_error if metadata_error is not None else error
        self.storyboard_error = storyboard_error if storyboard_error is not None else error

    async def save_task_metadata(self, task_id: str, metadata: dict) -> None:
        self.recorder.record(
            kind="persistence",
            name="save_task_metadata",
            args={
                "n_frames": metadata["result"]["n_frames"],
                "status": metadata["status"],
                "task_id": task_id,
                "video_path": metadata["result"]["video_path"],
            },
            error=self.metadata_error,
        )
        if self.metadata_error:
            raise self.metadata_error

    async def save_storyboard(self, task_id: str, storyboard: Storyboard) -> None:
        self.recorder.record(
            kind="persistence",
            name="save_storyboard",
            args={
                "final_video_path": storyboard.final_video_path,
                "frame_indices": [frame.index for frame in storyboard.frames],
                "task_id": task_id,
                "title": storyboard.title,
            },
            error=self.storyboard_error,
        )
        if self.storyboard_error:
            raise self.storyboard_error


class FakeVideoService:
    def __init__(
        self,
        recorder: TraceRecorder,
        *,
        output_bytes: bytes = b"fixture-video",
    ) -> None:
        self.recorder = recorder
        self.output_bytes = output_bytes

    def concat_videos(
        self,
        *,
        videos: list[str],
        output: str,
        bgm_path: str | None,
        bgm_volume: float,
        bgm_mode: str,
    ) -> str:
        Path(output).write_bytes(self.output_bytes)
        self.recorder.record(
            kind="service",
            name="video.concat_videos",
            args={
                "bgm_mode": bgm_mode,
                "bgm_path": bgm_path,
                "bgm_volume": bgm_volume,
                "output": output,
                "videos": videos,
            },
            result=output,
        )
        return output


class FakeContentGenerators:
    def __init__(
        self,
        recorder: TraceRecorder,
        *,
        narrations: list[str],
        title: str = "Fixture title",
        image_prompts: list[str] | None = None,
    ) -> None:
        self.recorder = recorder
        self.narration_result = narrations
        self.title_result = title
        self.image_prompt_result = image_prompts or []

    async def narrations_from_topic(
        self,
        llm,
        *,
        topic: str,
        n_scenes: int,
        min_words: int,
        max_words: int,
    ) -> list[str]:
        self.recorder.record(
            kind="content",
            name="generate_narrations",
            args={
                "topic": topic,
                "n_scenes": n_scenes,
                "min_words": min_words,
                "max_words": max_words,
            },
            result=self.narration_result,
        )
        return list(self.narration_result)

    async def split_script(self, text: str, *, split_mode: str) -> list[str]:
        self.recorder.record(
            kind="content",
            name="split_script",
            args={"text": text, "split_mode": split_mode},
            result=self.narration_result,
        )
        return list(self.narration_result)

    async def title(self, llm, text: str, *, strategy: str) -> str:
        self.recorder.record(
            kind="content",
            name="generate_title",
            args={"text": text, "strategy": strategy},
            result=self.title_result,
        )
        return self.title_result

    async def image_prompts(
        self,
        llm,
        *,
        narrations: list[str],
        min_words: int,
        max_words: int,
        progress_callback,
    ) -> list[str]:
        self.recorder.record(
            kind="content",
            name="generate_image_prompts",
            args={
                "narrations": narrations,
                "min_words": min_words,
                "max_words": max_words,
            },
            result=self.image_prompt_result,
        )
        progress_callback(
            len(self.image_prompt_result),
            len(self.image_prompt_result),
            "done",
        )
        return list(self.image_prompt_result)


class FakeCore:
    def __init__(
        self,
        recorder: TraceRecorder,
        *,
        frame_processor: FakeFrameProcessor,
        persistence: FakePersistenceService,
    ) -> None:
        self.config = {
            "llm": {"model": "fixture-llm", "base_url": "https://fixture.invalid"},
            "comfyui": {
                "image": {"prompt_prefix": ""},
                "comfyui_url": "fixture://comfy",
            },
        }
        self.frame_processor = frame_processor
        self.persistence = persistence
        self.llm = SimpleNamespace(name="fixture-llm")
        self.tts = SimpleNamespace(name="fixture-tts")
        self.media = SimpleNamespace(name="fixture-media")
        self.video = SimpleNamespace(name="fixture-video")
