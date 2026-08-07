from __future__ import annotations

from datetime import datetime
from pathlib import Path
from types import SimpleNamespace

import pytest
from loguru import logger

from pixelle_video.models.progress import ProgressEvent
from pixelle_video.models.storyboard import (
    Storyboard,
    StoryboardConfig,
    StoryboardFrame,
)
from pixelle_video.pipelines.linear import PipelineContext
from pixelle_video.pipelines.standard import StandardPipeline
from pixelle_video.services.frame_processor import FrameProcessor

from .support.fakes import (
    FakeContentGenerators,
    FakeCore,
    FakeFrameProcessor,
    FakePersistenceService,
    FakeVideoService,
)
from .support.trace import TraceRecord, TraceRecorder

TASK_ID = "20260711_120000_ab12"


def make_pipeline(
    tmp_path: Path,
    *,
    recorder: TraceRecorder | None = None,
    frame_processor: FakeFrameProcessor | None = None,
    persistence: FakePersistenceService | None = None,
):
    recorder = recorder or TraceRecorder.for_root(tmp_path)
    frame_processor = frame_processor or FakeFrameProcessor(
        recorder,
        durations={0: 1.0, 1: 2.0},
    )
    persistence = persistence or FakePersistenceService(recorder)
    core = FakeCore(
        recorder,
        frame_processor=frame_processor,
        persistence=persistence,
    )
    return StandardPipeline(core), recorder


def progress_callback(recorder: TraceRecorder):
    def callback(event: ProgressEvent) -> None:
        recorder.record(
            kind="progress",
            name=event.event_type,
            args={
                "action": event.action,
                "extra_info": event.extra_info,
                "frame_current": event.frame_current,
                "frame_total": event.frame_total,
                "progress": event.progress,
                "step": event.step,
            },
        )

    return callback


