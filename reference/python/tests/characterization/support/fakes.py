from __future__ import annotations

import asyncio
from types import SimpleNamespace

from pixelle_video.models.progress import ProgressEvent

from .trace import TraceRecorder


class FakeFrameProcessor:
    def __init__(
        self,
        *,
        durations: dict[int, float],
        delays: dict[int, float] | None = None,
        recorder: TraceRecorder | None = None,
    ) -> None:
        self.durations = durations
        self.delays = delays or {}
        self.recorder = recorder
        self.started: list[int] = []
        self.completed: list[int] = []

    async def __call__(
        self,
        *,
        frame,
        storyboard,
        config,
        total_frames,
        progress_callback,
    ):
        self.started.append(frame.index)
        if self.recorder:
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
        frame.duration = self.durations[frame.index]
        frame.video_segment_path = f"frames/{frame.index + 1:02d}.mp4"
        self.completed.append(frame.index)
        if self.recorder:
            self.recorder.record(
                kind="service",
                name="frame_processor.complete",
                args={"frame_index": frame.index},
                result={"duration": frame.duration},
            )
        return frame


class FakePersistenceService:
    def __init__(self, error: Exception | None = None) -> None:
        self.error = error
        self.calls: list[str] = []

    async def save_task_metadata(self, task_id, metadata) -> None:
        self.calls.append("save_task_metadata")
        if self.error:
            raise self.error

    async def save_storyboard(self, task_id, storyboard) -> None:
        self.calls.append("save_storyboard")
        if self.error:
            raise self.error


class FakeVideoService:
    def __init__(self, output: str = "final.mp4") -> None:
        self.output = output
        self.calls: list[dict] = []

    def concat_videos(self, **kwargs) -> str:
        self.calls.append(kwargs)
        return self.output


class FakeContentGenerators:
    def __init__(self, recorder: TraceRecorder) -> None:
        self.recorder = recorder

    async def narrations(self, **kwargs):
        self.recorder.record(kind="content", name="narrations", args=kwargs)
        return ["fixture narration"]

    async def title(self, *args, **kwargs):
        self.recorder.record(
            kind="content",
            name="title",
            args={"args": list(args), "kwargs": kwargs},
        )
        return "Fixture title"


class FakeCore:
    def __init__(
        self,
        recorder: TraceRecorder,
        *,
        frame_processor=None,
        persistence=None,
    ) -> None:
        self.config = {
            "llm": {"model": "fixture-llm", "base_url": "https://fixture.invalid"},
            "comfyui": {"image": {"prompt_prefix": ""}, "comfyui_url": "fixture://comfy"},
        }
        self.frame_processor = frame_processor or FakeFrameProcessor(
            durations={0: 1.0},
            recorder=recorder,
        )
        self.persistence = persistence or FakePersistenceService()
        self.llm = SimpleNamespace(name="fixture-llm")
        self.tts = SimpleNamespace(name="fixture-tts")
        self.media = SimpleNamespace(name="fixture-media")
        self.video = SimpleNamespace(name="fixture-video")
