import json
from datetime import datetime
from pathlib import Path

import pytest

from pixelle_video.models.storyboard import (
    ContentMetadata,
    Storyboard,
    StoryboardConfig,
    StoryboardFrame,
)
from pixelle_video.services.persistence import PersistenceService


def make_config() -> StoryboardConfig:
    return StoryboardConfig(media_width=1080, media_height=1920)


def test_storyboard_config_defaults_are_stable():
    config = make_config()

    assert config.media_width == 1080
    assert config.media_height == 1920
    assert config.n_storyboard == 5
    assert config.min_narration_words == 5
    assert config.max_narration_words == 20
    assert config.min_image_prompt_words == 30
    assert config.max_image_prompt_words == 60
    assert config.video_fps == 30
    assert config.tts_inference_mode == "local"
    assert config.frame_template == "1080x1920/default.html"
    assert config.task_id is None
    assert config.voice_id is None
    assert config.tts_workflow is None
    assert config.tts_speed is None
    assert config.ref_audio is None
    assert config.media_workflow is None
    assert config.api_video_params is None
    assert config.template_params is None


def test_empty_storyboard_completion_and_progress_are_asymmetric():
    storyboard = Storyboard(title="fixed", config=make_config())

    assert storyboard.is_completed is True
    assert storyboard.progress == 0.0


def test_storyboard_progress_tracks_completed_frame_fraction():
    storyboard = Storyboard(
        title="fixed",
        config=make_config(),
        frames=[
            StoryboardFrame(index=0, narration="first", image_prompt="first prompt"),
            StoryboardFrame(index=1, narration="second", image_prompt="second prompt"),
        ],
    )

    assert storyboard.is_completed is False
    assert storyboard.progress == 0.0

    storyboard.frames[0].video_segment_path = "frames/01.mp4"
    assert storyboard.progress == 0.5

    storyboard.frames[1].video_segment_path = "frames/02.mp4"
    assert storyboard.is_completed is True
    assert storyboard.progress == 1.0


def test_frame_and_storyboard_timestamps_are_created_at_runtime():
    frame = StoryboardFrame(index=0, narration="line", image_prompt="prompt")
    storyboard = Storyboard(title="fixed", config=make_config(), frames=[frame])

    assert isinstance(frame.created_at, datetime)
    assert isinstance(storyboard.created_at, datetime)
    assert frame.duration == 0.0
    assert storyboard.total_duration == 0.0


def test_frame_runtime_accepts_none_image_prompt_for_static_media():
    frame = StoryboardFrame(index=0, narration="line", image_prompt=None)

    assert frame.image_prompt is None


@pytest.mark.asyncio
async def test_save_storyboard_keeps_none_image_prompt_key(tmp_path: Path):
    task_id = "null-image-prompt"
    service = PersistenceService(str(tmp_path / "output"))
    storyboard = Storyboard(
        title="Fixed storyboard",
        config=make_config(),
        frames=[StoryboardFrame(index=0, narration="line", image_prompt=None)],
    )

    await service.save_storyboard(task_id, storyboard)
    payload = json.loads(service.get_storyboard_path(task_id).read_text(encoding="utf-8"))

    assert "image_prompt" in payload["frames"][0]
    assert payload["frames"][0]["image_prompt"] is None


def test_content_metadata_preserves_supplied_optional_fields():
    metadata = ContentMetadata(
        title="Title",
        author="Author",
        subtitle="Subtitle",
        genre="Genre",
        summary="Summary",
        publication_year="2026",
        cover_url="covers/title.png",
    )

    assert metadata.title == "Title"
    assert metadata.author == "Author"
    assert metadata.subtitle == "Subtitle"
    assert metadata.genre == "Genre"
    assert metadata.summary == "Summary"
    assert metadata.publication_year == "2026"
    assert metadata.cover_url == "covers/title.png"