@pytest.mark.asyncio
async def test_standard_call_patches_real_boundaries_and_records_exact_orchestration(
    tmp_path,
    monkeypatch,
):
    recorder = TraceRecorder.for_root(tmp_path)
    processor = FakeFrameProcessor(
        recorder,
        durations={0: 1.0, 1: 2.0},
        delays={0: 0.02, 1: 0.0},
    )
    persistence = FakePersistenceService(recorder)
    pipeline, _ = make_pipeline(
        tmp_path,
        recorder=recorder,
        frame_processor=processor,
        persistence=persistence,
    )
    content = FakeContentGenerators(
        recorder,
        narrations=["first", "second"],
        title="Generated title",
        image_prompts=["first prompt", "second prompt"],
    )
    video = FakeVideoService(recorder, output_bytes=b"fixture-video")
    task_dir = tmp_path / TASK_ID
    final_path = task_dir / "final.mp4"

    def create_task_output_dir() -> tuple[str, str]:
        task_dir.mkdir()
        recorder.record(
            kind="boundary",
            name="create_task_output_dir",
            args={},
            result={"task_dir": task_dir, "task_id": TASK_ID},
        )
        return str(task_dir), TASK_ID

    def get_task_final_video_path(task_id: str) -> str:
        result = str(final_path)
        recorder.record(
            kind="boundary",
            name="get_task_final_video_path",
            args={"task_id": task_id},
            result=result,
        )
        return result

    class FrozenDatetime:
        @classmethod
        def now(cls) -> datetime:
            return datetime(2026, 7, 11, 12, 0, 0)

    monkeypatch.setattr(
        "pixelle_video.pipelines.standard.create_task_output_dir",
        create_task_output_dir,
    )
    monkeypatch.setattr(
        "pixelle_video.pipelines.standard.get_task_final_video_path",
        get_task_final_video_path,
    )
    monkeypatch.setattr(
        "pixelle_video.pipelines.standard.generate_narrations_from_topic",
        content.narrations_from_topic,
    )
    monkeypatch.setattr(
        "pixelle_video.pipelines.standard.generate_title",
        content.title,
    )
    monkeypatch.setattr(
        "pixelle_video.pipelines.standard.generate_image_prompts",
        content.image_prompts,
    )
    monkeypatch.setattr("pixelle_video.pipelines.standard.VideoService", lambda: video)
    monkeypatch.setattr("pixelle_video.pipelines.standard.datetime", FrozenDatetime)
    from pixelle_video.config import config_manager

    monkeypatch.setattr(
        config_manager.config.comfyui,
        "runninghub_concurrent_limit",
        2,
    )

    result = await pipeline(
        "topic",
        mode="generate",
        n_scenes=2,
        media_width=1080,
        media_height=1920,
        media_workflow="runninghub/image_flux.json",
        frame_template="1080x1920/image_default.html",
    )

    assert result.video_path == str(final_path)
    assert result.duration == 3.0
    assert result.file_size == len(b"fixture-video")
    assert [frame.index for frame in result.storyboard.frames] == [0, 1]
    assert recorder.records == [
        TraceRecord(
            0,
            "boundary",
            "create_task_output_dir",
            {},
            {"task_dir": "$ROOT/$TASK", "task_id": "$TASK"},
        ),
        TraceRecord(
            1,
            "boundary",
            "get_task_final_video_path",
            {"task_id": "$TASK"},
            "$ROOT/$TASK/final.mp4",
        ),
        TraceRecord(
            2,
            "content",
            "generate_narrations",
            {"max_words": 20, "min_words": 5, "n_scenes": 2, "topic": "topic"},
            ["first", "second"],
        ),
        TraceRecord(
            3,
            "content",
            "generate_title",
            {"strategy": "auto", "text": "topic"},
            "Generated title",
        ),
        TraceRecord(
            4,
            "content",
            "generate_image_prompts",
            {
                "max_words": 60,
                "min_words": 30,
                "narrations": ["first", "second"],
            },
            ["first prompt", "second prompt"],
        ),
        TraceRecord(
            5,
            "service",
            "frame_processor.start",
            {"frame_index": 0, "total_frames": 2},
        ),
        TraceRecord(
            6,
            "service",
            "frame_processor.start",
            {"frame_index": 1, "total_frames": 2},
        ),
        TraceRecord(
            7,
            "service",
            "frame_processor.complete",
            {"frame_index": 1},
            {"duration": 2.0, "frame_index": 1},
        ),
        TraceRecord(
            8,
            "service",
            "frame_processor.complete",
            {"frame_index": 0},
            {"duration": 1.0, "frame_index": 0},
        ),
        TraceRecord(
            9,
            "service",
            "video.concat_videos",
            {
                "bgm_mode": "loop",
                "bgm_path": None,
                "bgm_volume": 0.2,
                "output": "$ROOT/$TASK/final.mp4",
                "videos": ["frames/01.mp4", "frames/02.mp4"],
            },
            "$ROOT/$TASK/final.mp4",
        ),
        TraceRecord(
            10,
            "persistence",
            "save_task_metadata",
            {
                "n_frames": 2,
                "status": "completed",
                "task_id": "$TASK",
                "video_path": "$ROOT/$TASK/final.mp4",
            },
        ),
        TraceRecord(
            11,
            "persistence",
            "save_storyboard",
            {
                "final_video_path": "$ROOT/$TASK/final.mp4",
                "frame_indices": [0, 1],
                "task_id": "$TASK",
                "title": "Generated title",
            },
        ),
    ]


