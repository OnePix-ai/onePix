from pathlib import Path

import pytest

from pixelle_video.models.progress import ProgressEvent
from pixelle_video.models.storyboard import (
    Storyboard,
    StoryboardConfig,
    StoryboardFrame,
    VideoGenerationResult,
)
from pixelle_video.pipelines.linear import PipelineContext
from pixelle_video.pipelines.standard import StandardPipeline

from .support.fakes import FakeCore, FakeFrameProcessor, FakePersistenceService
from .support.trace import TraceRecorder


def make_pipeline(tmp_path: Path, *, frame_processor=None, persistence=None):
    recorder = TraceRecorder.for_root(tmp_path)
    core = FakeCore(
        recorder,
        frame_processor=frame_processor,
        persistence=persistence,
    )
    return StandardPipeline(core), recorder


@pytest.mark.asyncio
async def test_generate_mode_records_content_title_then_visual_planning(tmp_path, monkeypatch):
    pipeline, recorder = make_pipeline(tmp_path)

    async def generate_narrations(llm, *, topic, n_scenes, min_words, max_words):
        recorder.record(
            kind="content",
            name="generate_narrations",
            args={
                "topic": topic,
                "n_scenes": n_scenes,
                "min_words": min_words,
                "max_words": max_words,
            },
        )
        return ["first", "second"]

    async def generate_title(llm, text, *, strategy):
        recorder.record(
            kind="content",
            name="generate_title",
            args={"text": text, "strategy": strategy},
        )
        return "Generated title"

    async def generate_prompts(llm, *, narrations, min_words, max_words, progress_callback):
        recorder.record(
            kind="content",
            name="generate_prompts",
            args={"narrations": narrations, "min_words": min_words, "max_words": max_words},
        )
        progress_callback(2, 2, "done")
        return ["first prompt", "second prompt"]

    monkeypatch.setattr("pixelle_video.pipelines.standard.generate_narrations_from_topic", generate_narrations)
    monkeypatch.setattr("pixelle_video.pipelines.standard.generate_title", generate_title)
    monkeypatch.setattr("pixelle_video.pipelines.standard.generate_image_prompts", generate_prompts)
    ctx = PipelineContext(
        input_text="topic",
        params={
            "mode": "generate",
            "n_scenes": 2,
            "media_width": 1080,
            "media_height": 1920,
            "frame_template": "1080x1920/image_default.html",
        },
    )

    await pipeline.generate_content(ctx)
    await pipeline.determine_title(ctx)
    await pipeline.plan_visuals(ctx)

    assert [record.name for record in recorder.records] == [
        "generate_narrations",
        "generate_title",
        "generate_prompts",
    ]
    assert ctx.narrations == ["first", "second"]
    assert ctx.title == "Generated title"
    assert ctx.image_prompts == ["first prompt", "second prompt"]


@pytest.mark.asyncio
async def test_fixed_mode_uses_split_strategy_and_ignores_scene_count(tmp_path, monkeypatch):
    pipeline, recorder = make_pipeline(tmp_path)

    async def split_script(text, *, split_mode):
        recorder.record(
            kind="content",
            name="split_script",
            args={"text": text, "split_mode": split_mode},
        )
        return ["first", "second"]

    monkeypatch.setattr("pixelle_video.pipelines.standard.split_narration_script", split_script)
    ctx = PipelineContext(
        input_text="first\nsecond",
        params={"mode": "fixed", "n_scenes": 99, "split_mode": "line"},
    )

    await pipeline.generate_content(ctx)

    assert recorder.records[0].args == {"split_mode": "line", "text": "first\nsecond"}
    assert ctx.narrations == ["first", "second"]


@pytest.mark.asyncio
async def test_static_template_skips_visual_prompt_generation(tmp_path, monkeypatch):
    pipeline, _ = make_pipeline(tmp_path)

    async def unexpected_prompt_generation(*args, **kwargs):
        raise AssertionError("static template requested image prompts")

    monkeypatch.setattr(
        "pixelle_video.pipelines.standard.generate_image_prompts",
        unexpected_prompt_generation,
    )
    ctx = PipelineContext(
        input_text="line",
        params={"frame_template": "1080x1920/static_default.html"},
        narrations=["first", "second"],
    )

    await pipeline.plan_visuals(ctx)

    assert ctx.image_prompts == [None, None]


def make_asset_context(*, media_workflow: str | None = None, callback=None):
    config = StoryboardConfig(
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
    return PipelineContext(
        input_text="fixed",
        params={},
        progress_callback=callback,
        config=config,
        storyboard=storyboard,
    )


@pytest.mark.asyncio
async def test_non_runninghub_frames_are_processed_serially_in_input_order(tmp_path):
    processor = FakeFrameProcessor(durations={0: 1.0, 1: 2.0})
    pipeline, _ = make_pipeline(tmp_path, frame_processor=processor)
    ctx = make_asset_context()

    await pipeline.produce_assets(ctx)

    assert processor.started == [0, 1]
    assert processor.completed == [0, 1]
    assert ctx.storyboard.total_duration == 3.0


@pytest.mark.asyncio
async def test_runninghub_parallel_completion_restores_original_frame_order(
    tmp_path,
    monkeypatch,
):
    processor = FakeFrameProcessor(durations={0: 1.0, 1: 2.0}, delays={0: 0.02, 1: 0.0})
    pipeline, _ = make_pipeline(tmp_path, frame_processor=processor)
    ctx = make_asset_context(media_workflow="runninghub/image_flux.json")
    from pixelle_video.config import config_manager

    monkeypatch.setattr(config_manager.config.comfyui, "runninghub_concurrent_limit", 2)

    await pipeline.produce_assets(ctx)

    assert processor.started == [0, 1]
    assert processor.completed == [1, 0]
    assert [frame.index for frame in ctx.storyboard.frames] == [0, 1]
    assert ctx.storyboard.total_duration == 3.0


@pytest.mark.asyncio
async def test_progress_stays_below_complete_until_finalize(tmp_path):
    events: list[ProgressEvent] = []
    persistence = FakePersistenceService()
    processor = FakeFrameProcessor(durations={0: 1.0, 1: 2.0})
    pipeline, _ = make_pipeline(
        tmp_path,
        frame_processor=processor,
        persistence=persistence,
    )
    ctx = make_asset_context(callback=events.append)

    await pipeline.produce_assets(ctx)
    assert events
    assert max(event.progress for event in events) < 1.0

    final_path = tmp_path / "final.mp4"
    final_path.write_bytes(b"fixture")
    ctx.final_video_path = str(final_path)
    ctx.storyboard.final_video_path = str(final_path)
    ctx.storyboard.total_duration = 3.0
    result = await pipeline.finalize(ctx)

    assert result.video_path == str(final_path)
    assert events[-1].event_type == "completed"
    assert events[-1].progress == 1.0


@pytest.mark.asyncio
async def test_persistence_failure_does_not_fail_completed_video(tmp_path):
    persistence = FakePersistenceService(error=OSError("disk full"))
    pipeline, _ = make_pipeline(tmp_path, persistence=persistence)
    config = StoryboardConfig(media_width=1080, media_height=1920, task_id="task")
    storyboard = Storyboard(title="Fixed", config=config)
    result = VideoGenerationResult(
        video_path="final.mp4",
        storyboard=storyboard,
        duration=1.0,
        file_size=7,
    )
    ctx = PipelineContext(
        input_text="fixed",
        params={},
        task_id="task",
        config=config,
        storyboard=storyboard,
        result=result,
    )

    await pipeline._persist_task_data(ctx)

    assert persistence.calls == ["save_task_metadata"]
