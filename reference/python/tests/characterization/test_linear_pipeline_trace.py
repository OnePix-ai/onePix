from types import SimpleNamespace

import pytest

from pixelle_video.models.storyboard import (
    Storyboard,
    StoryboardConfig,
    VideoGenerationResult,
)
from pixelle_video.pipelines.linear import LinearVideoPipeline, PipelineContext

from .support.trace import TraceRecorder

EXPECTED_STAGES = [
    "setup_environment",
    "generate_content",
    "determine_title",
    "plan_visuals",
    "initialize_storyboard",
    "produce_assets",
    "post_production",
    "finalize",
]


def make_core():
    return SimpleNamespace(llm=None, media=None, tts=None, video=None)


class TracingLinearPipeline(LinearVideoPipeline):
    def __init__(self, recorder: TraceRecorder, fail_at: str | None = None):
        super().__init__(make_core())
        self.recorder = recorder
        self.fail_at = fail_at

    def _record(self, name: str) -> None:
        self.recorder.record(kind="stage", name=name, args={})
        if self.fail_at == name:
            raise RuntimeError(f"failed at {name}")

    async def setup_environment(self, ctx: PipelineContext):
        self._record("setup_environment")
        ctx.task_id = "20260711_120000_ab12"

    async def generate_content(self, ctx: PipelineContext):
        self._record("generate_content")
        ctx.narrations = [ctx.input_text]

    async def determine_title(self, ctx: PipelineContext):
        self._record("determine_title")
        ctx.title = "Fixed title"

    async def plan_visuals(self, ctx: PipelineContext):
        self._record("plan_visuals")
        ctx.image_prompts = [None]

    async def initialize_storyboard(self, ctx: PipelineContext):
        self._record("initialize_storyboard")
        ctx.config = StoryboardConfig(media_width=1080, media_height=1920)
        ctx.storyboard = Storyboard(title=ctx.title, config=ctx.config)

    async def produce_assets(self, ctx: PipelineContext):
        self._record("produce_assets")

    async def post_production(self, ctx: PipelineContext):
        self._record("post_production")
        ctx.final_video_path = "final.mp4"

    async def finalize(self, ctx: PipelineContext) -> VideoGenerationResult:
        self._record("finalize")
        return VideoGenerationResult(
            video_path=ctx.final_video_path,
            storyboard=ctx.storyboard,
            duration=0.0,
            file_size=0,
        )

    async def handle_exception(self, ctx: PipelineContext, error: Exception):
        self.recorder.record(
            kind="exception",
            name="handle_exception",
            args={"message": str(error)},
        )


@pytest.mark.asyncio
async def test_linear_pipeline_runs_the_exact_eight_stage_sequence(tmp_path):
    recorder = TraceRecorder.for_root(tmp_path)
    pipeline = TracingLinearPipeline(recorder)

    result = await pipeline("line")

    assert [record.name for record in recorder.records] == EXPECTED_STAGES
    assert result.video_path == "final.mp4"


@pytest.mark.asyncio
async def test_linear_pipeline_records_exception_and_reraises_original(tmp_path):
    recorder = TraceRecorder.for_root(tmp_path)
    pipeline = TracingLinearPipeline(recorder, fail_at="plan_visuals")

    with pytest.raises(RuntimeError, match="failed at plan_visuals"):
        await pipeline("line")

    assert [record.name for record in recorder.records] == [
        "setup_environment",
        "generate_content",
        "determine_title",
        "plan_visuals",
        "handle_exception",
    ]