@pytest.mark.asyncio
async def test_fixed_mode_uses_split_strategy_and_ignores_scene_count(
    tmp_path,
    monkeypatch,
):
    pipeline, recorder = make_pipeline(tmp_path)
    content = FakeContentGenerators(
        recorder,
        narrations=["first", "second"],
    )
    monkeypatch.setattr(
        "pixelle_video.pipelines.standard.split_narration_script",
        content.split_script,
    )
    ctx = PipelineContext(
        input_text="first\nsecond",
        params={"mode": "fixed", "n_scenes": 99, "split_mode": "line"},
    )

    await pipeline.generate_content(ctx)

    assert recorder.records == [
        TraceRecord(
            sequence=0,
            kind="content",
            name="split_script",
            args={"split_mode": "line", "text": "first\nsecond"},
            result=["first", "second"],
        )
    ]
    assert ctx.narrations == ["first", "second"]


class StaticBoundaryFrameProcessor(FrameProcessor):
    def __init__(self, recorder: TraceRecorder, tmp_path: Path) -> None:
        super().__init__(SimpleNamespace())
        self.recorder = recorder
        self.tmp_path = tmp_path

    async def _step_generate_audio(self, frame, config) -> None:
        frame.audio_path = str(self.tmp_path / "audio.mp3")
        frame.duration = 1.5
        self.recorder.record(
            kind="frame_boundary",
            name="audio",
            args={"frame_index": frame.index, "narration": frame.narration},
            result=frame.audio_path,
        )

    async def _step_generate_media(self, frame, config) -> None:
        self.recorder.record(
            kind="frame_boundary",
            name="media",
            args={"frame_index": frame.index, "prompt": frame.image_prompt},
        )

    async def _step_compose_frame(self, frame, storyboard, config) -> None:
        frame.composed_image_path = str(self.tmp_path / "composed.png")
        self.recorder.record(
            kind="frame_boundary",
            name="compose",
            args={"frame_index": frame.index, "media_type": frame.media_type},
            result=frame.composed_image_path,
        )

    async def _step_create_video_segment(self, frame, config) -> None:
        frame.video_segment_path = str(self.tmp_path / "segment.mp4")
        self.recorder.record(
            kind="frame_boundary",
            name="video",
            args={"audio_path": frame.audio_path, "frame_index": frame.index},
            result=frame.video_segment_path,
        )


@pytest.mark.asyncio
async def test_static_template_and_real_processor_skip_only_media_generation(
    tmp_path,
    monkeypatch,
):
    visual_trace = TraceRecorder.for_root(tmp_path)
    pipeline, _ = make_pipeline(tmp_path, recorder=visual_trace)
    content = FakeContentGenerators(
        visual_trace,
        narrations=["first"],
        image_prompts=["unexpected prompt"],
    )
    monkeypatch.setattr(
        "pixelle_video.pipelines.standard.generate_image_prompts",
        content.image_prompts,
    )
    ctx = PipelineContext(
        input_text="first",
        params={"frame_template": "1080x1920/static_default.html"},
        narrations=["first"],
    )

    await pipeline.plan_visuals(ctx)

    assert ctx.image_prompts == [None]
    assert visual_trace.records == []

    recorder = TraceRecorder.for_root(tmp_path)
    processor = StaticBoundaryFrameProcessor(recorder, tmp_path)
    config = StoryboardConfig(
        task_id=TASK_ID,
        media_width=1080,
        media_height=1920,
        frame_template="1080x1920/static_default.html",
    )
    frame = StoryboardFrame(
        index=0,
        narration="first",
        image_prompt=ctx.image_prompts[0],
    )
    storyboard = Storyboard(title="Fixed", config=config, frames=[frame])
    progress = TraceRecorder.for_root(tmp_path)

    processed = await processor(
        frame=frame,
        storyboard=storyboard,
        config=config,
        total_frames=1,
        progress_callback=progress_callback(progress),
    )

    assert processed is frame
    assert recorder.records == [
        TraceRecord(
            0,
            "frame_boundary",
            "audio",
            {"frame_index": 0, "narration": "first"},
            "$ROOT/audio.mp3",
        ),
        TraceRecord(
            1,
            "frame_boundary",
            "compose",
            {"frame_index": 0, "media_type": None},
            "$ROOT/composed.png",
        ),
        TraceRecord(
            2,
            "frame_boundary",
            "video",
            {"audio_path": "$ROOT/audio.mp3", "frame_index": 0},
            "$ROOT/segment.mp4",
        ),
    ]
    assert progress.records == [
        TraceRecord(
            0,
            "progress",
            "frame_step",
            {
                "action": "audio",
                "extra_info": None,
                "frame_current": 1,
                "frame_total": 1,
                "progress": 0.0,
                "step": 1,
            },
        ),
        TraceRecord(
            1,
            "progress",
            "frame_step",
            {
                "action": "compose",
                "extra_info": None,
                "frame_current": 1,
                "frame_total": 1,
                "progress": 0.33,
                "step": 3,
            },
        ),
        TraceRecord(
            2,
            "progress",
            "frame_step",
            {
                "action": "video",
                "extra_info": None,
                "frame_current": 1,
                "frame_total": 1,
                "progress": 0.67,
                "step": 4,
            },
        ),
    ]


def make_asset_context(
    tmp_path: Path,
    *,
    media_workflow: str | None,
    callback,
) -> PipelineContext:
    config = StoryboardConfig(
        task_id=TASK_ID,
        media_width=1080,
        media_height=1920,
        media_workflow=media_workflow,
    )
    storyboard = Storyboard(
        title="Fixed",
        config=config,
        frames=[
            StoryboardFrame(index=0, narration="first", image_prompt="first prompt"),
            StoryboardFrame(index=1, narration="second", image_prompt="second prompt"),
        ],
    )
    final_path = tmp_path / "final.mp4"
    final_path.write_bytes(b"fixture")
    return PipelineContext(
        input_text="fixed",
        params={},
        progress_callback=callback,
        task_id=TASK_ID,
        final_video_path=str(final_path),
        config=config,
        storyboard=storyboard,
    )


def expected_progress_records(*, parallel: bool) -> list[TraceRecord]:
    if parallel:
        events = [
            ("processing_frame", 0.2, 1, None, None),
            ("processing_frame", 0.2, 2, None, None),
            ("frame_step", 0.425, 2, 4, "video"),
            ("frame_step", 0.725, 1, 4, "video"),
        ]
    else:
        events = [
            ("processing_frame", 0.2, 1, None, None),
            ("frame_step", 0.425, 1, 4, "video"),
            ("processing_frame", 0.5, 2, None, None),
            ("frame_step", 0.725, 2, 4, "video"),
        ]
    records = [
        TraceRecord(
            sequence,
            "progress",
            event_type,
            {
                "action": action,
                "extra_info": None,
                "frame_current": frame_current,
                "frame_total": 2,
                "progress": progress,
                "step": step,
            },
        )
        for sequence, (event_type, progress, frame_current, step, action) in enumerate(
            events
        )
    ]
    records.append(
        TraceRecord(
            4,
            "progress",
            "completed",
            {
                "action": None,
                "extra_info": None,
                "frame_current": None,
                "frame_total": None,
                "progress": 1.0,
                "step": None,
            },
        )
    )
    return records


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("media_workflow", "limit", "parallel"),
    [
        (None, 2, False),
        ("local/image_flux.json", 2, False),
        ("runninghub/image_flux.json", 1, False),
        ("runninghub/image_flux.json", 2, True),
    ],
    ids=[
        "no-workflow-limit-two",
        "non-runninghub-limit-two",
        "runninghub-limit-one",
        "runninghub-limit-two",
    ],
)
async def test_parallelism_requires_runninghub_prefix_and_limit_above_one(
    tmp_path,
    monkeypatch,
    media_workflow,
    limit,
    parallel,
):
    processor_trace = TraceRecorder.for_root(tmp_path)
    progress_trace = TraceRecorder.for_root(tmp_path)
    persistence_trace = TraceRecorder.for_root(tmp_path)
    processor = FakeFrameProcessor(
        processor_trace,
        durations={0: 1.0, 1: 2.0},
        delays={0: 0.02, 1: 0.0},
    )
    persistence = FakePersistenceService(persistence_trace)
    pipeline, _ = make_pipeline(
        tmp_path,
        recorder=processor_trace,
        frame_processor=processor,
        persistence=persistence,
    )
    ctx = make_asset_context(
        tmp_path,
        media_workflow=media_workflow,
        callback=progress_callback(progress_trace),
    )
    original_frames = tuple(ctx.storyboard.frames)
    from pixelle_video.config import config_manager

    monkeypatch.setattr(
        config_manager.config.comfyui,
        "runninghub_concurrent_limit",
        limit,
    )

    await pipeline.produce_assets(ctx)
    result = await pipeline.finalize(ctx)

    assert processor.started == [0, 1]
    assert processor.completed == ([1, 0] if parallel else [0, 1])
    assert [frame.index for frame in ctx.storyboard.frames] == [0, 1]
    if parallel:
        assert all(
            processed is not original
            for processed, original in zip(ctx.storyboard.frames, original_frames)
        )
    else:
        assert tuple(ctx.storyboard.frames) == original_frames
    assert result.duration == 3.0
    assert progress_trace.records == expected_progress_records(parallel=parallel)


@pytest.mark.asyncio
async def test_finalize_returns_success_and_logs_current_persistence_error(
    tmp_path,
):
    recorder = TraceRecorder.for_root(tmp_path)
    failure = OSError("disk full")
    persistence = FakePersistenceService(recorder, error=failure)
    pipeline, _ = make_pipeline(
        tmp_path,
        recorder=recorder,
        persistence=persistence,
    )
    config = StoryboardConfig(
        media_width=1080,
        media_height=1920,
        task_id=TASK_ID,
    )
    storyboard = Storyboard(title="Fixed", config=config)
    final_path = tmp_path / "final.mp4"
    final_path.write_bytes(b"fixture")
    ctx = PipelineContext(
        input_text="fixed",
        params={},
        task_id=TASK_ID,
        final_video_path=str(final_path),
        config=config,
        storyboard=storyboard,
    )
    messages: list[str] = []
    sink_id = logger.add(messages.append, format="{message}", level="ERROR")

    try:
        result = await pipeline.finalize(ctx)
    finally:
        logger.remove(sink_id)

    assert result is ctx.result
    assert result.video_path == str(final_path)
    assert result.file_size == len(b"fixture")
    assert messages == ["Failed to persist task data: disk full\n"]
    assert recorder.records == [
        TraceRecord(
            sequence=0,
            kind="persistence",
            name="save_task_metadata",
            args={
                "n_frames": 0,
                "status": "completed",
                "task_id": "$TASK",
                "video_path": "$ROOT/final.mp4",
            },
            error="OSError: disk full",
        )
    ]


@pytest.mark.asyncio
async def test_fake_persistence_can_fail_only_storyboard_write(tmp_path):
    recorder = TraceRecorder.for_root(tmp_path)
    failure = OSError("disk full")
    persistence = FakePersistenceService(
        recorder,
        storyboard_error=failure,
    )
    config = StoryboardConfig(
        task_id=TASK_ID,
        media_width=1080,
        media_height=1920,
    )
    storyboard = Storyboard(title="Fixed", config=config)

    await persistence.save_task_metadata(
        TASK_ID,
        {
            "status": "completed",
            "result": {
                "n_frames": 0,
                "video_path": str(tmp_path / "final.mp4"),
            },
        },
    )
    with pytest.raises(OSError, match="disk full"):
        await persistence.save_storyboard(TASK_ID, storyboard)

    assert [record.name for record in recorder.records] == [
        "save_task_metadata",
        "save_storyboard",
    ]
    assert recorder.records[0].error is None
    assert recorder.records[1].error == "OSError: disk full"
